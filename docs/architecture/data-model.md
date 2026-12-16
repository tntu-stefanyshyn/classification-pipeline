# Data model

The backend stores its data in MongoDB (database from `MONGODB_URI`) through Typegoose models. Identifiers are `_id` everywhere; they are ObjectIds, except `sessions._id`, which is a UUID string (the `familyId` of the session's refresh tokens). The diagram shows the eleven collections of the models and how they refer to each other (a twelfth, `migration_lock`, is described under [Indexes and migrations](#indexes-and-migrations)); fields are the key ones, not a complete list.

```mermaid
erDiagram
    users ||--o{ experiments : "createdById"
    users ||--o{ uploaded_files : "uploadedById"
    users ||--o{ sessions : "userId"
    sessions ||--o{ refresh_tokens : "familyId = sessions._id"
    uploaded_files |o--o{ experiments : "fileId"
    experiments ||--|| graph_structures : "experimentId"
    experiments ||--o{ pipelines : "experimentId"
    graph_structures ||--o{ pipelines : "graphStructureId"
    experiments ||--o{ workflows : "instanceId (type EXPERIMENT)"
    pipelines ||--o{ workflows : "instanceId (type PIPELINE)"
    pipelines ||--o{ computation_results : "pipelineId (not used)"
    technologies }o..o{ graph_structures : "node.technology (by name)"

    users {
        ObjectId _id
        string email
        string passwordHash
        string name
    }
    sessions {
        string _id "familyId"
        ObjectId userId
        date expiresAt
        date revokedAt
    }
    refresh_tokens {
        ObjectId _id
        ObjectId userId
        string tokenHash
        string familyId
        date expiresAt
        date usedAt
        string attemptHash
        date revokedAt
    }
    applied_migrations {
        ObjectId _id
        string name
        date appliedAt
    }
    experiments {
        ObjectId _id
        ObjectId createdById
        string name
        string description
        ObjectId fileId
        array computationHosts
        object optimization
        object operationLock
    }
    graph_structures {
        ObjectId _id
        ObjectId experimentId
        array nodes
        object settings
        string computationMode
    }
    pipelines {
        ObjectId _id
        ObjectId experimentId
        ObjectId graphStructureId
        string queue
        array pathNodeIds
        number progress
        string statusMessage
        array history
        object machineInfo
        object computingResult
        array optimizationScores
        number priority
        number executionId
        number stoppedExecutionId
        string cloudJobId
        ObjectId rerunOf
    }
    workflows {
        ObjectId _id
        string type
        ObjectId instanceId
        string status
        array history
        string machineHostname
        string admissionId
        boolean rerun
        number executionId
    }
    uploaded_files {
        ObjectId _id
        string filename
        number sizeMb
        string status
        string storageKey
        ObjectId uploadedById
        date deletingAt
        date deleteCommittedAt
    }
    technologies {
        ObjectId _id
        string name
        string displayName
        string stage
        array settings
    }
    computation_results {
        ObjectId _id
        ObjectId pipelineId
        object payload
    }
```

## Collections

| Collection            | Model               | Purpose                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`               | `User`              | Accounts: unique lower-case `email`, `passwordHash`, optional `name`.                                                                                                                                                                                                                     |
| `sessions`            | `Session`           | One document per login (its `_id` is the `familyId` of the session's refresh tokens): `userId`, `expiresAt` and `revokedAt`. A revoked session stops all its refresh tokens. See [Authentication](../api/authentication.md#user-sessions).                                                |
| `refresh_tokens`      | `RefreshToken`      | The refresh tokens rotated from one login, stored only as SHA-256 hashes (`tokenHash`) with `familyId`, `expiresAt`, `usedAt`, `attemptHash` and `revokedAt`.                                                                                                                             |
| `experiments`         | `Experiment`        | One experiment of a user: name, description, the attached file, the machines that computed it (`computationHosts`) and the optimization state (`optimization`: `status`, `bestPipelineId`, `bestScore`, `history`; its progress is on the workflow).                                      |
| `graph_structures`    | `GraphStructure`    | The graph of an experiment: the embedded `nodes` (each with `label`, `stage`, `technology`, `settings`, `type`, `parentId`), the `settings` (metric weights, `queues`, `folds`, `hyperOptimizationMinutesPerPipeline`, `predictDataPercent`) and the `computationMode`.                   |
| `pipelines`           | `Pipeline`          | One run: the path as `pathNodeIds`, the `queue`, the last message (`statusMessage`), `machineInfo`, the result (`computingResult`), `optimizationScores`, and the execution fields (`executionId`, `stoppedExecutionId`, `cloudJobId`). Status, progress and history are on its workflow. |
| `workflows`           | `Workflow`          | Exactly one per experiment or pipeline (`type`, `instanceId`): the only store of its `status`, `progress` and status `history`, with the current `executionId`, `admissionId` and, for running `local` pipelines, `machineHostname`. See [Lifecycle](lifecycle.md#workflow).              |
| `uploaded_files`      | `UploadedFile`      | Metadata of a CSV file stored in S3 (`storageKey`); deletion uses a lease (`deletingAt`) and a point of no return (`deleteCommittedAt`).                                                                                                                                                  |
| `technologies`        | `Technology`        | The catalog of technologies per stage with their configurable `settings`. Filled by the seeder `technologiesSeeder` on startup.                                                                                                                                                           |
| `computation_results` | `ComputationResult` | Defined (`pipelineId`, `payload`) but not used by the current code: results are stored in `pipelines.computingResult`.                                                                                                                                                                    |
| `applied_migrations`  | `AppliedMigration`  | The names of the migrations that have run (`name`, unique; `appliedAt`), so each runs once. See [Indexes and migrations](#indexes-and-migrations).                                                                                                                                        |

## Relations

- `experiments.createdById` is the owner. A pipeline belongs to the owner of its experiment (see [Authentication](../api/authentication.md)).
- A graph is created together with its experiment (`GraphManager.createDefaultGraph`); there is one graph per experiment.
- Graph nodes are embedded in `graph_structures.nodes`, not a collection of their own. A pipeline stores the ids of the nodes on its path in `pathNodeIds`; a node refers to its parent through `parentId`. A technology is referenced from a node by its name (`node.technology`), not by id.
- `workflows` points to an experiment or a pipeline through `instanceId` and `type` (`EXPERIMENT` or `PIPELINE`). The reference is not enforced by the database, and a pipeline's status is read from its workflow.
- `uploaded_files` is referenced from `experiments.fileId` (optional). A file that experiments use can be deleted, which detaches it from them (`FileStore.remove`):
  - deletion is refused while any experiment that uses the file is `computing` or `optimization`;
  - otherwise the owner of the file must confirm the detachment: `deleteUploadedFile` takes `detachExperimentIds`, and every experiment of the owner that still uses the file has to be listed, so an experiment that started using it after the user reviewed the list is not detached. `uploadedFileUsage` returns the list;
  - after the confirmation the deletion is committed (`deleteCommittedAt`), `experiments.fileId` is cleared on every experiment that used the file (experiments of other users are only counted in the messages, never named, and are detached too), and the S3 object and the record are deleted. A failed step can be retried;
  - an exclusive lease (`deletingAt`, 15 minutes) allows one deletion of a file at a time and stops an experiment from attaching the file or starting to compute on it meanwhile.

## Indexes and migrations

- Unique: `users.email`, `technologies.name`, `graph_structures.experimentId`, `refresh_tokens.tokenHash` and `applied_migrations.name`.
- TTL indexes remove `sessions` and `refresh_tokens` documents once their `expiresAt` has passed; `refresh_tokens.familyId` is indexed.
- Plain indexes: `experiments.createdById`, `experiments.fileId` (the experiments that use a file, checked before it is deleted), `pipelines.experimentId`, `pipelines.graphStructureId` and `uploaded_files` (`uploadedById`, `uploadedAt`, for the newest-first list of a user's files).
- `workflows` has a unique partial index on `machineHostname` for `PIPELINE` workflows in `running`: at most one running `local` run per machine. The backend awaits `WorkflowModel.init()` on startup and fails if the index cannot be built.
- `workflows` has a unique index on (`instanceId`, `type`): one workflow per experiment or pipeline, whoever creates it. It is not declared on the class, because `WorkflowModel.init()` runs before the migrations and the build would fail on a database that still holds duplicates; `ensureWorkflowUniqueIndex` builds it after them on every start (and the migration that merges the duplicates builds it too). It also serves the status reads by instance. `pipelines` has a unique partial index on `rerunOf`: each run can be re-run once. The backend awaits both models' `init()` on startup.
- `experiments.operationLock` is the experiment lock (`token`, `operation`, `expiresAt`) that serializes optimization attempts and re-run admissions; see [Experiment lock](../domain/experiments.md#experiment-lock).
- The read index on `workflows` (`type`, `status`) for the claim aggregation is built in the background by `createWorkflowReadIndexes` after startup, so it never delays it; until it exists the query scans the collection.
- Migrations (`backend/src/migrations`) run once each: `runMigrations()` records the name of a finished migration in `applied_migrations` and skips recorded names on the next start. One backend at a time runs them: it holds a lease in the single-document `migration_lock` collection (5 minutes, renewed by its owner), and the others wait. A migration that crashed halfway is not recorded and runs again, so every migration must still change nothing on a second run. Current migrations: `pipeline-legacy-statuses-to-idle` (old statuses become `idle`), `pipeline-history-missing-status-to-running` (fills in the missing `status` of pipeline history entries) and `workflow-single-source-of-status-progress-history` (merges duplicate workflows of one instance, keeping the newest with the transitions of all; creates the missing workflows from the status, progress and status changes stored on old experiments and pipelines; moves `pipeline.progress` and `experiment.optimization.progress` to the workflows; drops the initial history entry that is not a transition; removes those fields from experiments and pipelines; and builds the unique (`instanceId`, `type`) index). See [Database conventions](database-conventions.md#migrations).
