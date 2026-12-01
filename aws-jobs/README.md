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
2. Install the dependencies: `pip install -e .[dev]`.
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
even when workers finish out of order. Report fields, metric formulas and optimization
handoff remain unchanged. `cvDuration` remains the **sum of completed fold durations**;
with parallel execution it can exceed elapsed `duration`, which also includes cluster
startup. A failed split fails the run. The handler closes its client and any local
cluster on success or failure; a remote cluster stays running.

## Deploy to AWS

For the ECR upload steps and the AWS Batch job definitions for the compute and optimization
handlers, see [AWS Jobs (AWS Batch)](../docs/operations/aws-batch.md).
