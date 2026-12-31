# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Documentation is consolidated under `docs/` with an index and a language policy (English only).
- Documentation statements that no longer matched the code were corrected (pipeline statuses, experiment statuses, aws-jobs Docker images).
- The desktop worker for the `local` queue now requires `BACKEND_SERVICE_TOKEN` (`desktop/.env` or the shell).
- AWS Batch job definitions now require `COMPUTE_BACKEND_TOKEN`.
- EEG paths run CSP, ASR, ICA and PCA in graph order instead of moving ASR before CSP. For CSP → ASR, CSP outputs component time series (`csp_space`), ASR is calibrated on the CSP-transformed clean training epoch, and the CSP node's average-power features (with its `log` setting) are computed from the ASR output. Incompatible orders, such as ICA or PCA before ASR, are rejected. The EEG execution record now lists the step order and each step's input and output shape. ASRpy calibration failures are reported as a clear error.
- A graph node can have the same stage as its parent (for example preprocessing → preprocessing → classification); only a stage earlier than the parent's is rejected. When adding or editing a node, the graph constructor offers the stage of the node's direct parent and the later stages (adding a node used to start from the stage after the grandparent's).
- Saving a graph explicitly rejects a node that is its own parent, cycles of parent links, child nodes of a classification node and duplicate node ids.
- Saving a graph also rejects a leaf node that is not a classification node; this check runs before the construction rules. An empty graph is still saved.
- The graph constructor edits a draft: adding, editing and deleting nodes and resetting the graph no longer write the graph at once. Each change is checked and refused with its reason when it is not allowed, and the new **Save graph** button writes the draft after the leaf check and the construction rules pass. **Discard changes** returns to the saved version.
- The graph constructor refuses a node whose technology belongs to another stage than the node's, when adding and when editing it.
- The graph constructor refuses to delete a node when its parent would become a leaf without classification; the reason is shown and the draft is unchanged. Deleting still removes the node's whole branch and keeps the other branches.
- **The `CNN` technology is a one-dimensional convolutional network** (PyTorch, CPU) over windows of channels × time. All its settings, including `filters`, `kernel_size`, `dropout` and the `rmsprop` optimizer, take effect and are searched by Optuna. Saved results are not recomputed; running a saved graph with `CNN` again trains this network.
- Before a CNN, CSP returns component time series, and ICA and PCA are fitted on channels, so the time axis is kept. Paths that end with SVM or MLP work as before.
- The aws-jobs image includes the CPU build of PyTorch. Deploy the backend before the new image: the worker requests the new graph settings.
- Every experiment and every pipeline has exactly one workflow (unique `instanceId` + `type` index), created with it and reused when it runs again. The workflow is the only store of the status, the progress and the status history: `Pipeline.progress`, `Pipeline.history` and `Experiment.optimization.progress` are read from it, and the GraphQL fields are unchanged. A new workflow starts with progress 0 and an empty history (the initial entry without a next status is gone). Setting the current status again adds no history entry, and progress reports replace the progress without adding one; a worker's message becomes the pipeline's `statusMessage`, which the run list now shows as the latest activity. The migration `workflow-single-source-of-status-progress-history` moves stored data.

### Added

- CI builds a macOS arm64 DMG and a Linux x64 Debian package, installs each one, checks that the application opens its window, and collects the packages, logs and a report in one artifact.
- The `MLP` classification technology with the settings `epochs`, `batch_size`, `learning_rate` and `optimizer`.
- Graph settings `windowSamples`, `windowGapSamples` and `samplingRateHz` for CSV files without epochs. Recordings are split into training and test blocks with a gap before windows are cut, so neighbouring samples never fall into both. When `windowSamples` is set, all paths use the same windows; when it is empty, only CNN paths use windows (500 samples).
- Results store the trained classifier's class, library and library version (`classifierClass`, `classifierLibrary`, `classifierLibraryVersion`); the PDF report shows them.
- `docs/index.md`, `docs/getting-started`, `docs/architecture`, `docs/domain`, `docs/api` and `docs/operations` sections.
- `docs/api/authentication.md` describes the user JWT and service token rules.
- MongoDB indexes for workflows (`instanceId` + `type`, `type` + `status`), uploaded files (`uploadedById` + `uploadedAt`) and experiments (`fileId`), so status reads, run claiming and file lists no longer scan whole collections. Existing databases get them on the next backend start; the workflow indexes build in the background and do not delay startup.
- Applied migrations are recorded in the `applied_migrations` collection, so each migration runs once.
- Session refresh: `login` and `register` also return a `refreshToken`, and the new `refreshSession` and `logout` mutations rotate and revoke it. A reused refresh token ends the whole session, also after it expired; a refresh repeated with the same `attemptId` after a lost answer gets the same tokens instead. A failed `login` has the `INVALID_CREDENTIALS` code. The access token now lives `ACCESS_TOKEN_TTL` (15 minutes by default), the refresh token `REFRESH_TOKEN_TTL` (30 days).
- The desktop refreshes an expired session and repeats the request, and opens the login page with a notice only when the session cannot be refreshed. Signing out revokes the session on the server, and a sign-out the server did not confirm is sent again later.
- Authentication errors carry `extensions.code: "UNAUTHENTICATED"`.

### Security

- Run operations and the `pipeline` and `pipelines` queries are limited to the owner of the experiment.
- Worker operations require the service token.
- `completePipeline` in aws-jobs no longer prints the token to the logs.
- `signedUploadUrl` and `createUploadedFile` require a signed-in user. Upload keys are issued under the user (`uploads/<user id>/...`), and a file can be registered only on a key issued to the caller, once, so no record points at another user's dataset or has no owner.
- The PDF report (`GET /experiments/:experimentId/report`) requires the user JWT and is limited to the owner of the experiment; the desktop app downloads it with the token and refreshes an expired session first.
- CORS allows only the origins in `CORS_ORIGINS` (by default the desktop app), on GraphQL as well. The desktop dev server stays on port 5173, the allowed origin, and does not start when the port is busy.

### Fixed

- Runs on the `local` queue no longer fail with `Not authenticated`.
- Compute containers now send the token with every progress update and with the final result.
- Pipeline history entries written from worker progress updates now store the run status, so a query that selects `history { status }` no longer fails. The `pipeline-history-missing-status-to-running` migration fills in the status of existing entries at startup.
