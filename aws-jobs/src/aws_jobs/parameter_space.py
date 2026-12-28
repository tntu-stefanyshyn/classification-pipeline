"""Optuna distributions for the effective settings of supported path stages.

Seeds and validation settings remain fixed. Component limits depend on training
dimensions and on preceding sampled stages, never on prediction data.
"""

from copy import deepcopy

MAX_KERNEL_SIZE = 125


def suggest_path(trial, path, feature_count, training_count, eeg_context=None):
    from .compute_handler import _eeg_algorithm, _settings_to_dict

    selected = deepcopy(path)
    width = feature_count
    final = path[-1]
    is_cnn = str(final.get("technology") or "").strip().lower() == "cnn"
    row_count = training_count
    if is_cnn:
        # Before a CNN, ICA and PCA treat time samples as rows and channels as features.
        width = len(eeg_context["channels"])
        row_count = training_count * eeg_context["samples_per_epoch"]
    for index, node in enumerate(selected):
        stage = str(node.get("stage") or "").upper()
        technology = str(node.get("technology") or "").strip().lower()
        settings = _settings_to_dict(node.get("settings") or [])
        prefix = f"{index}:{node.get('_id') or technology}"

        def categorical(key, choices, suffix=""):
            value = trial.suggest_categorical(f"{prefix}.{key}{suffix}", choices)
            settings[key] = str(value).lower() if isinstance(value, bool) else str(value)
            return value

        def integer(key, low, high, log=False, suffix=""):
            value = trial.suggest_int(f"{prefix}.{key}{suffix}", low, high, log=log)
            settings[key] = str(value)
            return value

        def real(key, low, high, log=False, suffix=""):
            value = trial.suggest_float(f"{prefix}.{key}{suffix}", low, high, log=log)
            settings[key] = str(value)
            return value

        algorithm = _eeg_algorithm(node)
        if algorithm == "csp":
            width = integer("n_components", 1, len(eeg_context["channels"]))
            reg = categorical("reg", ["auto", "ledoit_wolf", "oas", "none", "numeric"])
            if reg == "numeric":
                real("reg", 0.0, 1.0, suffix=".value")
            # Before ASR, log applies to the component power computed after ASR.
            # A CNN reads the component time series, so log would have no effect.
            if not is_cnn:
                categorical("log", [True, False])
            categorical("cov_est", ["concat", "epoch"])
            categorical("norm_trace", [True, False])
        elif algorithm == "asr":
            rate = eeg_context["sampling_rate_hz"]
            # A marked calibration epoch must hold ten ASR windows. Windowed runs calibrate
            # on all training windows, so one ASR window only has to fit into one of them.
            share = 1000 if eeg_context.get("windowing") else 100
            longest = min(1000.0, eeg_context["samples_per_epoch"] / rate * share)
            real("window_ms", min(longest, max(100.0, 2000.0 / rate)), longest)
            real("cutoff", 1.0, 100.0, log=True)
        elif stage == "PREPROCESSING":
            categorical("log", [True, False])
        elif stage == "FEATURE_EXTRACTION":
            whitening = ["unit-variance", "arbitrary-variance"]
            if width < row_count:
                whitening.append("false")
            whiten = categorical("whiten", whitening, suffix=f".{width < row_count}")
            if whiten != "false":
                width = integer("n_components", 1, max(1, min(width, row_count - 1)))
            else:
                settings.pop("n_components", None)
            categorical("algorithm", ["parallel", "deflation"])
            categorical("fun", ["logcosh", "exp", "cube"])
            integer("max_iter", 100, 1000, log=True)
            real("tol", 1e-6, 1e-2, log=True)
        elif stage == "DIMENSIONALITY_REDUCTION":
            limit = max(1, min(width, row_count - 1))
            mode = trial.suggest_categorical(f"{prefix}.components_mode", ["count", "ratio"])
            if mode == "ratio":
                real("n_components", 0.5, 0.999, suffix=".ratio")
                categorical("svd_solver", ["full", "auto"], suffix=".ratio")
                # The retained count depends on training variance. One component
                # is the only guaranteed bound for a following learned stage.
                width = 1
            else:
                solvers = ["auto", "full", "randomized"]
                if limit > 1:
                    solvers.append("arpack")
                solver = categorical("svd_solver", solvers, suffix=f".count.{limit > 1}")
                width = integer("n_components", 1, limit - (solver == "arpack"), suffix=".count")
            categorical("whiten", [True, False])
            categorical("iterated_power", ["auto", 0, 1, 2, 3, 4, 5, 7])
            real("tol", 1e-7, 1e-2, log=True)
        elif stage == "CLASSIFICATION" and technology == "svm":
            real("c", 1e-4, 1e4, log=True)
            kernel = categorical("kernel", ["linear", "poly", "rbf", "sigmoid"])
            if kernel != "linear":
                gamma = categorical("gamma", ["scale", "auto", "numeric"])
                if gamma == "numeric":
                    real("gamma", 1e-5, 10.0, log=True, suffix=".value")
            if kernel == "poly":
                integer("degree", 1, 5)
            if kernel in {"poly", "sigmoid"}:
                real("coef0", -1.0, 1.0)
            categorical("shrinking", [True, False])
            real("tol", 1e-5, 1e-2, log=True)
            integer("max_iter", 500, 10000, log=True)
            categorical("class_weight", ["none", "balanced"])
        elif stage == "CLASSIFICATION" and technology == "cnn":
            integer("filters", 4, 64, log=True)
            # The kernel cannot be longer than the window (no padding).
            integer("kernel_size", 1, min(MAX_KERNEL_SIZE, eeg_context["samples_per_epoch"]), log=True)
            real("dropout", 0.0, 0.7)
            integer("epochs", 10, 200, log=True)
            integer("batch_size", min(8, training_count), min(256, training_count), log=True)
            real("learning_rate", 1e-5, 0.1, log=True)
            categorical("optimizer", ["adam", "sgd", "rmsprop"])
        elif stage == "CLASSIFICATION" and technology == "mlp":
            integer("epochs", 20, 500, log=True)
            integer("batch_size", min(8, training_count), min(256, training_count), log=True)
            real("learning_rate", 1e-5, 0.1, log=True)
            categorical("optimizer", ["adam", "sgd"])
        elif stage == "CLASSIFICATION":
            real("c", 1e-4, 1e4, log=True)
            integer("max_iter", 100, 1000, log=True)
        else:
            raise ValueError(f"Unsupported optimization stage: {stage}/{technology}")
        if stage in {"FEATURE_EXTRACTION", "DIMENSIONALITY_REDUCTION", "CLASSIFICATION"}:
            settings.setdefault("random_state", "0")
        node["settings"] = [{"key": key, "value": value} for key, value in settings.items()]
    return selected
