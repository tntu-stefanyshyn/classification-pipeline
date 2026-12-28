"""Training-only parameter selection with a killable wall-clock budget."""

import json
import math
import os
import subprocess
import sys
import tempfile
import time
from copy import deepcopy
from pathlib import Path


def _checkpoint(state, checkpoint):
    temporary = checkpoint.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, allow_nan=False), encoding="utf-8")
    temporary.replace(checkpoint)


def _initial_state(seed):
    return {
        "method": "optuna.TPESampler",
        "seed": seed,
        "parameters": None,
        "bestScore": None,
        "completedTrials": 0,
        "failedTrials": 0,
        "terminationReason": "trial_limit",
    }


def _search(evaluate, checkpoint, budget_seconds, seed=0, n_trials=None):
    import optuna

    optuna.logging.set_verbosity(optuna.logging.ERROR)
    study = optuna.create_study(
        direction="maximize", sampler=optuna.samplers.TPESampler(seed=seed),
    )
    state = _initial_state(seed)

    def objective(trial):
        try:
            score = float(evaluate(trial))
            if not math.isfinite(score):
                raise ValueError("Non-finite trial score")
            return score
        except Exception as exc:
            trial.set_user_attr("error", f"{type(exc).__name__}: {exc}")
            raise

    def save(study, trial):
        if trial.state == optuna.trial.TrialState.COMPLETE:
            state["completedTrials"] += 1
            score = trial.value
            if state["bestScore"] is None or score > state["bestScore"]:
                state["parameters"] = trial.params
                state["bestScore"] = score
                state["configuration"] = trial.user_attrs
        else:
            state["failedTrials"] += 1
            state["lastError"] = trial.user_attrs.get("error", "Trial failed")
        # A killed trial cannot leave a partially written winning configuration.
        _checkpoint(state, checkpoint)

    study.optimize(objective, timeout=budget_seconds, n_trials=n_trials,
                   catch=(Exception,), callbacks=[save])
    if n_trials is None or len(study.trials) < n_trials:
        state["terminationReason"] = "timeout"
    _checkpoint(state, checkpoint)
    return state


def timed_search(evaluate, budget_seconds, seed=0, n_trials=None, *, timeout_fallback=None):
    """Return the best completed trial; interrupt even an individual slow fit.

    The caller owns final refitting. Only completed, finite trials can win.
    Interpreter startup and trial evaluation share the budget. Preparing and
    serializing inputs, like loading the dataset, happens before search starts.
    If the deadline leaves no winner, an optional fallback configuration lets
    the caller continue without claiming a successful search trial.
    """
    if not math.isfinite(budget_seconds) or budget_seconds <= 0:
        raise ValueError("Search budget must be finite and positive")
    import cloudpickle

    timed_out = False
    with tempfile.TemporaryDirectory(prefix="parameter-search-") as directory:
        root = Path(directory)
        request, checkpoint = root / "request.pkl", root / "result.json"
        request.write_bytes(cloudpickle.dumps((evaluate, seed, n_trials)))
        started = time.monotonic()
        remaining = budget_seconds - (time.monotonic() - started)
        process = None
        with (root / "worker.log").open("wb") as log:
            try:
                if remaining <= 0:
                    timed_out = True
                else:
                    environment = dict(os.environ)
                    source_root = str(Path(__file__).resolve().parents[1])
                    environment["PYTHONPATH"] = os.pathsep.join(filter(None, (
                        source_root, environment.get("PYTHONPATH"),
                    )))
                    # Each Dask task owns one search process; avoid nested BLAS pools.
                    for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
                        environment[name] = "1"
                    process = subprocess.Popen(
                        [sys.executable, str(Path(__file__).resolve()), str(request),
                         str(checkpoint), str(remaining)],
                        env=environment, stdout=log, stderr=log,
                    )
                    remaining = max(0, budget_seconds - (time.monotonic() - started))
                    try:
                        process.wait(timeout=remaining)
                    except subprocess.TimeoutExpired:
                        timed_out = True
            finally:
                if process is not None and process.poll() is None:
                    process.kill()
                    process.wait()
        if process is not None and process.returncode != 0 and not timed_out:
            detail = (root / "worker.log").read_text(encoding="utf-8", errors="replace")[-2000:]
            raise RuntimeError(f"Hyperparameter search worker failed: {detail}")
        state = _initial_state(seed)
        if checkpoint.exists():
            state.update(json.loads(checkpoint.read_text(encoding="utf-8")))
        if timed_out:
            state["terminationReason"] = "timeout"
        if state["parameters"] is None:
            if state["terminationReason"] == "timeout" and timeout_fallback is not None:
                state["configuration"] = deepcopy(timeout_fallback)
                state["fallbackReason"] = "no_completed_trial"
            else:
                reason = "timeout" if timed_out else state.get("lastError", "empty search space")
                raise ValueError(f"HYPERPARAMETER_SEARCH_NO_SUCCESS: {reason}")
        state["durationSeconds"] = time.monotonic() - started
        state["budgetSeconds"] = budget_seconds
        return state


def select_path(X, y, path, budget_seconds, seed=0, metrics=None,
                fold_features=None, eeg_context=None, calibration_reference=None,
                inner_splits=None):
    """Select a complete path using only the supplied outer training partition.

    EEG callbacks receive indices relative to this partition and the candidate
    path; they must fit fresh transformations for those inner training epochs.
    ``inner_splits`` replaces the shuffled inner folds with prepared ones, so that
    neighbouring windows of a recording are not divided between them.
    """
    import numpy as np
    from sklearn.metrics import accuracy_score, f1_score
    from sklearn.model_selection import StratifiedKFold
    from .compute_handler import _build_pipeline, _compute_roc_auc, _settings_to_dict
    from .parameter_space import suggest_path

    counts = y.value_counts()
    if len(counts) < 2 or counts.min() < 2:
        raise ValueError("Hyperparameter selection requires two training samples per class")
    eligible = np.arange(len(y))
    if calibration_reference is not None:
        eligible = eligible[eligible != calibration_reference[0]]
        counts = y.iloc[eligible].value_counts()
        if len(counts) != y.nunique() or counts.min() < 2:
            raise ValueError("ASR selection requires two non-reference training samples per class")
    if inner_splits is not None:
        splits, inner_folds = inner_splits, len(inner_splits)
    else:
        inner_folds = min(3, int(counts.min()))
        splitter = StratifiedKFold(n_splits=inner_folds, shuffle=True, random_state=seed)
        splits = []
        for train, validation in splitter.split(eligible, y.iloc[eligible]):
            train = eligible[train]
            if calibration_reference is not None:
                train = np.sort(np.append(train, calibration_reference[0]))
            splits.append((train, eligible[validation]))
    training_count = min(len(train) for train, _ in splits)
    feature_count = X.shape[1] if fold_features is None else (
        len(eeg_context["channels"]) * eeg_context["samples_per_epoch"]
    )
    weights = np.array([float((metrics or {}).get(name) or 0)
                        for name in ("accuracy", "f1", "rocAuc")])
    if not np.isfinite(weights).all() or (weights < 0).any():
        raise ValueError("Hyperparameter scoring weights must be finite and non-negative")
    if weights.sum() == 0:
        weights[:] = 1
    weights /= weights.sum()

    baseline = deepcopy(path)
    for node in baseline:
        if node.get("stage") in {"FEATURE_EXTRACTION", "DIMENSIONALITY_REDUCTION", "CLASSIFICATION"}:
            settings = _settings_to_dict(node.get("settings") or [])
            settings.setdefault("random_state", str(seed))
            node["settings"] = [{"key": key, "value": value} for key, value in settings.items()]

    baseline_configuration = {
        "path": baseline,
        "innerFolds": inner_folds,
        "scoringWeights": dict(zip(("accuracy", "f1", "rocAuc"), weights.tolist())),
    }
    if calibration_reference is not None:
        baseline_configuration["calibrationEpochIndex"] = calibration_reference[1]

    def evaluate(trial):
        selected = baseline if trial.number == 0 else suggest_path(
            trial, baseline, feature_count, training_count, eeg_context=eeg_context,
        )
        for key, value in {**baseline_configuration, "path": selected}.items():
            trial.set_user_attr(key, value)
        classifier = selected[-1]
        settings = _settings_to_dict(classifier.get("settings") or [])
        scores = []
        for train, validation in splits:
            y_train, y_validation = y.iloc[train], y.iloc[validation]
            if fold_features is None:
                X_train, X_validation = X.iloc[train], X.iloc[validation]
            else:
                X_train, X_validation, _ = fold_features(train, validation, y_train, selected)
            model = _build_pipeline(
                classifier.get("technology") or "svm", settings,
                selected[:-1] if fold_features is None else [],
            )
            model.fit(X_train, y_train)
            predicted = model.predict(X_validation)
            values = [accuracy_score(y_validation, predicted),
                      f1_score(y_validation, predicted, average="weighted"),
                      _compute_roc_auc(model, X_validation, y_validation)]
            scores.append(float(np.dot(weights, values)))
        return float(np.mean(scores))

    return timed_search(evaluate, budget_seconds, seed=seed,
                        timeout_fallback=baseline_configuration)


if __name__ == "__main__":
    import cloudpickle

    evaluate, seed, n_trials = cloudpickle.loads(Path(sys.argv[1]).read_bytes())
    _search(evaluate, Path(sys.argv[2]), float(sys.argv[3]), seed, n_trials)
