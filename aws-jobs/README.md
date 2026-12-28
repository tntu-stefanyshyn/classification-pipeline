# aws-jobs

Python workspace with the machine-learning jobs for classification experiments. It contains the
compute handler (one pipeline run) and the optimization handler (one experiment), and runs inside the
Docker images that the backend and the desktop app start.

## Docker images

`aws-jobs/Dockerfile` builds one image (Python 3.11) that serves both handlers. The root
`docker-compose.yml` builds it twice under two names and exits immediately (`entrypoint: ["true"]`),
because the backend starts the containers itself through the Docker socket:

| Image                   | Used for                                              |
| ----------------------- | ----------------------------------------------------- |
| `aws-jobs`              | Compute runs (the desktop and backend Docker workers) |
| `aws-jobs-optimization` | Experiment optimization (`OptimizationRunner`)        |

Build both images from the repository root (and again after changing `aws-jobs/`):

```bash
docker compose build aws-jobs aws-jobs-optimization
```

`docker compose up -d` builds them as a part of the full stack (MongoDB, backend and the images).
Compose does not run a long-lived `aws-jobs` service and does not mount `aws-jobs/` into a container,
so code changes require rebuilding the images.

## Local development

1. Create a virtual environment in the `aws-jobs` directory, for example `python -m venv .venv && source .venv/bin/activate`.
2. Install the dependencies: `pip install torch --index-url https://download.pytorch.org/whl/cpu`
   (the CPU build), then `pip install -e .[dev]`.
3. Run the tests from the repository root: `npm run test:aws-jobs`.
4. Use `aws_jobs.classification_job.TabularClassifier` to train a model.

### Example

```python
import pandas as pd
from pathlib import Path
from aws_jobs.classification_job import ClassificationJobConfig, TabularClassifier

df = pd.read_csv("data.csv")
cfg = ClassificationJobConfig(target_column="label", output_dir=Path("artifacts"))
report = TabularClassifier(cfg).train(df)
print(report)
```

## Pipeline cross-validation with Dask

The compute handler submits independent CV splits through Joblib's `dask` backend.
Every split creates a new sklearn pipeline. Scaling, ICA, PCA, EEG calibration/CSP and
classification fit on that split's training data; validation data only passes through
the fitted transforms and classifier. The driver downloads the dataset once and sends
the data to workers, so workers do not need access to the CSV or backend credentials.

| Variable                 | Default                                 | Meaning                                                                                                                                 |
| ------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `DASK_SCHEDULER_ADDRESS` | empty                                   | Connect to this scheduler, for example `tcp://scheduler:8786`. Empty starts a local process cluster for the compute run.                |
| `DASK_NUM_WORKERS`       | minimum of CPU quota, split count and 4 | Positive local worker count, capped at the split count. Each worker has one Dask thread. Ignored when connecting to a remote scheduler. |

The backend Docker worker and desktop worker forward these variables from their
environment to compute containers. For development they can be set in `backend/.env`
or `desktop/.env`. For AWS Batch, set them in the compute job definition's environment.

For a local cluster, install `pip install -e '.[dev]'` in this directory and run
from the repository root with the usual backend credentials and a claimed execution:

```bash
export COMPUTE_BACKEND_URL=http://localhost:4000/graphql
export COMPUTE_BACKEND_TOKEN=your-service-token
export COMPUTE_PAYLOAD_JSON='{"pipelineId":"YOUR_PIPELINE_ID","executionId":"YOUR_EXECUTION_ID"}'
DASK_NUM_WORKERS=2 python -m aws_jobs.compute_handler </dev/null
```

For a remote cluster, install this same `aws-jobs` source version and matching Python
and dependency versions on the driver, scheduler and workers. Start the scheduler
and workers in separate terminals or hosts (replace the example hostname):

```bash
dask scheduler --host 0.0.0.0 --port 8786
dask worker tcp://scheduler:8786 --nworkers 2 --nthreads 1
```

Then run the handler with the same payload and backend variables:

```bash
DASK_SCHEDULER_ADDRESS=tcp://scheduler:8786 python -m aws_jobs.compute_handler </dev/null
```

The driver must be able to reach the scheduler and workers at their advertised
addresses. For compute containers, use addresses reachable from inside Docker.
The existing `aws-jobs` image can also run a scheduler or worker by overriding its
command; set `PYTHONPATH=/app/src` so the copied source is importable as `aws_jobs`.
Rebuild both job images after installing the new dependencies.

The driver emits the existing Ukrainian CV start/completion messages and updates
progress as splits finish. Report arrays and EEG fold metadata keep split order,
even when workers finish out of order. Metric formulas and the ranking handoff
remain unchanged. `cvDuration` is the **sum of final fold training/prediction durations**;
with parallel execution it can exceed elapsed `duration`, which also includes cluster
startup. A failed split fails the run. The handler closes its client and any local
cluster on success or failure; a remote cluster stays running.

## Automatic parameter selection

When graph settings include `hyperOptimizationMinutesPerPipeline`, each outer
split runs an independent [Optuna TPE search](https://optuna.readthedocs.io/en/stable/reference/samplers/generated/optuna.samplers.TPESampler.html)
over the complete path. `parameter_space.py` defines continuous, integer and
categorical distributions for normalization, CSP, ASR, ICA, PCA and classification.
Parameter dependencies and component limits follow the preceding sampled stages
and training dimensions. Seeds stay fixed. The configured path is tried first;
subsequent trials are suggested automatically by Optuna.

Each trial uses up to three stratified inner folds of the **outer training part**.
Every inner fit creates fresh transformations and a classifier. EEG trials fit
ASR calibration, CSP, ICA and PCA on their inner training epochs, in the same
graph order as the final evaluation. The winning path
is refitted on the outer training part and evaluated on its untouched prediction
part. Each outer training part must therefore contain at least two examples of
every class. The inner objective is the weighted mean of accuracy, weighted F1
and ROC AUC, renormalizing their graph weights; when all three weights are zero,
they receive equal weights. NTPS remains part of experiment-level ranking.

For ASR, one marked reference chosen from the outer training part stays in every
inner training split and is excluded from inner validation. The remaining epochs
must contain at least two examples of each class. This supports a single marked
reference without ever calibrating on outer prediction epochs.
When CSP precedes ASR, the reference is transformed by the CSP filters of the
same inner or outer training part before calibration. The sampled CSP `log` option
applies to the component power computed after ASR.

The minutes setting is a total search budget per pipeline, divided equally among
outer splits. Each search uses a disposable subprocess, including interpreter
startup in its budget, and atomically checkpoints the best completed trial. At
the deadline the parent kills a slow trial and uses the checkpoint. If no trial
has completed successfully, it continues with the configured path's original
settings. The result records `terminationReason: "timeout"` and
`fallbackReason: "no_completed_trial"`, with no best score or sampled parameters;
the final model is still trained and evaluated normally. Final
refitting, prediction, Dask startup, loading and input serialization are outside
the search budget.
Calls without a budget retain the previous evaluation-only behavior.

`computingResult.hyperparameterSearch` stores JSON containing the method, total
budget and a `folds` array in the same order as the metrics. Each fold records
the seed, suggested parameters, complete selected path under
`configuration.path`, inner score/weights, trial counts, elapsed search time,
termination reason and the actual classifier parameters used for refitting.
`cvDuration` excludes search time, while `duration` includes it.

For windowed runs (see below) the inner folds are contiguous blocks of every recording, and
training windows closer than the gap to a validation window are left out of that inner fold.

For `CNN`, the search covers `filters`, `kernel_size` (never longer than the window, at most
125), `dropout`, `epochs`, `batch_size`, `learning_rate` and `optimizer` (`adam`, `sgd`,
`rmsprop`). For `MLP`, it covers `epochs`, `batch_size`, `learning_rate` and `optimizer`
(`adam`, `sgd`).

## CNN and MLP

`CNN` is a one-dimensional convolutional network in PyTorch, trained on the CPU
(`aws_jobs.cnn.TemporalConvClassifier`). It takes windows of shape `(N, C, T)`:

1. standardization of every channel with the training mean and deviation;
2. `Conv1d` along time with `filters` kernels of `C × kernel_size`, stride 1, no padding, then
   ReLU, so every feature map has `T − kernel_size + 1` samples;
3. averages of each map over up to 8 consecutive time segments, then `dropout`;
4. a fully connected layer with softmax, trained with cross-entropy.

It follows the scikit-learn interface, can be pickled for Dask and Optuna, and trains on one
thread, so the same `random_state` gives the same result on the same platform and versions.

`MLP` is scikit-learn's `MLPClassifier(hidden_layer_sizes=(128, 64))`.

Every new result stores `classifierClass`, `classifierLibrary` and `classifierLibraryVersion` of
the trained object; the PDF report shows them. Saved results without these fields are not
recomputed.

### Steps before a CNN keep the time axis

| Step     | Before SVM and MLP                                 | Before CNN                                |
| -------- | -------------------------------------------------- | ----------------------------------------- |
| CSP      | Average power (`csp_space` only when ASR follows)  | Component time series (`csp_space`)       |
| ASR      | Reconstructed signal, or component power after CSP | Reconstructed signal or component series  |
| ICA, PCA | Fitted on one flattened row per epoch              | Fitted on channels; every sample is a row |

The CSP `log` setting has no effect before a CNN.

### CSV files without epochs

`windows.py` treats each run of consecutive rows with one class label as a recording. For every
fold it first cuts the recording into a test block (**Prediction data percentage**) and training
blocks with a gap between them, and only then cuts non-overlapping windows inside the blocks.
The test block moves from the start to the end of the recordings over the folds. All
transformations are fitted on training windows only.

| Graph setting      | Default                    | Meaning                                            |
| ------------------ | -------------------------- | -------------------------------------------------- |
| `windowSamples`    | empty; 500 for `CNN` paths | Window length. When set, **all** paths use windows |
| `windowGapSamples` | the window length          | Samples left out between training and test blocks  |
| `samplingRateHz`   | empty                      | Required for ASR on windows                        |

Without `windowSamples`, SVM and MLP paths keep classifying random rows, while CNN paths
classify windows. Such results are **not comparable**; set `windowSamples` to rank them together.
In windowed runs `sampleCount` is the number of windows in one fold (the mean over the folds), so
NTPS is the time per window.

ASR is calibrated without marked epochs: ASRpy selects the clean samples of the training windows in
the recorded channels, and the same samples (after CSP, if it precedes ASR) calibrate ASR. The
execution record stores their share as `clean_fraction`.

Limits: rows must be in time order, which the file itself cannot prove; two neighbouring
recordings of one class are read as one. If a class has only one recording, its test block still
comes from that recording, so the metrics do not show how the model works on a new recording or
person.

## Optimization: selecting the best pipeline configuration

`optimization_handler.py` ranks the latest completed run of every path of an experiment
in two separate steps.

**1. Evaluation** (`compute_integral_scores` in `optimization_handler.py`). The fold
metrics of each configuration are aggregated (accuracy, F1 and ROC AUC as the Euclidean
norm of the fold values, NTPS as the processing time per sample and fold), every metric
is min-max normalized over the configurations, metrics to maximize enter as `1 - value`,
and the weighted sum with the graph metric weights gives the integral score `F_i`
(lower is better). Each pipeline's `F_i` is reported with `updatePipelineOptimizationResult`.

**2. Selection** (`configuration_selection.py`). The scores form a binary linear program,
formulas (2.42)–(2.43):

```text
minimize    Σ F_i · x_i,   i = 1..m
subject to  Σ x_i = 1,     x_i ∈ {0, 1}
```

`m` is the number of configurations with valid results and `x_i` selects configuration `i`.
In matrix form `c = (F_1..F_m)`, `A_eq = [1..1]`, `b_eq = [1]`, bounds `0 ≤ x_i ≤ 1`,
all variables integer. The problem is solved by
[`scipy.optimize.milp`](https://docs.scipy.org/doc/scipy/reference/generated/scipy.optimize.milp.html)
(HiGHS) with `mip_rel_gap = 0`, so the solver stops only at a proven optimum. The
selected configuration is the one with `x_k = 1`; its `F_k` is reported with
`updateExperimentOptimizationResult`.

The solution is accepted only when the solver reports status `0` (optimal), every `x_i`
is within `1e-6` of 0 or 1, `Σ x_i = 1`, the reported objective equals `Σ F_i · x_i`, and
the objective does not exceed the solver's dual bound by more than `1e-6`. Otherwise
(time or iteration limit, infeasible, solver exception, constraint violation, SciPy not
installed) a `SelectionSolverError` is raised, no best pipeline is reported, and the
experiment progress gets `status: "failed"` with the reason. An empty or non-numeric
set of scores raises `SelectionInputError`.

Equal scores: (2.42)–(2.43) can have several optimal vectors. A second, lexicographic
stage adds the constraint `Σ F_i · x_i ≤ F*` (the stage-1 optimum) and minimizes
`Σ (i − 1) · x_i`, so the configuration listed first among the optimal ones is
selected on every run, which matches the previous behavior. The stage-2 choice is used
only if its score is not greater than `F*`, so the main criterion never changes.

SciPy is a direct dependency (`scipy>=1.11`, already required by scikit-learn) and
needs no extra system packages in the Docker image. The tests that call the solver are
skipped when SciPy is not installed; install `requirements.txt` to run them.

## Deploy to AWS

For the ECR upload steps and the AWS Batch job definitions for the compute and optimization
handlers, see [AWS Jobs (AWS Batch)](../docs/operations/aws-batch.md).
