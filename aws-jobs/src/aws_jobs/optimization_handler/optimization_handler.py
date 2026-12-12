import json
import math
import os
import sys
from typing import Any, Dict, List, Optional
from graphql.graphqlRequest import graphqlRequest
from graphql.updateExperimentProgress import updateExperimentProgress
from graphql.updateExperimentOptimizationResult import updateExperimentOptimizationResult
from graphql.updatePipelineOptimizationResult import updatePipelineOptimizationResult
from configuration_selection import SOLVER_NAME, select_configuration

METRIC_NAMES = ("accuracy", "f1", "rocAuc", "ntps")
# Metrics to maximize enter the integral score as 1 - normalized value.
MAXIMIZED_METRICS = ("accuracy", "f1", "rocAuc")

def _emit(
  backend_url: str,
  experimentId: str,
  message: Optional[str] = None,
  progress: Optional[float] = None,
  status: Optional[str] = None,
  token: Optional[str] = None,
) -> None:
  if not backend_url or not experimentId:
    return
  updateExperimentProgress(
    backend_url=backend_url,
    experimentId=experimentId,
    token=token,
    message=message,
    progress=progress,
    status=status,
  )


def _update_pipeline_optimization(
  backend_url: str,
  pipelineId: str,
  score: float,
  token: Optional[str] = None,
) -> None:
  if not backend_url or not pipelineId:
    return
  updatePipelineOptimizationResult(
    backend_url=backend_url,
    pipelineId=pipelineId,
    score=score,
    token=token,
  )


def _update_experiment_optimization(
  backend_url: str,
  experimentId: str,
  bestPipelineId: str,
  score: float,
  token: Optional[str] = None,
) -> None:
  if not backend_url or not experimentId or not bestPipelineId:
    return
  updateExperimentOptimizationResult(
    backend_url=backend_url,
    experimentId=experimentId,
    bestPipelineId=bestPipelineId,
    score=score,
    token=token,
  )


def _load_payload() -> Dict[str, Any]:
    raw = sys.stdin.read()
    if not raw.strip():
        raw = os.getenv("OPTIMIZATION_PAYLOAD_JSON", "")
    if not raw.strip():
        raise ValueError("Optimization payload is missing")
    payload = json.loads(raw)
    backend_url = str(payload.get("backend_url") or "").strip()
    experimentId = str(payload.get("experimentId") or "").strip()
    backend_token = str(payload.get("backend_token") or "").strip()
    raw_hyper_minutes = payload.get("hyper_optimization_minutes_per_pipeline")
    try:
        hyper_minutes = int(raw_hyper_minutes)
    except (TypeError, ValueError):
        hyper_minutes = 30
    if hyper_minutes < 1:
        hyper_minutes = 30
    if not backend_url or not experimentId:
        raise ValueError("MISSING_PARAMS")
    return {
        "backend_url": backend_url,
        "experimentId": experimentId,
        "backend_token": backend_token,
        "hyper_optimization_minutes_per_pipeline": hyper_minutes,
    }


def _to_number(value: Any) -> Optional[float]:
    if isinstance(value, (int, float)) and math.isfinite(value):
        return float(value)
    if isinstance(value, str) and value.strip():
        try:
            numeric = float(value)
        except ValueError:
            return None
        return numeric if math.isfinite(numeric) else None
    return None


def _compute_ntps(result: Dict[str, Any]) -> Optional[float]:
    sample_count = _to_number(result.get("sampleCount"))
    if sample_count is None or sample_count <= 0:
        return None

    cv_duration = result.get("cvDuration")
    completed_folds = result.get("completedFoldCount")
    if cv_duration is None and completed_folds is None:
        duration = _to_number(result.get("duration"))
        return duration / sample_count if duration is not None else None

    # With a recorded fold count and no separate CV timer, use the full run time.
    duration = _to_number(result.get("duration") if cv_duration is None else cv_duration)
    fold_count = _to_number(completed_folds)
    if (
        duration is None
        or duration < 0
        or fold_count is None
        or fold_count <= 0
        or not fold_count.is_integer()
    ):
        return None
    return duration / (sample_count * fold_count)


def _flatten_numeric(value: Any) -> List[float]:
    if value is None:
        return []
    if isinstance(value, dict):
        for key in ("values", "folds", "scores"):
            entry = value.get(key)
            if isinstance(entry, (list, tuple)):
                return _flatten_numeric(entry)
        values: List[float] = []
        for item in value.values():
            values.extend(_flatten_numeric(item))
        return values
    if isinstance(value, (list, tuple)):
        values: List[float] = []
        for item in value:
            values.extend(_flatten_numeric(item))
        return values
    numeric = _to_number(value)
    return [numeric] if numeric is not None else []

def vector_length(v: List[float]) -> float:
    return math.sqrt(sum(x * x for x in v))

def _min_max_normalize(values: List[float]) -> List[float]:
    if not values:
        return []
    min_value = min(values)
    max_value = max(values)
    if not math.isfinite(min_value) or not math.isfinite(max_value):
        return [0.0 for _ in values]
    if max_value == min_value:
        return [0.0 for _ in values]
    return [(value - min_value) / (max_value - min_value) for value in values]


def compute_integral_scores(
    parsed_pipelines: List[Dict[str, Any]],
    weights: Dict[str, float],
) -> List[float]:
    """Integral score F_i of every configuration (the evaluation model).

    The fold metrics are already aggregated per configuration. Every metric is
    min-max normalized over the configurations, metrics to maximize are turned
    into 1 - value, and the weighted sum gives F_i (a lower F_i is better).
    """
    normalized = {
        metric: _min_max_normalize(
            [item["metrics"][metric] for item in parsed_pipelines]
        )
        for metric in METRIC_NAMES
    }
    scores: List[float] = []
    for idx in range(len(parsed_pipelines)):
        score = 0.0
        for metric in METRIC_NAMES:
            value = normalized[metric][idx]
            if metric in MAXIMIZED_METRICS:
                value = 1.0 - value
            score += weights[metric] * value
        scores.append(score)
    return scores


def optimize(payload: Dict[str, Any]):
    backend_url = str(payload.get("backend_url") or "")
    experimentId = str(payload.get("experimentId") or "")
    token = str(payload.get("backend_token") or "")
    hyper_minutes = int(payload.get("hyper_optimization_minutes_per_pipeline") or 30)

    if not backend_url or not experimentId:
        raise ValueError("MISSING_PARAMS")

    _emit(
        backend_url,
        experimentId,
        message=f"Оптимізацію розпочато (бюджет {hyper_minutes} хв/конвеєр)",
        progress=0,
        status="optimizing",
        token=token,
    )

    experiment_query = """
      query ExperimentForOptimization($id: ID!) {
        experiment(_id: $id) {
          _id
          graph {
            settings {
              metrics {
                accuracy
                f1
                rocAuc
                ntps
              }
            }
          }
        }
      }
    """
    pipeline_query = """
      query PipelinesForOptimization($experimentId: ID!) {
        pipelines(experimentId: $experimentId) {
          _id
          status
          createdAt
          pathNodeIds
          computingResult {
            accuracyScores
            f1Scores
            rocAucScores
            sampleCount
            duration
            cvDuration
            completedFoldCount
          }
        }
      }
    """

    experiment_resp = graphqlRequest(
        backend_url,
        experiment_query,
        {"id": experimentId},
        token,
    )
    experiment = experiment_resp.get("experiment") if isinstance(experiment_resp, dict) else None
    metrics = (
        ((experiment or {}).get("graph") or {})
        .get("settings", {})
        .get("metrics", {})
        if isinstance(experiment, dict)
        else {}
    )
    if not metrics:
        raise ValueError("Graph metrics are not configured.")

    pipelines_resp = graphqlRequest(
        backend_url,
        pipeline_query,
        {"experimentId": experimentId},
        token,
    )
    pipelines = pipelines_resp.get("pipelines") if isinstance(pipelines_resp, dict) else []

    weights = metrics or {}
    accuracy_weight = float(weights.get("accuracy", 0) or 0)
    f1_weight = float(weights.get("f1", 0)or 0)
    roc_weight = float(weights.get("rocAuc", 0)or 0)
    ntps_weight = float(weights.get("ntps", 0)or 0)

    _emit(
        backend_url,
        experimentId,
        message="Отримання конвеєрів для оптимізації",
        progress=5,
        token=token,
    )

    parsedPipelines: List[Dict[str, Any]] = []

    # A re-run adds a new pipeline for the same path; only the latest completed run of each
    # path competes, whatever its queue, so an old result cannot win over the re-run.
    latest_runs: Dict[Any, Dict[str, Any]] = {}
    for pipeline in pipelines or []:
        if str(pipeline.get("status") or "").lower() != "completed":
            continue
        key = tuple(pipeline.get("pathNodeIds") or [pipeline.get("_id")])
        current = latest_runs.get(key)
        if current is None or str(pipeline.get("createdAt") or "") >= str(current.get("createdAt") or ""):
            latest_runs[key] = pipeline

    for pipeline in latest_runs.values():
        computingResult = pipeline.get("computingResult") or {}
        accuracy_values = _flatten_numeric(computingResult.get("accuracyScores"))
        f1_values = _flatten_numeric(computingResult.get("f1Scores"))
        roc_auc_values = _flatten_numeric(computingResult.get("rocAucScores"))
        ntps = _compute_ntps(computingResult)

        if (
            not accuracy_values
            or not f1_values
            or not roc_auc_values
            or ntps is None
        ):
            continue

        metrics = {
          "accuracy":  vector_length(accuracy_values),
          "f1": vector_length(f1_values),
          "rocAuc": vector_length(roc_auc_values),
          "ntps": ntps
        }
        parsedPipelines.append({
            "pipelineId": pipeline["_id"],
            "metrics": metrics,
        })

    if not parsedPipelines:
        raise ValueError("Немає завершених конвеєрів з валідними результатами для оптимізації.")

    weights_by_metric = {
        "accuracy": accuracy_weight,
        "f1": f1_weight,
        "rocAuc": roc_weight,
        "ntps": ntps_weight,
    }
    scores = compute_integral_scores(parsedPipelines, weights_by_metric)

    total_pipelines = len(parsedPipelines)
    progress_base = 10.0
    progress_span = 70.0 if total_pipelines > 0 else 0.0
    progress_step = progress_span / total_pipelines if total_pipelines > 0 else 0.0

    _emit(
        backend_url,
        experimentId,
        message="Обчислення інтегральних оцінок конвеєрів розпочато",
        progress=progress_base,
        token=token,
    )
    for idx, parsedPipeline in enumerate(parsedPipelines):
        start_progress = progress_base + (progress_step * idx)
        end_progress = progress_base + (progress_step * (idx + 1))
        _emit(
            backend_url,
            experimentId,
            message=f"Початок оптимізації конвеєра: {parsedPipeline['pipelineId']}",
            progress=start_progress,
            token=token,
        )
        _update_pipeline_optimization(
            backend_url,
            parsedPipeline["pipelineId"],
            scores[idx],
            token=token,
        )
        _emit(
            backend_url,
            experimentId,
            message=f"Завершення оптимізації конвеєра: {parsedPipeline['pipelineId']}",
            progress=end_progress,
            token=token,
        )

    _emit(
        backend_url,
        experimentId,
        message=(
            "Розв'язання задачі бінарного лінійного програмування "
            f"({total_pipelines} змінних, {SOLVER_NAME})"
        ),
        progress=85,
        token=token,
    )
    # Raises SelectionSolverError when no confirmed optimum is found; main() reports it.
    selection = select_configuration(scores)
    best = {
        "pipelineId": parsedPipelines[selection.selected_index]["pipelineId"],
        "score": selection.objective_value,
    }

    _emit(
        backend_url,
        experimentId,
        message=(
            "Задачу бінарного лінійного програмування розв'язано: "
            f"ΣF_i·x_i = {selection.objective_value:.6g}"
        ),
        progress=90,
        token=token,
    )
    _emit(
        backend_url,
        experimentId,
        message=f"Обрано найкращий конвеєр: {best['pipelineId']}",
        progress=95,
        token=token,
    )
    _update_experiment_optimization(
        backend_url,
        experimentId,
        best["pipelineId"],
        best["score"],
        token=token,
    )
    _emit(
        backend_url,
        experimentId,
        message="Оптимізацію завершено",
        progress=100,
        status="completed",
        token=token,
    )


def main() -> None:
    payload: Dict[str, Any] = {}
    try:
        payload = _load_payload()
        optimize(payload)
    except Exception as exc:  # noqa: BLE001
        backend_url = str(
            payload.get("backend_url")
            if isinstance(payload, dict)
            else ""
        )
        experimentId = str(
            payload.get("experimentId")
            if isinstance(payload, dict)
            else ""
        )
        token = (
            payload.get("backend_token")
            if isinstance(payload, dict)
            else None
        ) or ""
        _emit(
            backend_url,
            experimentId,
            message=f"Оптимізація завершилася з помилкою: {exc}",
            status="failed",
            token=token,
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
