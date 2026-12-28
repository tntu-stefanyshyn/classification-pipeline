import hashlib
import json
import math
import os
import sys
import tempfile
import time
from contextlib import ExitStack, contextmanager
from importlib.metadata import version
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import boto3 # type: ignore
import numpy as np # type: ignore
import pandas as pd
from joblib import Parallel, delayed
from sklearn.decomposition import FastICA, PCA
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
  accuracy_score,
  confusion_matrix,
  f1_score,
  roc_auc_score,
)
from sklearn.model_selection import ShuffleSplit, StratifiedShuffleSplit
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, StandardScaler
from sklearn.svm import SVC
if __package__:
    from .machine_info import collect_machine_info
    from .graphql.completePipeline import completePipeline
    from .graphql.graphqlRequest import graphqlRequest
    from .graphql.updatePipelineProgress import updatePipelineProgress
else:
    from machine_info import collect_machine_info
    from graphql.completePipeline import completePipeline
    from graphql.graphqlRequest import graphqlRequest
    from graphql.updatePipelineProgress import updatePipelineProgress

STAGE_LABELS_UA: Dict[str, str] = {
    "PREPROCESSING": "Попередня обробка",
    "DATA_ENHANCEMENT": "Покращення даних",
    "FEATURE_EXTRACTION": "Видобування ознак",
    "DIMENSIONALITY_REDUCTION": "Зниження розмірності",
    "CLASSIFICATION": "Класифікація",
}

MAX_FOLDS = 20

CNN_TECHNOLOGY = "cnn"


def _use_package_imports() -> None:
    """Make ``aws_jobs`` importable when the container runs this file as a script.

    Objects sent to Dask workers and search processes must carry canonical names.
    """
    source_root = str(Path(__file__).resolve().parents[1])
    if source_root not in sys.path:
        sys.path.insert(0, source_root)


def _is_cnn(node) -> bool:
    return (
        str(node.get("stage") or "").upper() == "CLASSIFICATION"
        and str(node.get("technology") or "").strip().lower() == CNN_TECHNOLOGY
    )

# The claimed execution this process reports for (payload "executionId"); the backend ignores
# reports from an execution that is no longer the run's current one.
_execution_id: Optional[str] = None


def _vector_length(values: List[float]) -> float:
    return math.sqrt(sum(value * value for value in values))


def _emit(
  backend_url: str,
  pipelineId: str,
  message: Optional[str] = None,
  progress: Optional[float] = None,
  token: Optional[str] = None,
) -> None:
  updatePipelineProgress(
    backend_url=backend_url,
    pipelineId=pipelineId,
    token=token,
    message=message,
    progress=progress,
    executionId=_execution_id,
  )


def _format_step_log(action: str, technology: str, stage: str) -> str:
    stage_ua = STAGE_LABELS_UA.get(stage, stage) or "Невідомий етап"
    technology_label = technology.strip() or stage_ua or "Невідомий крок"
    return f'{action} "{technology_label}", етап {stage_ua}'

def _load_payload() -> Dict[str, Any]:
    raw = sys.stdin.read()
    if not raw.strip():
        raw = os.getenv("COMPUTE_PAYLOAD_JSON", "")
    if not raw.strip():
        raise ValueError("PAYLOAD_NOT_FOUND", raw)
    return json.loads(raw)


def _resolve_token(payload: Dict[str, Any]) -> Optional[str]:
    return payload.get("backend_token") or os.getenv("COMPUTE_BACKEND_TOKEN")


def _fetch_path_from_backend(
    backend_url: str, pipelineId: str, token: Optional[str] = None
):
    run_query = """
      query Pipeline($pipelineId: ID!) {
        pipeline(pipelineId: $pipelineId) {
          experimentId
          pathNodeIds
        }
      }
    """
    run_payload = graphqlRequest(backend_url, run_query, {"pipelineId": pipelineId}, token)
    run = run_payload.get("pipeline")
    if not run:
        raise ValueError("PIPELINE_NOT_FOUND")

    experiment_id = run.get("experimentId")
    path_node_ids = run.get("pathNodeIds") or []
    if not experiment_id:
        raise ValueError("EXPERIMENT_NOT_FOUND")

    experiment_query = """
      query ExperimentForRun($id: ID!) {
        experiment(_id: $id) {
          _id
          fileId
          graph {
            settings {
              folds
              predictDataPercent
              windowSamples
              windowGapSamples
              samplingRateHz
              hyperOptimizationMinutesPerPipeline
              metrics {
                accuracy
                f1
                rocAuc
                ntps
              }
            }
            nodes {
              _id
              stage
              technology
              settings {
                key
                value
              }
            }
          }
        }
      }
    """
    experiment_payload = graphqlRequest(
        backend_url, experiment_query, {"id": experiment_id}, token
    )
    experiment = experiment_payload.get("experiment")
    if not experiment:
        raise ValueError("Experiment not found")

    nodes = (experiment.get("graph") or {}).get("nodes") or []
    node_map = {node.get("_id"): node for node in nodes}
    path_nodes = []
    for node_id in path_node_ids:
        node = node_map.get(node_id)
        if not node:
            raise ValueError("Graph path nodes are missing")
        path_nodes.append(node)

    file_id = experiment.get("fileId")
    graph_settings = (experiment.get("graph") or {}).get("settings") or {}
    return path_nodes, file_id, graph_settings


def _fetch_signed_download_url(
    backend_url: str, file_id: str, token: Optional[str] = None
) -> str:
    query = """
      query SignedDownloadUrl($fileId: ID!) {
        signedDownloadUrl(fileId: $fileId) {
          url
        }
      }
    """
    payload = graphqlRequest(backend_url, query, {"fileId": file_id}, token)
    url = (payload.get("signedDownloadUrl") or {}).get("url")
    if not url:
        raise ValueError("FILE_URL_NOT_FOUND")
    return url


def _download_s3_to_temp(bucket: str, key: str) -> str:
    client = boto3.client("s3")
    tmp = tempfile.NamedTemporaryFile(prefix="eeg-", suffix=".csv", delete=False)
    try:
        client.download_fileobj(bucket, key, tmp)
        return tmp.name
    finally:
        tmp.close()


def _load_dataframe(
    payload: Dict[str, Any], backend_url: Optional[str], token: Optional[str] = None
) -> pd.DataFrame:
    file_url = payload.get("file_url") or ""
    file_path = payload.get("file_path") or ""
    temp_path = ""

    if not file_url and not file_path:
        bucket = payload.get("file_s3_bucket") or ""
        key = payload.get("file_s3_key") or ""
        if bucket and key:
            temp_path = _download_s3_to_temp(bucket, key)
            file_path = temp_path
        elif backend_url and payload.get("file_id"):
            file_url = _fetch_signed_download_url(backend_url, payload.get("file_id"), token)  # type: ignore

    if not file_url and not file_path:
        if not payload.get("file_id"):
            raise ValueError("EXPERIMENT_FILE_NOT_CONFIGURED")
        raise ValueError("FILE_URL_NOT_FOUND")

    try:
        df = pd.read_csv(file_url or file_path, sep=";", dtype={"epoch_id": str, "class": str})
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass

    if df.empty:
        raise ValueError("EEG_FILE_EMPTY")
    return df


def _settings_to_dict(settings: List[Dict[str, Any]]) -> Dict[str, str]:
    result: Dict[str, str] = {}
    for entry in settings or []:
        key = str(entry.get("key") or "").strip()
        if not key:
            continue
        value = entry.get("value")
        if value is None:
            continue
        normalized_value = str(value).strip()
        if not normalized_value:
            continue
        result[key] = normalized_value
    return result


def _get_setting(settings: Dict[str, str], key: str) -> Optional[str]:
    value = settings.get(key)
    if value is None:
        return None
    normalized = str(value).strip()
    return normalized or None


def _to_float(value: Any, default: Optional[float] = None) -> Optional[float]:
    if isinstance(value, (int, float)) and np.isfinite(value):
        return float(value)
    if isinstance(value, str) and value.strip():
        try:
            return float(value)
        except ValueError:
            return default
    return default


def _to_int(value: Any, default: Optional[int] = None) -> Optional[int]:
    if isinstance(value, int):
        return value
    if isinstance(value, float) and np.isfinite(value):
        return int(value)
    if isinstance(value, str) and value.strip():
        try:
            return int(float(value))
        except ValueError:
            return default
    return default


def _to_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "y"}
    return default


INVALID_FILE_ERROR = "Невалідний файл"


def _validate_eeg_dataframe(df: pd.DataFrame) -> None:
    if df.shape[1] < 3:
        raise ValueError(INVALID_FILE_ERROR)

    missing_mask = np.asarray(df.isna())
    if missing_mask.any():
        raise ValueError(INVALID_FILE_ERROR)

    feature_frame = df.iloc[:, 1:]
    feature_columns = feature_frame.columns
    for column_name in feature_columns:
        column = feature_frame[column_name]
        if not pd.api.types.is_numeric_dtype(column):
            raise ValueError(INVALID_FILE_ERROR)

    values = np.asarray(feature_frame, dtype=float)
    if not np.isfinite(values).all():
        raise ValueError(INVALID_FILE_ERROR)


def _prepare_features(df: pd.DataFrame) -> Tuple[pd.DataFrame, pd.Series]:
    _validate_eeg_dataframe(df)

    y = df.iloc[:, 0].astype(str).str.strip()
    X = df.iloc[:, 1:]
    if X.empty:
        raise ValueError(INVALID_FILE_ERROR)

    return X, y


def _signed_log(values):
    return np.sign(values) * np.log1p(np.abs(values))


def _build_ica(settings: Dict[str, str]):
    transformer_kwargs: Dict[str, Any] = {}
    n_components = _to_int(_get_setting(settings, "n_components"))
    if n_components is not None:
        transformer_kwargs["n_components"] = n_components

    algorithm = _get_setting(settings, "algorithm")
    if algorithm is not None:
        transformer_kwargs["algorithm"] = algorithm.lower()

    whiten = _get_setting(settings, "whiten")
    if whiten is not None:
        whiten_value: Any = whiten.lower()
        if whiten_value in {"false", "none", "0"}:
            whiten_value = False
        transformer_kwargs["whiten"] = whiten_value

    fun = _get_setting(settings, "fun")
    if fun is not None:
        transformer_kwargs["fun"] = fun.lower()

    max_iter = _to_int(_get_setting(settings, "max_iter"))
    if max_iter is not None and max_iter > 0:
        transformer_kwargs["max_iter"] = max_iter

    tol = _to_float(_get_setting(settings, "tol"))
    if tol is not None:
        transformer_kwargs["tol"] = tol

    random_state = _to_int(_get_setting(settings, "random_state"))
    if random_state is not None:
        transformer_kwargs["random_state"] = random_state

    return FastICA(**transformer_kwargs)


def _parse_pca_components(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        raw = value.strip().lower()
        if not raw:
            return None
        if raw == "mle":
            return "mle"
        try:
            numeric = float(raw)
        except ValueError:
            return None
        if numeric.is_integer() and "." not in raw:
            return int(numeric)
        return numeric
    return None


def _build_pca(settings: Dict[str, str]):
    transformer_kwargs: Dict[str, Any] = {}
    n_components = _parse_pca_components(_get_setting(settings, "n_components"))
    if n_components is not None:
        transformer_kwargs["n_components"] = n_components

    svd_solver = _get_setting(settings, "svd_solver")
    if svd_solver is not None:
        transformer_kwargs["svd_solver"] = svd_solver.lower()

    whiten_raw = _get_setting(settings, "whiten")
    if whiten_raw is not None:
        transformer_kwargs["whiten"] = _to_bool(whiten_raw, False)

    iterated_power = _get_setting(settings, "iterated_power")
    if iterated_power is not None:
        transformer_kwargs["iterated_power"] = int(iterated_power) if iterated_power != "auto" else iterated_power

    random_state = _to_int(_get_setting(settings, "random_state"))
    if random_state is not None:
        transformer_kwargs["random_state"] = random_state

    tol = _to_float(_get_setting(settings, "tol"))
    if tol is not None:
        transformer_kwargs["tol"] = tol

    return PCA(**transformer_kwargs)


def _build_classifier(technology: str, settings: Dict[str, str]):
    normalized = technology.strip().lower()

    if normalized == "svm":
        classifier_kwargs: Dict[str, Any] = {"probability": True}
        c_value = _to_float(_get_setting(settings, "c"))
        if c_value is not None:
            classifier_kwargs["C"] = c_value

        kernel = _get_setting(settings, "kernel")
        if kernel is not None:
            classifier_kwargs["kernel"] = kernel.lower()

        degree = _to_int(_get_setting(settings, "degree"))
        if degree is not None:
            classifier_kwargs["degree"] = degree

        gamma = _get_setting(settings, "gamma")
        if gamma is not None:
            try:
                classifier_kwargs["gamma"] = float(gamma)
            except (TypeError, ValueError):
                classifier_kwargs["gamma"] = gamma

        coef0 = _to_float(_get_setting(settings, "coef0"))
        if coef0 is not None:
            classifier_kwargs["coef0"] = coef0

        shrinking = _get_setting(settings, "shrinking")
        if shrinking is not None:
            classifier_kwargs["shrinking"] = _to_bool(shrinking, True)

        tol = _to_float(_get_setting(settings, "tol"))
        if tol is not None:
            classifier_kwargs["tol"] = tol

        max_iter = _to_int(_get_setting(settings, "max_iter"))
        if max_iter is not None:
            classifier_kwargs["max_iter"] = max_iter

        class_weight_raw = _get_setting(settings, "class_weight")
        if class_weight_raw is not None and class_weight_raw.lower() == "balanced":
            classifier_kwargs["class_weight"] = "balanced"

        random_state = _to_int(_get_setting(settings, "random_state"))
        if random_state is not None:
            classifier_kwargs["random_state"] = random_state

        return SVC(**classifier_kwargs)

    if normalized == CNN_TECHNOLOGY:
        _use_package_imports()
        from aws_jobs.cnn import TemporalConvClassifier

        classifier_kwargs: Dict[str, Any] = {}
        for key, parser in (("filters", _to_int), ("kernel_size", _to_int),
                            ("dropout", _to_float), ("epochs", _to_int),
                            ("batch_size", _to_int), ("learning_rate", _to_float),
                            ("random_state", _to_int)):
            raw = _get_setting(settings, key)
            if raw is None:
                continue
            value = parser(raw)
            if value is None:
                raise ValueError(f"CNN {key} must be a number")
            classifier_kwargs[key] = value
        optimizer = _get_setting(settings, "optimizer")
        if optimizer is not None:
            classifier_kwargs["optimizer"] = optimizer.lower()
        return TemporalConvClassifier(**classifier_kwargs)

    if normalized == "mlp":
        classifier_kwargs: Dict[str, Any] = {"hidden_layer_sizes": (128, 64)}
        epochs = _to_int(_get_setting(settings, "epochs"))
        if epochs is not None and epochs > 0:
            classifier_kwargs["max_iter"] = epochs

        batch_size = _to_int(_get_setting(settings, "batch_size"))
        if batch_size is not None and batch_size > 0:
            classifier_kwargs["batch_size"] = batch_size

        learning_rate = _to_float(_get_setting(settings, "learning_rate"))
        if learning_rate is not None:
            classifier_kwargs["learning_rate_init"] = learning_rate

        optimizer = _get_setting(settings, "optimizer")
        if optimizer is not None:
            classifier_kwargs["solver"] = "sgd" if optimizer.lower() == "sgd" else "adam"

        random_state = _to_int(_get_setting(settings, "random_state"))
        if random_state is not None:
            classifier_kwargs["random_state"] = random_state

        return MLPClassifier(**classifier_kwargs)

    classifier_kwargs = {}
    for key, parameter, parser in (("c", "C", _to_float), ("max_iter", "max_iter", _to_int),
                                    ("random_state", "random_state", _to_int)):
        value = parser(_get_setting(settings, key))
        if value is not None:
            classifier_kwargs[parameter] = value
    return LogisticRegression(**classifier_kwargs)


def _classifier_identity(classifier: Any) -> Dict[str, Optional[str]]:
    """Name the class that was actually trained and the library that implements it."""
    kind = type(classifier)
    library = {"sklearn": "scikit-learn", "aws_jobs": "torch"}.get(kind.__module__.split(".")[0])
    return {
        "classifierClass": f"{kind.__module__}.{kind.__qualname__}",
        "classifierLibrary": library,
        "classifierLibraryVersion": version(library) if library else None,
    }


def _compute_roc_auc(model: Any, X_val: pd.DataFrame, y_val: pd.Series) -> float:
    scores: Any = None
    try:
        if hasattr(model, "predict_proba"):
            scores = model.predict_proba(X_val)
    except Exception:
        scores = None

    if scores is None:
        try:
            if hasattr(model, "decision_function"):
                scores = model.decision_function(X_val)
        except Exception:
            scores = None

    if scores is None:
        return 0.0

    try:
        scores_array = np.asarray(scores)
        unique_labels = pd.Series(y_val).nunique(dropna=True)
        if unique_labels <= 2:
            if scores_array.ndim == 2 and scores_array.shape[1] > 1:
                positive_scores = scores_array[:, 1]
            else:
                positive_scores = scores_array.ravel()
            return float(roc_auc_score(y_val, positive_scores))
        return float(roc_auc_score(y_val, scores_array, multi_class="ovr", average="macro"))
    except Exception:
        return 0.0


def _build_pipeline(technology, settings, preprocessing_nodes):
    # Construct inside each task: no fitted estimator is shared across folds.
    steps = []
    for index, node in enumerate(preprocessing_nodes or []):
        stage = str(node.get("stage") or "").upper()
        node_settings = _settings_to_dict(node.get("settings") or [])
        name = f"step_{index}"
        if stage == "PREPROCESSING":
            if _to_bool(_get_setting(node_settings, "log")):
                steps.append((f"{name}_log", FunctionTransformer(_signed_log)))
            steps.append((name, StandardScaler()))
        elif stage == "FEATURE_EXTRACTION":
            steps.append((name, _build_ica(node_settings)))
        elif stage == "DIMENSIONALITY_REDUCTION":
            steps.append((name, _build_pca(node_settings)))
        elif stage == "DATA_ENHANCEMENT":
            raise ValueError(f"Unsupported artifact suppression technology: {node.get('technology')}")
    steps.append(("classifier", _build_classifier(technology, settings)))
    return Pipeline(steps)


@contextmanager
def _dask_backend(X, y, folds):
    from distributed import Client, LocalCluster
    from joblib import cpu_count, parallel_backend
    from joblib._dask import DaskDistributedBackend

    class CVBackend(DaskDistributedBackend):
        def effective_n_jobs(self, n_jobs):
            # Joblib executes in the driver when this is 1. Keep submission to
            # Dask even on a single-thread scheduler; Dask controls concurrency.
            return max(2, super().effective_n_jobs(n_jobs))

    address = os.getenv("DASK_SCHEDULER_ADDRESS", "").strip()
    with ExitStack() as stack:
        if address:
            client = stack.enter_context(Client(address, set_as_default=False))
        else:
            raw_workers = os.getenv("DASK_NUM_WORKERS", "").strip()
            workers = int(raw_workers) if raw_workers else min(folds, cpu_count(), 4)
            if workers < 1:
                raise ValueError("DASK_NUM_WORKERS must be a positive integer")
            cluster = stack.enter_context(LocalCluster(
                n_workers=min(workers, folds), threads_per_worker=1,
                processes=True, dashboard_address=None,
            ))
            client = stack.enter_context(Client(cluster, set_as_default=False))
        client.wait_for_workers(1, timeout=30)
        stack.enter_context(parallel_backend(CVBackend(client=client, scatter=[X, y])))
        yield client


def _compute_fold(
    fold_index, train_idx, val_idx, X, y, technology, settings, labels,
    preprocessing_nodes, fold_features, random_state,
    search_options=None,
):
    y_train, y_val = y.iloc[train_idx], y.iloc[val_idx]
    search = None
    selected_path = None
    if search_options is not None:
        # Container script execution and independently started Dask workers must
        # import the same canonical package when serializing the objective.
        _use_package_imports()
        from aws_jobs.hyperparameter_search import select_path

        path = search_options.get("path") or list(preprocessing_nodes or []) + [{
            "stage": "CLASSIFICATION", "technology": technology,
            "settings": [{"key": key, "value": value} for key, value in settings.items()],
        }]

        def inner_features(train, validation, labels, candidate_path):
            return fold_features(np.asarray(train_idx)[train], np.asarray(train_idx)[validation],
                                 labels, candidate_path)

        calibration_reference = None
        inner_splits = getattr(fold_features, "inner_splits", None)
        if fold_features is not None and inner_splits is None and any(
            _eeg_algorithm(node) == "asr" for node in path
        ):
            marked = getattr(fold_features, "calibration_indices", [])
            positions = np.flatnonzero(np.isin(train_idx, marked))
            if not len(positions):
                raise ValueError("ASR split has no training epoch marked asr_clean=1")
            position = int(positions[np.argmin(np.asarray(train_idx)[positions])])
            calibration_reference = (position, int(train_idx[position]))

        search = select_path(
            X.iloc[train_idx], y_train, path, search_options["budget_seconds"],
            seed=random_state if random_state is not None else 0,
            metrics=search_options.get("metrics"),
            fold_features=inner_features if fold_features is not None else None,
            eeg_context=search_options.get("eeg_context"),
            calibration_reference=calibration_reference,
            inner_splits=inner_splits(train_idx) if inner_splits is not None else None,
        )
        selected_path = search["configuration"]["path"]
        settings = _settings_to_dict(selected_path[-1].get("settings") or [])
        preprocessing_nodes = selected_path[:-1]

    # NTPS measures final training/prediction, independently of the search budget.
    started_at = time.perf_counter()
    metadata = None
    if fold_features is None:
        X_train, X_val = X.iloc[train_idx], X.iloc[val_idx]
    else:
        if selected_path is None:
            X_train, X_val, metadata = fold_features(train_idx, val_idx, y_train)
        else:
            X_train, X_val, metadata = fold_features(train_idx, val_idx, y_train, selected_path)

    model = _build_pipeline(technology, settings, preprocessing_nodes if fold_features is None else [])
    classifier = model.steps[-1][1]
    if metadata is not None and "random_state" in classifier.get_params():
        classifier.set_params(random_state=random_state)
    model.fit(X_train, y_train)
    if search is not None:
        search["classifierParameters"] = classifier.get_params()
    if metadata is not None:
        metadata["steps"].append({
            "algorithm": type(classifier).__name__,
            "parameters": classifier.get_params(),
            **_classifier_identity(classifier),
        })
    y_pred = model.predict(X_val)
    accuracy = float(accuracy_score(y_val, y_pred))
    f1 = float(f1_score(y_val, y_pred, average="weighted"))
    roc_auc = _compute_roc_auc(model, X_val, y_val)
    return {
        "index": fold_index,
        "accuracy": accuracy,
        "f1": f1,
        "roc_auc": roc_auc,
        "optimization": float(_vector_length([accuracy, f1, roc_auc])),
        "matrix": confusion_matrix(y_val, y_pred, labels=labels).tolist(),
        "prediction_count": len(val_idx),
        "duration": time.perf_counter() - started_at,
        "metadata": metadata,
        "search": search,
        "classifier": _classifier_identity(classifier),
    }


def _run_classifier(
    X: pd.DataFrame,
    y: pd.Series,
    technology: str,
    settings: Dict[str, str],
    graphStructureSettings: Dict[str, Any],
    progress_for_one_step: float,
    backend_url: str,
    pipelineId: str,
    token: Optional[str] = None,
    fold_features: Optional[Callable] = None,
    eeg_metadata: Optional[Dict[str, Any]] = None,
    preprocessing_nodes: Optional[List[Dict[str, Any]]] = None,
    progress_offset: float = 0,
    search_path: Optional[List[Dict[str, Any]]] = None,
    search_metadata: Optional[Dict[str, Any]] = None,
    classifier_identity: Optional[Dict[str, Any]] = None,
    window_splits: Optional[List[Tuple[Any, Any]]] = None,
):
    random_state = _to_int(_get_setting(settings, "random_state"))
    search_minutes = graphStructureSettings.get("hyperOptimizationMinutesPerPipeline")
    if (fold_features is not None or search_minutes is not None) and random_state is None:
        random_state = 0
    raw_folds = _to_int(graphStructureSettings.get("folds"))
    splitter_kwargs: Dict[str, Any] = {}

    if raw_folds is not None and raw_folds > 0:
        folds = min(raw_folds, MAX_FOLDS)
        if raw_folds > MAX_FOLDS:
            _emit(
                backend_url,
                pipelineId,
                message=f"Кількість кроків CV обмежено до {MAX_FOLDS} для стабільного виконання.",
                token=token,
            )
        splitter_kwargs["n_splits"] = folds

    predict_percent = _to_float(graphStructureSettings.get("predictDataPercent"))
    if predict_percent is None:
        predict_percent = _to_float(_get_setting(settings, "predict_percent"))
    if predict_percent is not None and 0 < predict_percent < 100:
        splitter_kwargs["test_size"] = predict_percent / 100.0

    if random_state is not None:
        splitter_kwargs["random_state"] = random_state

    labels = np.unique(y)
    if window_splits is not None:
        # Neighbouring samples would leak through a random split of windows.
        splits = window_splits
        splitter_name, test_size = "BlockedTimeSplit", splitter_kwargs.get("test_size")
    else:
        try:
            splitter = StratifiedShuffleSplit(**splitter_kwargs)
            splits = list(splitter.split(X, y))
        except Exception:
            splitter = ShuffleSplit(**splitter_kwargs)
            splits = list(splitter.split(X))
        splitter_name, test_size = type(splitter).__name__, getattr(splitter, "test_size", None)
    folds = len(splits)
    search_options = None
    if search_minutes is not None:
        search_seconds = float(search_minutes) * 60
        if not math.isfinite(search_seconds) or search_seconds <= 0:
            raise ValueError("Hyperparameter search budget must be finite and positive")
        search_options = {
            "path": search_path, "budget_seconds": search_seconds / folds,
            "metrics": graphStructureSettings.get("metrics"), "eeg_context": eeg_metadata,
        }

    if eeg_metadata is not None:
        eeg_metadata["splitter"] = {
            "algorithm": splitter_name,
            "n_splits": folds,
            "test_size": test_size,
            "random_state": random_state,
        }

    def tasks():
        for fold_index, (train_idx, val_idx) in enumerate(splits, start=1):
            _emit(
                backend_url, pipelineId,
                message=f"Початок перехресної валідації: крок {fold_index}/{folds}",
                progress=progress_offset, token=token,
            )
            yield delayed(_compute_fold)(
                fold_index, train_idx, val_idx, X, y, technology, settings, labels,
                preprocessing_nodes, fold_features, random_state,
                **({"search_options": search_options} if search_options is not None else {}),
            )

    results = []
    with _dask_backend(X, y, folds):
        # One fold per task; consume completions immediately, then restore split order.
        with Parallel(n_jobs=-1, batch_size=1, pre_dispatch="all", return_as="generator_unordered") as parallel:
            for result in parallel(tasks()):
                results.append(result)
                _emit(
                    backend_url, pipelineId,
                    message=f"Завершення перехресної валідації: крок {result['index']}/{folds}",
                    progress=progress_offset + progress_for_one_step * len(results) / folds,
                    token=token,
                )

    results.sort(key=lambda result: result["index"])
    if classifier_identity is not None and results:
        classifier_identity.update(results[0]["classifier"])
    if eeg_metadata is not None:
        eeg_metadata["folds"] = [result["metadata"] for result in results]
    if search_metadata is not None and search_options is not None:
        search_metadata.update({
            "method": "optuna.TPESampler", "budgetSeconds": search_seconds,
            "folds": [result["search"] for result in results],
        })

    channelNames = [str(label) for label in labels]
    return (
        [result["accuracy"] for result in results],
        [result["f1"] for result in results],
        [result["roc_auc"] for result in results],
        [result["optimization"] for result in results],
        [result["matrix"] for result in results],
        channelNames,
        results[0]["prediction_count"] if results else 0,
        [result["prediction_count"] for result in results],
        predict_percent,
        sum(result["duration"] for result in results),
        len(results),
    )


def _eeg_algorithm(node):
    stage = str(node.get("stage") or "").upper()
    technology = str(node.get("technology") or "").strip().casefold()
    if stage == "PREPROCESSING" and technology == "csp":
        return "csp"
    if stage == "DATA_ENHANCEMENT" and technology in {
        "asr",
        "artifact_suppression",
        "приглушення короткочасних артефактів",
        "transient artifact suppression / приглушення короткочасних артефактів",
        "artifact subspace reconstruction / реконструкція підпростору артефактів",
    }:
        return "asr"
    return None


_EEG_STEP_NAMES = {"csp": "CSP", "asr": "ASR", "ica": "ICA", "pca": "PCA"}


def _eeg_steps(path):
    """Return EEG transformations in graph order with their data contract.

    Each item is ``(algorithm, settings, options)``. Steps are never reordered:
    CSP and ASR need epochs x channels x samples input, ICA and PCA flatten
    their input into one feature row per epoch. CSP keeps the time axis only
    when ASR follows it directly; otherwise it extracts average power.

    Before a CNN every step keeps the time axis: CSP returns component time series,
    and ICA and PCA mix channels instead of flattening the epoch.
    """
    steps, keep_time = [], False
    for node in path:
        stage = str(node.get("stage") or "").upper()
        if stage == "CLASSIFICATION":
            keep_time = _is_cnn(node)
            break
        algorithm = _eeg_algorithm(node)
        technology = str(node.get("technology") or "").strip().lower()
        if algorithm is None:
            algorithm = {
                ("FEATURE_EXTRACTION", "ica"): "ica",
                ("DIMENSIONALITY_REDUCTION", "pca"): "pca",
            }.get((stage, technology))
        if algorithm is None or any(step[0] == algorithm for step in steps):
            raise ValueError(f"Incompatible or repeated EEG pipeline step: {stage}/{technology}")
        steps.append((algorithm, _settings_to_dict(node.get("settings") or []), {}))
    else:
        raise ValueError("An EEG pipeline requires a classification node")

    time_series, producer = True, None
    for position, (algorithm, _, options) in enumerate(steps, start=1):
        name = _EEG_STEP_NAMES[algorithm]
        if algorithm in {"csp", "asr"} and not time_series:
            raise ValueError(
                f"Incompatible EEG pipeline order: {name} (step {position}) requires "
                f"epochs x channels x samples, but {producer} before it "
                + ("mixes the channels. " if keep_time else "produces one feature vector per epoch. ")
                + "Steps run in graph order and are not reordered."
            )
        if algorithm == "csp":
            following = steps[position][0] if position < len(steps) else None
            options["transform_into"] = (
                "csp_space" if keep_time or following == "asr" else "average_power"
            )
            time_series = options["transform_into"] == "csp_space"
        elif algorithm == "asr" and position > 1 and steps[position - 2][0] == "csp":
            if not keep_time:
                time_series = False  # CSP component power follows ASR.
                options["component_power"] = True
        elif algorithm in {"ica", "pca"}:
            options["keep_time"] = keep_time
            time_series = False
        producer = f"{name} (step {position})" + (
            " with average_power output" if algorithm == "csp" and not time_series else
            " followed by CSP component power" if algorithm == "asr" and not time_series else ""
        )
    return steps


def _eeg_order(steps):
    """Executed operations; CSP before ASR emits its component power after ASR."""
    order = []
    for algorithm, _, options in steps:
        order.append(algorithm)
        if options.get("component_power"):
            order.append("csp_power")
    return order


def _has_epochs(df) -> bool:
    return {"epoch_id", "sample"}.issubset(df.columns)


def _load_windows(df, graph_settings):
    """Cut a CSV of continuous recordings into windows after a blocked split."""
    from aws_jobs.windows import DEFAULT_WINDOW_SAMPLES, WindowedRecordings

    X, y = _prepare_features(df)
    window = _to_int(graph_settings.get("windowSamples")) or DEFAULT_WINDOW_SAMPLES
    folds = _to_int(graph_settings.get("folds")) or 1
    percent = _to_float(graph_settings.get("predictDataPercent"), 20.0)
    return WindowedRecordings(
        X, y, window, _to_int(graph_settings.get("windowGapSamples")) or window,
        min(folds, MAX_FOLDS), percent / 100.0, _to_float(graph_settings.get("samplingRateHz")),
    )


def _prepare_eeg_run(df, path, graph_settings=None):
    _use_package_imports()
    from aws_jobs.eeg import (
        Epochs, apply_asr, apply_csp, clean_samples, csp_component_power,
    )

    graph_settings = graph_settings or {}
    # A CNN always needs a time axis; other paths use windows only when asked to.
    windowed = not _has_epochs(df) and (
        _is_cnn(path[-1]) or _to_int(graph_settings.get("windowSamples")) is not None
    )
    epochs = _load_windows(df, graph_settings) if windowed else Epochs.from_dataframe(df)
    steps = _eeg_steps(path)
    uses_asr = any(algorithm == "asr" for algorithm, _, _ in steps)
    if uses_asr and windowed and epochs.sampling_rate is None:
        raise ValueError("ASR on windows requires samplingRateHz in the graph settings")
    if uses_asr and not windowed and not epochs.calibration.any():
        raise ValueError("ASR requires training epochs marked asr_clean=1")

    code_hash = hashlib.sha256()
    for name in ("compute_handler.py", "eeg.py", "windows.py", "cnn.py"):
        code_hash.update(Path(__file__).with_name(name).read_bytes())
    metadata = {
        "code_sha256": code_hash.hexdigest(),
        "channels": epochs.channels,
        "sampling_rate_hz": epochs.sampling_rate,
        "samples_per_epoch": epochs.signal.shape[-1],
        "order": _eeg_order(steps),
        "dependencies": {
            name: version(name) for name in ("numpy", "scipy", "scikit-learn")
            + (("torch",) if _is_cnn(path[-1]) else ())
        },
        "folds": [],
    }
    if windowed:
        metadata["windowing"] = epochs.describe()

    def fold_features(train_idx, val_idx, labels, selected_path=None):
        train_idx, val_idx = np.asarray(train_idx), np.asarray(val_idx)
        train, validation = epochs.signal[train_idx], epochs.signal[val_idx]
        fold_steps = steps if selected_path is None else _eeg_steps(selected_path)
        fold = {
            "train_epochs": len(train), "validation_epochs": len(validation),
            "order": _eeg_order(fold_steps), "steps": [],
        }
        channels, space = list(epochs.channels), "channels"
        reference, clean_mask = None, None
        asr_settings = next((item for name, item, _ in fold_steps if name == "asr"), None)
        if windowed and asr_settings is not None:
            # Clean samples are chosen in the recorded channels, before CSP or any other step.
            clean_mask = clean_samples(
                np.concatenate(train, axis=1), epochs.sampling_rate, asr_settings,
            )
        elif asr_settings is not None:
            candidates = train_idx[epochs.calibration[train_idx]]
            if not len(candidates):
                raise ValueError("ASR split has no training epoch marked asr_clean=1")
            reference = int(candidates.min())
            # The reference is one of the training epochs, so every transformation
            # fitted before ASR reaches it through the training array.
            reference_position = int(np.flatnonzero(train_idx == reference)[0])

        for algorithm, settings, options in fold_steps:
            input_shape = list(train.shape[1:])
            if algorithm == "asr":
                cleaned, info = apply_asr(
                    np.concatenate((train, validation)),
                    np.concatenate(train, axis=1) if windowed else train[reference_position],
                    channels, epochs.sampling_rate, settings,
                    **({"clean_mask": clean_mask} if windowed else {}),
                )
                train, validation = cleaned[:len(train)], cleaned[len(train):]
                info["calibration"] = {
                    "source": "clean_samples_of_training_windows",
                    "clean_fraction": float(clean_mask.mean()), "space": space,
                } if windowed else {
                    "source": "marked_training_epoch", "epoch_id": epochs.ids[reference],
                    "space": space,
                }
                if options.get("component_power"):
                    # Output of the CSP node: component power, computed from the
                    # ASR-reconstructed components. Recorded as its own entry.
                    info.update(step=algorithm, input_shape=input_shape,
                                output_shape=list(train.shape[1:]))
                    fold["steps"].append(info)
                    input_shape = list(train.shape[1:])
                    train, validation, info = csp_component_power(train, validation, power_log)
                    algorithm = "csp_power"
            elif algorithm == "csp":
                train, validation, info = apply_csp(
                    train, labels, validation, settings, options["transform_into"],
                )
                if options["transform_into"] == "csp_space":
                    channels, space = info["output_channels"], "csp_space"
                    power_log = info["power_log"]
                    if _is_cnn((selected_path or path)[-1]):
                        del info["power_log"]  # A CNN reads the components, not their power.
            else:
                transformer = _build_ica(settings) if algorithm == "ica" else _build_pca(settings)
                if options["keep_time"]:
                    # Rows are time samples, columns are channels.
                    samples = train.shape[2]
                    transformer.fit(train.transpose(0, 2, 1).reshape(-1, train.shape[1]))
                    train, validation = (
                        transformer.transform(part.transpose(0, 2, 1).reshape(-1, part.shape[1]))
                        .reshape(len(part), samples, -1).transpose(0, 2, 1)
                        for part in (train, validation)
                    )
                else:
                    train = transformer.fit_transform(train.reshape(len(train), -1))
                    validation = transformer.transform(validation.reshape(len(validation), -1))
                info = {
                    "algorithm": type(transformer).__name__,
                    "parameters": transformer.get_params(),
                }
            info.update(step=algorithm, input_shape=input_shape, output_shape=list(train.shape[1:]))
            fold["steps"].append(info)

        if _is_cnn((selected_path or path)[-1]):
            return train, validation, fold
        return train.reshape(len(train), -1), validation.reshape(len(validation), -1), fold

    if windowed:
        fold_features.splits = epochs.splits
        fold_features.inner_splits = epochs.inner_splits
    else:
        fold_features.calibration_indices = np.flatnonzero(epochs.calibration)
    return epochs.labels, fold_features, metadata


def run_compute(payload: Dict[str, Any]) -> Dict[str, Any]:
    global _execution_id
    _execution_id = payload.get("executionId")
    backend_url = os.getenv("COMPUTE_BACKEND_URL", "")
    pipelineId = payload.get("pipelineId")
    token = _resolve_token(payload)
    started_at = time.time()

    if not backend_url or not pipelineId or not _execution_id:
        raise ValueError("MISSING_PARAMS")
    
    path = []
    if backend_url and pipelineId:
        path, file_id, graphStructureSettings = _fetch_path_from_backend(
            backend_url, pipelineId, token
        )
        payload["path"] = path
        if file_id and not payload.get("file_id"):
            payload["file_id"] = file_id

    _emit(backend_url, pipelineId, message="Початок обчислення", progress=1, token=token)



    _emit(backend_url, pipelineId, message="Зчитування файлу ЕЕГ", progress=3, token=token)
    df = _load_dataframe(payload, backend_url or None, token)
    _emit(backend_url, pipelineId, message="Файл ЕЕГ зчитано", progress=5, token=token)

    # CNN and window settings need the time axis even without CSP or ASR.
    eeg_run = (
        any(_eeg_algorithm(node) or _is_cnn(node) for node in path)
        or _to_int(graphStructureSettings.get("windowSamples")) is not None
    )
    classifier_identity: Dict[str, Any] = {}
    classifier_options: Dict[str, Any] = {"classifier_identity": classifier_identity}
    window_splits = None
    if eeg_run:
        y, fold_features, eeg_metadata = _prepare_eeg_run(df, path, graphStructureSettings)
        window_splits = getattr(fold_features, "splits", None)
        classifier_options["window_splits"] = window_splits
        X = y  # The splitter needs only one row per epoch.
        classifier_options.update(fold_features=fold_features, eeg_metadata=eeg_metadata)
    else:
        X, y = _prepare_features(df)

    report: Dict[str, Any] = {}
    search_metadata: Dict[str, Any] = {}
    if graphStructureSettings.get("hyperOptimizationMinutesPerPipeline") is not None:
        classifier_options.update(search_path=path, search_metadata=search_metadata)
   
    total = len(path)
    progress_for_one_step = 90/ total
    preprocessing_nodes = []

    for index, node in enumerate(path, start=1):
        stage = str(node.get("stage") or "").upper()
        technology = str(node.get("technology") or "").strip()
        settings = _settings_to_dict(node.get("settings") or [])

        if eeg_run and stage != "CLASSIFICATION":
            continue
        progress = 5 + progress_for_one_step * (index - 1)

        _emit(
            backend_url,
            pipelineId,
            message=_format_step_log("Початок кроку", technology, stage),
            progress=progress,
            token=token,
        )

        if stage == "DATA_ENHANCEMENT":
            raise ValueError(f"Unsupported artifact suppression technology: {technology}")
        elif stage == "CLASSIFICATION":
            (
                accuracyScores,
                f1Scores,
                rocAucScores,
                optimizationIntermediateScores,
                confusionMatrixes,
                channelNames,
                predictionSampleCount,
                predictionSampleCounts,
                predictPercent,
                cv_duration,
                completed_fold_count,
            ) = _run_classifier(
                X,
                y,
                technology or "svm",
                settings,
                graphStructureSettings,
                progress_for_one_step,
                backend_url,
                pipelineId,
                token,
                preprocessing_nodes=preprocessing_nodes,
                progress_offset=progress,
                **classifier_options,
            )
            report["accuracyScores"] = accuracyScores
            report["f1Scores"] = f1Scores
            report["rocAucScores"] = rocAucScores
            report["optimizationIntermediateScores"] = optimizationIntermediateScores
            report["confusionMatrixes"] = confusionMatrixes
            report["channelNames"] = channelNames
            report["predictionSampleCount"] = predictionSampleCount
            report["predictionSampleCounts"] = predictionSampleCounts
            report["predictionDataPercent"] = predictPercent
            report["cvDuration"] = cv_duration
            report["completedFoldCount"] = completed_fold_count
            break
        if stage in {"PREPROCESSING", "FEATURE_EXTRACTION", "DIMENSIONALITY_REDUCTION"}:
            preprocessing_nodes.append(node)
        progress = 5 + progress_for_one_step * index
        _emit(
            backend_url,
            pipelineId,
            message=_format_step_log("Завершення кроку", technology, stage),
            progress=progress,
            token=token,
        )


    duration = max(time.time() - started_at, 0.0)
    if eeg_run:
        report["eegProcessing"] = json.dumps(eeg_metadata, ensure_ascii=False, allow_nan=False)
    if search_metadata:
        report["hyperparameterSearch"] = json.dumps(search_metadata, ensure_ascii=False, allow_nan=False)
    report.update(classifier_identity)
    # Windows are cut separately in every fold, so count those of one fold.
    report["sampleCount"] = len(y) if window_splits is None else round(
        sum(len(train) + len(test) for train, test in window_splits) / len(window_splits)
    )
    report["duration"] = duration

    _emit(backend_url, pipelineId, message="Обчислення завершено", progress=100, token=token)
    return report


def main() -> None:
    global _execution_id
    payload: Dict[str, Any] = {}
    try:
        payload = _load_payload()
        _execution_id = payload.get("executionId")

        token = _resolve_token(payload)
        backend_url = os.getenv("COMPUTE_BACKEND_URL", "")
        pipelineId = payload.get("pipelineId")

        if not backend_url or not pipelineId or not _execution_id:
            raise ValueError("MISSING_PARAMS")

        machine_info = None
        if os.getenv("AWS_BATCH_JOB_ID") or payload.get("queue") == "cloud":
            machine_info = collect_machine_info()
            mutation = """
              mutation UpdatePipelineMachineInfo($input: UpdatePipelineMachineInfoInput!) {
                updatePipelineMachineInfo(input: $input)
              }
            """
            response = graphqlRequest(backend_url, mutation, {
                "input": {
                    "pipelineId": pipelineId,
                    "executionId": _execution_id,
                    "machineInfo": machine_info,
                }
            }, token)
            if response.get("updatePipelineMachineInfo") is not True:
                raise RuntimeError("EXECUTOR_MACHINE_INFO_REPORT_REJECTED")

        result = run_compute(payload)

        completePipeline(
            backend_url=backend_url,
            payload=result,
            pipelineId=pipelineId,
            token=token,
            executionId=_execution_id,
            **({"machineInfo": machine_info} if machine_info is not None else {}),
        )
        print((json.dumps(result, indent=2)))
    except Exception as exc:
        backend_url = os.getenv("COMPUTE_BACKEND_URL", "")
        token = _resolve_token(payload)
        pipelineId = payload.get("pipelineId")
        message = f"{type(exc).__name__}: {exc}"

        if backend_url and pipelineId and _execution_id:
            try:
                _emit(backend_url, pipelineId, message=message, token=token)
            except Exception:
                pass
        raise

if __name__ == "__main__":
    main()
