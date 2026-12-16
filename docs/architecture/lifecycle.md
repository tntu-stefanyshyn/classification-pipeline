# Experiment and pipeline lifecycle

Every experiment and every pipeline (run) has exactly one `workflows` document, and it is the only store of the current status, the current progress and the status history; the experiment and the pipeline keep none of them (see [Data model](data-model.md) and [ADR 0002](decisions/0002-mongo-backed-workflows.md)). A status can change only along the transitions listed below; any other change is rejected with `TRANSITION_NOT_FOUND`.

## Workflow

- **Creation.** The workflow is created with its experiment (`ExperimentManager.create`) or pipeline (`PipelineManager.generatePipelinesFromGraphStructure`, a re-run in `ComputationManager.prepareRerun`) by `WorkflowManager.ensureWorkflow`, an atomic get-or-create: an experiment starts in `creating`, a pipeline in `idle`, both with `progress` 0 and an empty `history`. MongoDB has no transaction across the two inserts here, so a reader that finds an existing experiment or pipeline without its workflow creates the same one (`WorkflowManager.getWorkflow`). The unique `{ instanceId, type }` index makes repeated and simultaneous creations share one document. Running a pipeline or an experiment again moves the same workflow; nothing creates a second one.
- **Status change.** `WorkflowManager.changeStatus` writes the new status and appends one history entry (`previousStatus`, `nextStatus`, `message`, `createdAt`) in one conditional update on the previous status: after a failure both are written or neither, and of simultaneous changes only one wins. Setting the status the workflow is already in writes nothing, adds no entry and runs no side effect (it returns `false`; the mutations still answer `true`). With execution conditions that no longer match, it is a lost race (`TRANSITION_CONFLICT`).
- **Progress.** `WorkflowManager.updateProgress` replaces the value (0 to 100) and adds no history entry. A pipeline's progress is taken only from its current running execution; a status change sets it in the same update (`queued`, `running` and `idle` to 0, `completed` to 100). An experiment's progress is the optimization progress (`updateExperimentProgress`); the API still returns it as `optimization.progress`.

The terms are defined in [Experiments and computations](../domain/experiments.md#terms).

## Experiment

```mermaid
stateDiagram-v2
    [*] --> creating
    creating --> configuring
    configuring --> computing
    computing --> optimization
    optimization --> completed
    completed --> optimization
    completed --> computing
    completed --> [*]
```

Source of truth: `ExperimentManager.transitions` in `backend/src/modules/experiments/services/ExperimentManager.ts`.

| Transition                 | Triggered by                                                                                                                                                 | Side effect                                                                                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `creating → configuring`   | The first change of the name, description, attached file, graph nodes, graph settings or computation mode (`updateExperiment`), or `generateExperimentGraph` | None.                                                                                                                                                                                                                                                                             |
| `configuring → computing`  | The desktop app calls `changeExperimentStatus` when the user starts computations                                                                             | Checks that the experiment has an available CSV file (otherwise the status is put back to `configuring` and the error is returned), then generates the pipelines (see below).                                                                                                     |
| `computing → optimization` | `optimizeExperimentRuns` (`ComputationManager.optimize`)                                                                                                     | None. Allowed only when every pipeline is `completed`.                                                                                                                                                                                                                            |
| `optimization → completed` | The optimization job finished                                                                                                                                | None.                                                                                                                                                                                                                                                                             |
| `completed → optimization` | `optimizeExperimentRuns` on a completed experiment                                                                                                           | None. Optimization can be run again.                                                                                                                                                                                                                                              |
| `completed → computing`    | A re-run of a completed pipeline (`enqueueExperimentRuns` with `rerun`)                                                                                      | The CSV file is checked again after the status write (back to `completed` if it is gone or being deleted). Rejected while the status is `optimization`. When the last re-run completes, the optimization starts again automatically, only if the experiment was optimized before. |

Notes:

- Graph and experiment changes are rejected in `computing`, `optimization` and `completed`. The one exception is an `updateExperiment` request that sets only `fileId` on an experiment that has no file yet (`ExperimentManager.update`), so a missing file can still be attached. Changes in `creating` or `configuring` set the status to `configuring`.
- Generating the pipelines creates one pipeline per combination of path and selected queue (`PipelineManager.generatePipelinesFromGraphStructure`), each with a workflow in `idle`. Pipelines are queued automatically when `shouldAutoQueueGeneratedPipeline` allows it: a `cloud` pipeline when the backend runs any worker, and a `local` pipeline only when `cloud` is not selected as well.
- Optimization has its own status in `experiment.optimization.status`: `optimizing`, `failed` or `completed`. It is stored on the experiment and is separate from the workflow status above. A second optimization is refused while this status is `optimizing`. Once it is no longer `optimizing` (for example `failed`), `optimizeExperimentRuns` is accepted again on an experiment in `optimization`: it runs the container again without a status transition, and the experiment moves to `completed` when the run succeeds.

## Pipeline

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> queued
    queued --> running
    queued --> idle
    running --> completed
    running --> idle
    completed --> [*]
```

Source of truth: `PipelineManager.transitions` in `backend/src/core/pipeline/services/PipelineManager.ts`. The enum `PipelineStatus` has exactly four values: `idle`, `queued`, `running` and `completed`. There is no `failed` or `stopped` status (see [Known limitations](known-limitations.md)).

| Transition            | Triggered by                                                                                    | Side effect on the pipeline                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `idle → queued`       | `enqueueExperimentRuns`, `resumeExperimentRuns`, or automatic queueing after generation         | Workflow `progress` 0 and a new `admissionId`. Sets the message to "В черзі" and `priority` to 0; removes `machineInfo` and `cloudJobId`.        |
| `queued → idle`       | `pauseExperimentRuns`                                                                           | Workflow `progress` 0. Removes `machineInfo`, `cloudJobId` and the status message.                                                               |
| `queued → running`    | A worker claims the run (`claimExperimentRun`)                                                  | Workflow `progress` 0, with the new `executionId` (and `machineHostname` for `local` runs) in the same update. Sets the message to "Обчислення". |
| `running → completed` | The worker reports the result (`completePipeline`), or the cloud worker reads it from S3        | The result is saved first; then the workflow moves with `progress` 100, and the message is set to "Завершено".                                   |
| `running → idle`      | `stopExperimentRun`, `pauseExperimentRuns`, or a worker reports a failure (`failExperimentRun`) | Workflow `progress` 0. Removes `machineInfo` and the status message. `cloudJobId` is kept so that Stop or Pause can still cancel the job.        |

Rules that apply to every transition:

- The status update is a conditional write: it matches the status that was read, so two callers cannot both win the same transition. The loser gets `TRANSITION_CONFLICT`.
- Each transition adds one entry to the workflow history (previous status, next status, message, time), in the same update as the status. The pipeline has no history of its own: the API's `Pipeline.history` is read from the workflow.
- Each side effect is scoped to the `executionId` that the transition belongs to. A report from an earlier execution of the same pipeline matches nothing and cannot change a newer execution.
- `changePipelineStatus` (the API mutation) can use only the transitions that do not start from `running`. A running execution is ended by the user (`stopExperimentRun`) or by the worker (`failExperimentRun`, `completePipeline`).
