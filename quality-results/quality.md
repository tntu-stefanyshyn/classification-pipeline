# Результати тестів якості

Рядків у results.csv: pass 43, fail 0, measured 263, not_run 8.

## Застереження

- Записи зроблено на різних комітах: ab961e48ef4b25d4b84ce36d6d8dcf7d60ad4a23, 31b37de5a8f23d606de246ee641794b925429c78.
- Частину перевірок запущено з незакоміченими змінами, тому коміт описує код не повністю.
- Виміряний код програми збережено в комітах 7d15d1c і ab961e4.

## Час відповіді API

Значення повторів розділено скіскою. Перцентилі пораховано лише за успішними відповідями стабільної фази. Порогів не задано, тому висновку pass/fail немає.

| Сеансів | Операція | Запитів | p50, мс | p95, мс | Помилок, % | Запитів/с |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | open_experiment | 97 / 97 / 97 | 8.13 / 8.19 / 7.2 | 13.35 / 13.13 / 13.08 | 0 / 0 / 0 | 0.323 / 0.323 / 0.323 |
| 1 | computation_status | 97 / 97 / 97 | 41.56 / 41.58 / 40.18 | 60.71 / 60.62 / 58.9 | 0 / 0 / 0 | 0.323 / 0.323 / 0.323 |
| 1 | view_ranking | 97 / 97 / 97 | 32.79 / 32.28 / 32.49 | 47.51 / 47.25 / 46.5 | 0 / 0 / 0 | 0.323 / 0.323 / 0.323 |
| 1 | all | 291 / 291 / 291 | 32.51 / 32.28 / 32.19 | 57.79 / 56.83 / 56.6 | 0 / 0 / 0 | 0.97 / 0.97 / 0.97 |
| 50 | open_experiment | 4914 / 4915 / 4914 | 3.82 / 3.75 / 3.77 | 12.17 / 13.28 / 12.64 | 0 / 0 / 0 | 16.38 / 16.383 / 16.38 |
| 50 | computation_status | 4914 / 4915 / 4914 | 22.98 / 22.99 / 23.46 | 25.61 / 25.72 / 26.41 | 0 / 0 / 0 | 16.38 / 16.383 / 16.38 |
| 50 | view_ranking | 4914 / 4915 / 4915 | 22.51 / 22.49 / 22.89 | 25.07 / 25.08 / 25.96 | 0 / 0 / 0 | 16.38 / 16.383 / 16.383 |
| 50 | all | 14742 / 14745 / 14743 | 22.03 / 21.97 / 22.36 | 24.88 / 24.93 / 25.68 | 0 / 0 / 0 | 49.14 / 49.15 / 49.143 |
| 100 | open_experiment | 4694 / 4444 / 4639 | 597.8 / 816.12 / 646.77 | 914.28 / 1252.29 / 921.33 | 0 / 0 / 0 | 15.647 / 14.813 / 15.463 |
| 100 | computation_status | 4707 / 4450 / 4638 | 1315.69 / 1388.06 / 1329.67 | 1531.35 / 1711.22 / 1528.34 | 0 / 0 / 0 | 15.69 / 14.833 / 15.46 |
| 100 | view_ranking | 4689 / 4447 / 4635 | 1455.39 / 1555.65 / 1480.21 | 1584.74 / 1664.39 / 1574.51 | 0 / 0 / 0 | 15.63 / 14.823 / 15.45 |
| 100 | all | 14090 / 13341 / 13912 | 1309.11 / 1374.11 / 1323.02 | 1549.21 / 1644.53 / 1550.32 | 0 / 0 / 0 | 46.967 / 44.47 / 46.373 |

## Інші перевірки

| Перевірка | Платформа | Операція | Результат | Статус |
| --- | --- | --- | --- | --- |
| client | windows | install | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client | macos | package_build | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client | macos | install | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client | macos | launch | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client | macos | connect_server | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client | macos | open_experiment | підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає | pass |
| client_docker | linux-x64 | launch | клієнт запущено з теки збірки | pass |
| client_docker | linux-x64 | sign_in | вхід на тестовий сервер | pass |
| client_docker | linux-x64 | start | обчислення запущено кнопкою «Перейти до обчислень» | pass |
| client_docker | linux-x64 | complete | час до завершення 40 с | pass |
| client_docker | linux-x64 | show_result | вікно результатів показує метрики, збережені на сервері | pass |
| client | linux-x64 | package_build | тривалість 47.6 с | pass |
| client | linux-x64 | install | тривалість 26.7 с | pass |
| client | linux-x64 | launch | тривалість 0.6 с | pass |
| client | linux-x64 | connect_server | тривалість 0.3 с | pass |
| client | linux-x64 | open_experiment | тривалість 0.5 с | pass |
| client | windows-x64 | package_build | тривалість 58.1 с | pass |
| client | windows-x64 | launch | тривалість 0.6 с | pass |
| client | windows-x64 | connect_server | тривалість 0.3 с | pass |
| client | windows-x64 | open_experiment | тривалість 0.5 с | pass |
| queue | linux-x64 | claim | додано 128, видано один раз 128, дубльовано 0, втрачено 0, виконавців 8 | pass |
| queue | linux-x64 | save_result | завершених завдань зі збереженим результатом: 128 | pass |
| recovery | linux-x64 | kill_interrupted_state | після переривання: idle, причина в історії, без результату | pass |
| recovery | linux-x64 | kill_retry_allowed | сервер прийняв повторний запуск | pass |
| recovery | linux-x64 | kill_retry_completed | повторний запуск завершено | pass |
| recovery | linux-x64 | kill_single_result | один результат; запізнілий звіт перерваного виконання відхилено | pass |
| recovery | linux-x64 | kill_retry | завершено повторів 100 %, час до завершення 36.2 / 36.3 / 36.2 / 36.3 / 36.2 с, медіана часу 36.2 с | measured |
| recovery | linux-x64 | stop_interrupted_state | після переривання: idle, причина в історії, без результату | pass |
| recovery | linux-x64 | stop_retry_allowed | сервер прийняв повторний запуск | pass |
| recovery | linux-x64 | stop_retry_completed | повторний запуск завершено | pass |
| recovery | linux-x64 | stop_single_result | один результат; запізнілий звіт перерваного виконання відхилено | pass |
| recovery | linux-x64 | stop_retry | завершено повторів 100 %, час до завершення 60.4 / 60.4 / 60.4 / 60.4 / 59.4 с, медіана часу 60.4 с | measured |
| regression | linux-x64 | backend_tests | тестів 379, пройдено 379, не пройдено 0, пропущено 0, покриття рядків 92.54 %, покриття завантажених файлів 96.86 % | pass |
| regression | linux-x64 | compute_tests | тестів 92, пройдено 92, не пройдено 0, пропущено 0, покриття рядків 91.41 % | pass |
| regression | linux-x64 | desktop_tests | тестів 181, пройдено 181, не пройдено 0, пропущено 0, покриття рядків 74.78 %, покриття завантажених файлів 89.84 % | pass |
| optimization_enumeration | linux-x64 | full_enumeration | задач 8, збігів 8 | pass |
| optimization_enumeration | linux-x64 | all_configurations | задач 200, збігів 200 | pass |
| test_groups | linux-x64 | functional | тестів 645, пройдено 645, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | access_control | тестів 42, пройдено 42, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | access_control_owner | тестів 25, пройдено 25, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | access_control_denied | тестів 38, пройдено 38, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | queue | тестів 6, пройдено 6, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | rerun | тестів 7, пройдено 7, не пройдено 0, пропущено 0 | pass |
| test_groups | linux-x64 | result_saving | тестів 6, пройдено 6, не пройдено 0, пропущено 0 | pass |
| regression | linux-x64 | optimization_tests | тестів 35, пройдено 35, не пройдено 0, пропущено 0, покриття рядків 92.02 % | pass |

## Зручність: спостереження автора

Джерело: підтверджено автором: заняття зі студентами на профільному предметі; автоматичного запису немає. Частку самостійного виконання й час не вимірювали цими перевірками, тому чисел тут немає.

- Студенти встановлювали програму на Windows і macOS та користувалися нею на занятті з профільного предмета.
- Учасники мали невеликий досвід і не були фахівцями з програмування чи класифікації ЕЕГ-сигналів.
- За спостереженням автора, вони майже одразу зрозуміли, як правильно користуватися програмою.
- Студенти самостійно завантажували різні набори даних, пробували програму й задавали різні вимоги до обчислень.

## Ще потрібно провести

- [ ] **usability** (create_experiment; configure_pipeline; find_best): немає спостережень

## Умови

- Коміт: ab961e48ef4b25d4b84ce36d6d8dcf7d60ad4a23
- Дата (UTC): 2026-12-30T07:13:46.555Z
- Сервер: Ubuntu 24.04.3 LTS; AMD Ryzen 7 7800X3D 8-Core Processor, логічних CPU 16; памʼять 30.9 ГБ; Node.js v26.15.0
- Генератор навантаження: Ubuntu 24.04.3 LTS; AMD Ryzen 7 7800X3D 8-Core Processor, логічних CPU 16; памʼять 30.9 ГБ; Node.js v26.15.0
- Версії: desktop 1.0.0, backend 0.1.0, aws-jobs 0.1.0, electron 45.6.1, apollo-server-express 3.13.0, graphql 16.12.0, mongoose 9.12.3, mongoImage mongo:9.0

## Хто і коли запускав

Запустив: Ivan Stefanyshyn. Час указано в UTC.

| Перевірка | Завершено | Машина | Доказ |
| --- | --- | --- | --- |
| server | 2026-12-30 05:42 | linux-x64, Ubuntu 24.04.3 LTS | raw/server/server.record.json |
| client_docker | 2026-12-30 05:42 | linux-x64, Ubuntu 24.04.3 LTS | raw/client-docker/run.record.json |
| queue | 2026-12-30 05:44 | linux-x64, Ubuntu 24.04.3 LTS | raw/queue/claims.record.json |
| recovery | 2026-12-30 05:50 | linux-x64, Ubuntu 24.04.3 LTS | raw/recovery/stop.record.json |
| recovery | 2026-12-30 05:54 | linux-x64, Ubuntu 24.04.3 LTS | raw/recovery/kill.record.json |
| regression | 2026-12-30 05:54 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/desktop.record.json |
| regression | 2026-12-30 05:55 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/backend.record.json |
| regression | 2026-12-30 05:56 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/compute.record.json |
| regression | 2026-12-30 05:56 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/optimization.record.json |
| regression | 2026-12-30 05:56 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/groups.record.json |
| optimization_enumeration | 2026-12-30 05:56 | linux-x64, Ubuntu 24.04.3 LTS | raw/regression/enumeration.record.json |
| client | 2026-12-30 05:58 | linux-x64, Debian GNU/Linux 12 (bookworm) | raw/client/linux.record.json |
| client | 2026-12-30 06:01 | windows-x64, Windows 11 Pro | raw/client/windows.record.json |
| api_load, 1 сеансів, повтор 1 | 2026-12-30 06:08 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-001-run-1.record.json |
| api_load, 1 сеансів, повтор 2 | 2026-12-30 06:14 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-001-run-2.record.json |
| api_load, 1 сеансів, повтор 3 | 2026-12-30 06:21 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-001-run-3.record.json |
| api_load, 50 сеансів, повтор 1 | 2026-12-30 06:27 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-050-run-1.record.json |
| api_load, 50 сеансів, повтор 2 | 2026-12-30 06:34 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-050-run-2.record.json |
| api_load, 50 сеансів, повтор 3 | 2026-12-30 06:41 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-050-run-3.record.json |
| api_load, 100 сеансів, повтор 1 | 2026-12-30 06:48 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-100-run-1.record.json |
| api_load, 100 сеансів, повтор 2 | 2026-12-30 06:54 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-100-run-2.record.json |
| api_load, 100 сеансів, повтор 3 | 2026-12-30 07:01 | linux-x64, Ubuntu 24.04.3 LTS | raw/load/sessions-100-run-3.record.json |
| usability | 2026-12-30 07:02 | linux-x64, Ubuntu 24.04.3 LTS | raw/usability/summary.record.json |
| author_report | 2026-12-30 07:09 | не записано | raw/author/report.record.json |

## Усі тести програми

### backend: пройдено 379 з 379

1. passed: CORS allows the desktop origins and no other, on GraphQL and on the report
2. passed: the default origins are the Vite dev server and the packaged desktop app
3. passed: a complete configuration has no errors and no warnings
4. passed: MONGODB\_URI is required and must be a MongoDB connection string
5. passed: MONGODB\_URI needs a host and is parsed without connecting
6. passed: production refuses a missing or default JWT\_SECRET
7. passed: development only warns about a default JWT\_SECRET
8. passed: the service token placeholder is an error in production and a warning elsewhere
9. passed: a missing service token only warns, because worker operations then stay closed
10. passed: poll intervals must be whole numbers within the Node.js timer range
11. passed: the presigned URL lifetime is limited to what S3 accepts
12. passed: token lifetimes must be durations
13. passed: token lifetimes must give a valid expiry date
14. passed: boolean switches accept only the documented values
15. passed: BACKEND\_GRAPHQL\_URL must be an http or https URL
16. passed: a missing S3 bucket or region warns that uploads will fail
17. passed: assertValidConfig lists every error in one ConfigError and logs the warnings
18. passed: assertValidConfig returns quietly for a valid configuration
19. passed: core pipeline classes keep assigned values and exports remain available
20. passed: PipelineBaseService.listByExperiment applies queue filter when present
21. passed: PipelineBaseService.getById returns found pipelines and rejects missing ones
22. passed: PipelineBaseService.updatePipelineProgress replaces the workflow progress of the current execution
23. passed: PipelineBaseService.updatePipelineProgress writes only what the report carries
24. passed: PipelineBaseService.updatePipelineProgress requires a valid executionId
25. passed: PipelineBaseService.updatePipelineOptimization appends optimization scores
26. passed: PipelineResolver.pathNodes preserves pipeline order
27. passed: PipelineResolver delegates status, queries and mutations
28. passed: PipelineResolver reads status, progress and history from the workflow, once per pipeline
29. passed: PipelineResolver.changePipelineStatus makes the experiment ready before queueing an idle run
30. passed: PipelineManager.generatePipelinesFromGraphStructure creates pipelines for every path and queue
31. passed: PipelineManager.generatePipelinesFromGraphStructure keeps cloud pipelines for backend docker worker
32. passed: PipelineManager.changeStatus uses default log messages
33. passed: PipelineManager.changeStatus trims custom history messages
34. passed: PipelineManager.changeStatus executes running to completed side effects
35. passed: PipelineManager.changeStatus executes idle to queued side effects
36. passed: PipelineManager.changeStatus executes queued to running side effects
37. passed: PipelineManager.changeStatus executes idle transition reset side effects
38. passed: PipelineManager.changeStatus moves a queued run back to idle
39. passed: PipelineManager.changeStatusFromApi never ends a running execution
40. passed: core user exports and model metadata are available
41. passed: WorkflowManager.changeStatus updates status history and runs side effects
42. passed: WorkflowManager.changeStatus trims explicit messages
43. passed: WorkflowManager.changeStatus writes extra fields in the status update
44. passed: WorkflowManager.changeStatus loses the race when the status already changed
45. passed: WorkflowManager.changeStatus rejects unsupported transitions
46. passed: core workflow classes and enums keep assigned values
47. passed: WorkflowManager.getWorkflow forwards filters to the model query
48. passed: WorkflowManager.getWorkflow rejects missing workflows
49. passed: WorkflowManager.ensureWorkflow inserts the initial state only when missing
50. passed: WorkflowManager.ensureWorkflow returns the workflow a simultaneous call inserted
51. passed: WorkflowManager.updateProgress replaces the progress and leaves the history
52. passed: a new experiment gets exactly one workflow: created, 0 %, no history
53. passed: each new pipeline gets exactly one workflow: idle, 0 %, no history
54. passed: a status change updates the status and appends one ordered entry
55. passed: setting the current status again adds no entry and runs no side effect
56. passed: the same status set under a stale execution condition is a lost race
57. passed: simultaneous changes to one status write exactly one entry
58. passed: a progress update replaces the value and adds no entry
59. passed: running again reuses the same workflow
60. passed: repeated and simultaneous creation never makes a second workflow
61. passed: Health GraphQL returns ok status
62. passed: ServerInfo GraphQL returns version from environment
63. passed: ServerInfoApi falls back to dev version and computes uptime in seconds
64. passed: each migration runs once and is recorded with its date
65. passed: a failed migration is not recorded and runs again on the next start
66. passed: the real migrations run once on a database where they already ran
67. passed: backends starting together on an empty registry run each migration once
68. passed: a batch that outlasts the lease keeps the lock, so no other backend runs its migration
69. passed: a backend whose lock was taken over stops before the next migration and keeps its hands off the lock
70. passed: the lock is released even when the migrations finish while a renewal is in flight
71. passed: the lock is released after a success and after a failure
72. passed: a lock left by a dead backend stops blocking once its lease has expired
73. passed: the read indexes exist and are not built through Workflow, so startup does not wait
74. passed: the migration gives entries without a status the running status
75. passed: worker progress reports change progress and message, never the history
76. passed: stored experiments and pipelines keep their state, progress and transitions
77. passed: the migration runs on an empty database
78. passed: auth classes store assigned values and resolver delegates to AuthFlow
79. passed: AuthFlow.me requires authentication even when development mode is enabled
80. passed: AuthFlow.me verifies bearer \<secret\> and loads the user
81. passed: AuthFlow.me rejects missing authentication headers outside development
82. passed: AuthFlow.me fails with AuthenticationError only for credential problems
83. passed: AuthFlow.isService accepts only the configured service token
84. passed: AuthFlow.requireService rejects anything except the service token
85. passed: durationToSeconds accepts seconds and s, m, h, d units
86. passed: token lifetimes come from ACCESS\_TOKEN\_TTL and REFRESH\_TOKEN\_TTL
87. passed: every AuthFlow authentication failure is an AuthenticationError
88. passed: a 7-day token issued before this change keeps working until it expires
89. passed: reportAuthenticationErrors adds the auth error codes and passes other errors on
90. passed: AuthFlow.authenticate returns the service or the user of the request
91. passed: AuthFlow.authenticate rejects a request without credentials
92. passed: Auth GraphQL executes register, login and me through the schema
93. passed: Auth GraphQL exposes refreshSession and logout without an access token
94. passed: Auth GraphQL reports authentication failures with the UNAUTHENTICATED code
95. passed: Auth GraphQL reports a failed login with the INVALID\_CREDENTIALS code
96. passed: a blocked login reports ACCOUNT\_BLOCKED without creating a session
97. passed: AuthFlow.register normalizes user data and returns a token
98. passed: AuthFlow.register rejects duplicate emails
99. passed: AuthFlow.login returns an access token and a refresh token
100. passed: AuthFlow.login rejects invalid credentials
101. passed: blocked accounts cannot log in, use an existing JWT or refresh a session
102. passed: refreshSession rotates the refresh token
103. passed: a reused refresh token is rejected and ends the whole session
104. passed: parallel exchanges of one token leave no usable successor
105. passed: logout while the successor is being stored keeps it from the client
106. passed: reuse detection while the successor is being stored keeps it from the client
107. passed: a token that was stored after its session was revoked cannot be exchanged
108. passed: an expired refresh token is rejected
109. passed: an unknown refresh token is rejected
110. passed: logout revokes the session and ignores unknown tokens
111. passed: refresh tokens are stored as hashes and removed by MongoDB after they expire
112. passed: a used token presented after it expired still ends the session it was copied from
113. passed: a token whose record MongoDB already removed still ends its active session
114. passed: a forged token that names a session does not end it
115. passed: the same attempt after a lost answer gets the same refresh token
116. passed: parallel exchanges of one attempt return the same refresh token
117. passed: another attempt with a used token is still reuse
118. passed: repeating an attempt whose refresh token was used since is reuse
119. passed: an attempt whose successor was never stored can be completed
120. passed: repeating an attempt whose session was not extended extends it to the successor
121. passed: the same attempt gets its refresh token after MongoDB removed the used token
122. passed: another attempt with a removed used token is still reuse
123. passed: repeating an attempt whose token was removed and whose successor was used is reuse
124. passed: parallel workers take every queued run exactly once
125. passed: local runs are limited per machine, not across machines
126. passed: parallel workers on one machine take one local run at a time
127. passed: a claimant that resumes after its run was taken claims nothing else
128. passed: a delayed stop cleanup leaves the run’s next execution alone
129. passed: the workflows index allows one running run per machine hostname
130. passed: reports from an older execution leave the newer execution alone
131. passed: a completion and a failure of one execution racing: exactly one applies
132. passed: reports without a valid executionId are rejected
133. passed: a result left by an older execution in S3 does not complete a newer one
134. passed: changePipelineStatus(idle) sent for an earlier execution leaves the newer one alone
135. passed: Stop ends a local run, frees its machine and silences the stopped execution
136. passed: Stop cancels the AWS job of the execution it stops
137. passed: Stop leaves idle and finished runs alone
138. passed: Stop racing a completion fails neither and always cancels a stopped job
139. passed: a job recorded after its execution was stopped is cancelled by the submitter
140. passed: a late failure report does not take a requeued run out of the queue
141. passed: Stop cancels the stopped job although the run is requeued and reclaimed meanwhile
142. passed: Pause cancels the stopped job although the run is requeued and reclaimed meanwhile
143. passed: a submission and a Stop racing: a submitted job is cancelled exactly once
144. passed: a failed result write leaves the run running and a valid retry completes it
145. passed: a report interrupted after saving the result can be repeated
146. passed: only the execution that completed a run can repair its missing result
147. passed: a result that lost to a Stop does not stay on the run or reach its retry
148. passed: repeated reports of one execution racing: one result, all accepted
149. passed: cloud reconciliation recovers after an unreadable result is replaced
150. passed: Stop cancels the AWS job when the cleanup write after the status change fails
151. passed: Stop can be repeated when the status change itself fails
152. passed: Pause cancels the AWS job when the cleanup write after the status change fails
153. passed: Pause can be repeated when the status change itself fails
154. passed: ComputationManager.optimize validates workflow and graph prerequisites
155. passed: ComputationManager.enqueueRuns validates graph settings and queues selected runs
156. passed: ComputationManager.stopRun and claimNextRun cover queue transitions and machine info
157. passed: ComputationManager helper branches cover empty resumes and AWS fallbacks
158. passed: ComputationManager reuses initialized batch client
159. passed: pausing moves queued and running runs to idle and cancels cloud jobs
160. passed: stop all of one queue leaves the other queue untouched
161. passed: stop all returns only the runs it really stopped
162. passed: stop all of a confirmed list leaves a run that became eligible later alone
163. passed: stop all skips a confirmed run that another client stopped and restarted
164. passed: stop all still stops a confirmed queued run that a worker took meanwhile
165. passed: resuming re-queues the paused runs so workers can claim them again
166. passed: a pause racing a claim leaves the run idle (pause first)
167. passed: a pause racing a claim leaves the run idle (claim first)
168. passed: the rerunOf unique index exists once the model is initialised
169. passed: simultaneous first re-runs of one path create a single run
170. passed: a re-run whose admission died before creating the workflow is recovered
171. passed: the workflow of a re-run is unique, whatever number of creators race
172. passed: a slow creator does not hide a workflow that has moved on
173. passed: the unique { instanceId, type } index on workflows exists after startup
174. passed: re-run of a completed run creates a new run and reopens an optimized experiment
175. passed: the re-run hangs on the newest run of the path
176. passed: a run left without a workflow by an interrupted admission gets one and is reused
177. passed: a re-run that cannot reopen the experiment leaves no new run behind
178. passed: a second re-run click reuses the run that is already waiting
179. passed: re-run is rejected while the experiment is optimizing
180. passed: a re-run admission waits for another admission to let go of the lock
181. passed: a re-run admission is refused while an optimization holds the lock
182. passed: a re-run admission gives up when another admission does not finish
183. passed: an admission that failed lets go of the lock and checks readiness again
184. passed: an admission that succeeded checks readiness again too
185. passed: an optimized experiment whose runs are all completed is optimized again
186. passed: a first-time experiment is not optimized automatically
187. passed: an experiment with an unfinished run is left for that run to complete
188. passed: a busy experiment is left to the lock holder, which checks again when it lets go
189. passed: computation classes, model metadata and index export are available
190. passed: ComputationResolver delegates all operations to ComputationManager
191. passed: ComputationManager handles optimization and run lifecycle helpers
192. passed: ComputationManager pauses, resumes and normalizes machine info
193. passed: ComputationManager private AWS/result helpers work as expected
194. passed: OptimizationRunner resolves backend config and looks up results
195. passed: OptimizationRunner.run covers success, failure, timeout and missing docker binary
196. passed: LocalBackendComputationWorker covers start, stop and docker helper branches
197. passed: LocalBackendComputationWorker covers loop, watcher, recovery and workflow branches
198. passed: LocalBackendComputationWorker covers lifecycle, signal and fallback branches
199. passed: CloudComputationWorker covers start and loop branches
200. passed: CloudComputationWorker covers configured defaults and lifecycle toggles
201. passed: CloudComputationWorker covers payload, fetch, reconcile and submit branches
202. passed: CloudComputationWorker builds payloads, reads results and submits runs
203. passed: CloudComputationWorker reconciles AWS results into manager calls
204. passed: LocalBackendComputationWorker resolves backend urls, aws-jobs dir and workflow
205. passed: LocalBackendComputationWorker marks unfinished local runs as failed
206. passed: executor metadata roundtrips through GraphQL and storage; stale execution changes neither document
207. passed: cloud claim ignores submitting host and clears inherited characteristics; local claims retain theirs
208. passed: stopped executions and malformed execution ids cannot report metadata
209. passed: snapshot execution fence takes priority over clock order, while concurrent queues survive
210. passed: cloud dispatcher never supplies its own host to a claim
211. passed: metadata normalization preserves GPU zero and separates container limits
212. passed: Mongo casting retains nullable executor fields and supports old records
213. passed: backend Docker executor is told it serves cloud so it reports its own metadata
214. passed: pipeline result retains selected parameters when cast for MongoDB storage
215. passed: Computation GraphQL executes optimization and run lifecycle mutations
216. passed: execution reports require an executionId in the GraphQL contract
217. passed: optimizeExperimentRuns enforces the caller rules
218. passed: enqueueExperimentRuns enforces the caller rules
219. passed: queueExperimentRuns enforces the caller rules
220. passed: stopExperimentRun enforces the caller rules
221. passed: pauseExperimentRuns enforces the caller rules
222. passed: resumeExperimentRuns enforces the caller rules
223. passed: claimExperimentRun enforces the caller rules
224. passed: updatePipelineMachineInfo enforces the caller rules
225. passed: completePipeline enforces the caller rules
226. passed: failExperimentRun enforces the caller rules
227. passed: updatePipelineProgress enforces the caller rules
228. passed: updatePipelineOptimization enforces the caller rules
229. passed: updateExperimentProgress enforces the caller rules
230. passed: updateExperimentOptimizationResult enforces the caller rules
231. passed: pipeline enforces the caller rules
232. passed: pipelines enforces the caller rules
233. passed: changePipelineStatus enforces the caller rules
234. passed: a pipeline of another user looks the same as a missing one
235. passed: an expired user token is rejected
236. passed: worker operations stay closed when no service token is configured
237. passed: simultaneous optimizations start one runner
238. passed: simultaneous completions of the last re-run start one automatic optimization
239. passed: after the worker reported and before the container exits, no second optimization or re-run gets in
240. passed: a caller refused while the owner moves to optimization does not undo the owner
241. passed: a re-run asked for during an optimization is refused and leaves nothing
242. passed: an optimization asked for during a re-run admission is refused; the re-run is queued
243. passed: a second click waits for the first admission and finds its queued run
244. passed: a re-run is queued only after the CSV file is confirmed, for every caller
245. passed: an interrupted re-run admission stays visible and recoverable
246. passed: a run without a workflow counts as unfinished for the optimization
247. passed: a manual optimization that found an unfinished run still leads to the automatic one
248. passed: a failed attempt keeps its optimization status and can be retried
249. passed: a lock left by a dead backend blocks until its lease expires
250. passed: a repeated click whose running run completes during the admission still gets the optimization
251. passed: stop all skips a confirmed queued run that was stopped and queued again
252. passed: stop all still stops a confirmed queued run that a worker took in the same admission
253. passed: Queue all idle reopens the experiment of a recovered re-run, so its completion re-optimizes
254. passed: a single queue action reopens the experiment of a recovered re-run, so its completion re-optimizes
255. passed: resume reopens the experiment of a recovered re-run, so its completion re-optimizes
256. passed: a recovered re-run whose CSV file is gone is not queued
257. passed: ComputationManager.enqueueRuns respects local-only computation mode
258. passed: ComputationManager.enqueueRuns queues only idle pipelines
259. passed: ComputationManager.queueRunsByIds returns only the confirmed runs it really queued
260. passed: ComputationManager.enqueueRuns rejects graphs without classification in every path
261. passed: ComputationManager.claimNextRun skips a run that another worker claimed first
262. passed: ComputationManager.claimNextRun takes the next queued run after losing a race
263. passed: ComputationManager.claimNextRun rethrows errors that are not lost races
264. passed: ComputationManager.claimNextRun requires a hostname for local runs
265. passed: ComputationManager.claimNextRun starts a new execution and writes the hostname with a local claim
266. passed: ComputationManager.claimNextRun skips a candidate that is no longer queued
267. passed: ComputationManager.claimNextRun stops when the machine already runs a local run
268. passed: a run still in the admission and execution the user saw is the confirmed run
269. passed: a worker taking the queued admission the user saw is still the confirmed run
270. passed: a run queued again since the confirmation is a different request, even in the same execution
271. passed: a restarted execution is a different run
272. passed: without an admission id (older clients) only the execution is compared
273. passed: a run seen without an admission and queued again since is a different request
274. passed: reopening a completed experiment checks the file again after the status write
275. passed: a file deleted between the check and the status write puts the experiment back to completed
276. passed: experiment classes, helpers and model metadata are available
277. passed: ExperimentManager handles list, getById and create flows
278. passed: ExperimentManager handles update, generateGraph and optimization updates
279. passed: Experiments resolver delegates queries, field resolvers and mutations
280. passed: buildGraphReportPdf renders html and returns a pdf buffer
281. passed: Experiments.experiment lets the compute service read any experiment without a user
282. passed: Experiments GraphQL executes queries and field resolvers through the schema
283. passed: Experiments GraphQL executes mutations through the schema
284. passed: the report needs a valid access token
285. passed: a token of a user that no longer exists is a 401
286. passed: a database failure while checking the token is a server error, not a 401
287. passed: another user's experiment gets the same 404 as a missing one
288. passed: the owner downloads the PDF
289. passed: an invalid id is rejected and a failed report is a server error
290. passed: assertExperimentOwner accepts the owner and rejects anyone else
291. passed: assertPipelineOwner checks the experiment of the pipeline
292. passed: the service principal passes without reading ownership data
293. passed: a user principal gets the ownership checks
294. passed: GraphManager graph retrieval and creation helpers handle found and missing graphs
295. passed: GraphManager update helpers persist graph nodes, computation mode and normalized settings
296. passed: GraphManager.updateGraph saves preprocessing → preprocessing → classification
297. passed: GraphManager.updateGraph rejects a child on an earlier stage than its parent
298. passed: GraphManager.updateGraph rejects a node that is its own parent
299. passed: GraphManager.updateGraph rejects a cycle between nodes of the same stage
300. passed: GraphManager.updateGraph rejects a child of a classifier node
301. passed: GraphManager.updateGraph rejects a leaf that is not a classification node
302. passed: GraphManager.updateGraph checks the leaves before the construction rules
303. passed: GraphManager.updateGraph saves an empty graph (graph reset)
304. passed: GraphManager.updateGraphSettings normalizes metrics, queues and numeric limits
305. passed: GraphManager.updateGraphSettings rejects invalid metric totals
306. passed: GraphManager.updateGraphSettings validates metrics, queues and limits
307. passed: GraphManager keeps window settings only when they are set and validates them
308. passed: GraphManager.generateGraphFromSelections builds the selected graph structure
309. passed: GraphManager.generateGraphFromSelections requires a classification stage
310. passed: GraphManager.generateGraphFromSelections validates selected technologies
311. passed: GraphManager.normalizeGraphNodes infers stages, remaps ids and validates node integrity
312. passed: GraphManager.validateStageOrder checks ids, stages and parent ordering
313. passed: GraphManager.ensureGraphNodeIntegrity preserves valid graphs and normalizes legacy nodes
314. passed: buildGraphPaths returns every root-to-leaf path and keeps orphan roots
315. passed: buildGraphPaths avoids infinite recursion on cyclic branches
316. passed: PDF shows EC2 and container resources separately from the logical host resources
317. passed: PDF retains the GPU count without a model and escapes the EC2 type
318. passed: PDF keeps legacy machine records compatible and absent GPU metadata unknown
319. passed: an unreferenced file is deleted from storage and the database
320. passed: file usage lists the owner experiments with statuses and only counts other users
321. passed: deleting a referenced file requires confirming the affected experiments
322. passed: a confirmed delete detaches the file from every experiment and deletes it
323. passed: deletion is blocked while an experiment is computing, even when confirmed
324. passed: deletion is blocked while an experiment is optimization, even when confirmed
325. passed: a confirmation that misses a newly attached experiment is rejected
326. passed: an experiment whose file is already deleted can still be renamed when the file is unchanged
327. passed: an experiment whose file is marked for deletion can still be renamed when the file is unchanged
328. passed: changing an experiment to another file still validates the new file
329. passed: only the owner can delete a file
330. passed: a storage failure after the confirmed detach keeps the file blocked until a retry
331. passed: a database failure after the storage delete keeps the file blocked until a retry
332. passed: a retry that fails after an earlier storage delete keeps the file unusable
333. passed: an overlapping delete is refused and cannot release the active deletion
334. passed: a failed attachment rollback never overwrites a later successful edit
335. passed: a failed attachment rollback never restores a deleted previous file (still available)
336. passed: a failed attachment rollback never restores a deleted previous file (deleted meanwhile)
337. passed: a failed attachment rollback never restores a deleted previous file (being deleted)
338. passed: a deletion that lost its expired lease stops before committing
339. passed: deleting a file while an experiment attaches it never leaves a dangling reference (delete first)
340. passed: deleting a file while an experiment attaches it never leaves a dangling reference (attach first)
341. passed: an experiment written after the deletion checked for references is rolled back
342. passed: deleting a file while its experiment starts computing never computes without the file (delete first)
343. passed: deleting a file while its experiment starts computing never computes without the file (compute first)
344. passed: computing that starts after the deletion read statuses is reverted before any run
345. passed: uploaded file classes and model metadata are available
346. passed: FileStore.listByUser validates id and queries uploaded files
347. passed: FileStore.create validates and normalizes uploaded file data
348. passed: FileStore.remove deletes storage object and db record
349. passed: Files resolver delegates auth and file store operations
350. passed: Files GraphQL executes uploadedFiles and deleteUploadedFile via the schema
351. passed: Files GraphQL exposes file usage and a confirmed delete via the schema
352. passed: Files GraphQL createUploadedFile requires a signed-in user
353. passed: Files GraphQL createUploadedFile rejects a key that was not issued to the caller
354. passed: Files GraphQL createUploadedFile registers an issued key once, for its owner
355. passed: Storage GraphQL executes upload and download URL queries via the schema
356. passed: Storage GraphQL signedUploadUrl requires a signed-in user and keys uploads by user
357. passed: storage classes keep assigned values
358. passed: StorageClient validates configuration and builds signed upload/download URLs
359. passed: StorageClient.deleteObject forwards command to the S3 client
360. passed: Storage resolver delegates upload and download operations
361. passed: Storage.signedDownloadUrl serves the compute service without a user filter
362. passed: upload keys are issued under the user and recognised only for that user
363. passed: a key the caller built or changed under its own prefix was not issued
364. passed: Technologies GraphQL executes the technologies query through the schema
365. passed: technology classes and model metadata are available
366. passed: TechnologyManager methods forward queries to the model
367. passed: Technologies resolver delegates to manager.list
368. passed: account management denies researchers and exposes legacy account defaults
369. passed: anonymous account management is unauthenticated
370. passed: researchers, blocked administrators and service tokens cannot mutate accounts
371. passed: administrators list accounts, change their state and role, but cannot lock themselves out
372. passed: buildAppSchema registers the application queries and mutations
373. passed: two stubs of an inherited static
374. passed: stubbing a property twice in one test restores the original, not the first stub
375. passed: first test
376. passed: second test
377. passed: a stub is restored after its test, and stubbing it again later works
378. passed: utils convert string ids to ObjectId instances
379. passed: utils.sleep resolves asynchronously

### compute: пройдено 92 з 92

1. passed: test\_compute\_classification\_job.ClassificationJobTests.test\_build\_pipeline\_separates\_numeric\_and\_categorical\_columns
2. passed: test\_compute\_classification\_job.ClassificationJobTests.test\_persist\_artifacts\_writes\_metrics\_and\_model
3. passed: test\_compute\_classification\_job.ClassificationJobTests.test\_train\_uses\_split\_predicts\_and\_persists\_report
4. passed: test\_compute\_cnn.CnnParameterSpaceTests.test\_mlp\_space\_offers\_only\_settings\_that\_mlp\_has
5. passed: test\_compute\_cnn.CnnParameterSpaceTests.test\_space\_covers\_every\_setting\_and\_kernel\_never\_exceeds\_the\_window
6. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_builder\_passes\_every\_catalogue\_setting
7. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_convolution\_matches\_formula\_2\_14\_and\_returns\_t\_minus\_f\_plus\_1\_samples
8. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_every\_setting\_changes\_the\_model
9. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_kernel\_may\_span\_the\_window\_but\_not\_exceed\_it
10. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_learns\_classes\_that\_differ\_only\_by\_order\_in\_time
11. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_rejects\_invalid\_input\_and\_settings
12. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_same\_seed\_reproduces\_and\_another\_seed\_does\_not
13. passed: test\_compute\_cnn.TemporalConvClassifierTests.test\_sklearn\_interface\_and\_serialization
14. passed: test\_compute\_cnn.WindowSplitTests.test\_inner\_selection\_splits\_are\_blocked\_too
15. passed: test\_compute\_cnn.WindowSplitTests.test\_no\_sample\_or\_neighbour\_is\_shared\_between\_train\_and\_test
16. passed: test\_compute\_cnn.WindowSplitTests.test\_rejects\_unusable\_recordings\_and\_settings
17. passed: test\_compute\_cnn.WindowSplitTests.test\_windows\_stay\_inside\_one\_recording\_and\_keep\_time\_order
18. passed: test\_compute\_cnn.WindowedPipelineTests.test\_asr\_on\_windows\_requires\_the\_sampling\_rate
19. passed: test\_compute\_cnn.WindowedPipelineTests.test\_epoch\_files\_keep\_their\_own\_epochs\_before\_a\_cnn
20. passed: test\_compute\_cnn.WindowedPipelineTests.test\_every\_step\_before\_a\_cnn\_keeps\_the\_time\_axis
21. passed: test\_compute\_cnn.WindowedPipelineTests.test\_optuna\_selects\_cnn\_settings\_on\_blocked\_inner\_splits
22. passed: test\_compute\_cnn.WindowedPipelineTests.test\_pca\_before\_a\_cnn\_mixes\_channels\_and\_not\_time
23. passed: test\_compute\_cnn.WindowedPipelineTests.test\_rows\_stay\_rows\_for\_mlp\_without\_window\_settings
24. passed: test\_compute\_cnn.WindowedPipelineTests.test\_run\_with\_dask\_records\_the\_real\_classifier\_and\_is\_reproducible
25. passed: test\_compute\_cnn.WindowedPipelineTests.test\_transformations\_never\_see\_test\_or\_gap\_samples
26. passed: test\_compute\_cnn.WindowedPipelineTests.test\_window\_mode\_is\_shared\_and\_optional\_for\_svm\_and\_mlp
27. passed: test\_compute\_dask.DaskComputeTests.test\_backend\_closes\_local\_cluster\_when\_a\_fold\_fails
28. passed: test\_compute\_dask.DaskComputeTests.test\_eeg\_fold\_metadata\_returns\_to\_driver\_without\_shared\_mutation
29. passed: test\_compute\_dask.DaskComputeTests.test\_local\_backend\_runs\_independent\_tasks\_concurrently\_and\_closes\_workers
30. passed: test\_compute\_dask.DaskComputeTests.test\_pipeline\_fits\_scaler\_and\_pca\_only\_on\_training\_rows
31. passed: test\_compute\_dask.DaskComputeTests.test\_remote\_cv\_preserves\_split\_order\_metrics\_progress\_and\_scheduler
32. passed: test\_compute\_dask.DaskComputeTests.test\_repeated\_evaluation\_never\_fits\_scaler\_ica\_pca\_or\_classifier\_on\_test\_data
33. passed: test\_compute\_dask.DaskComputeTests.test\_script\_driver\_sends\_eeg\_report\_from\_remote\_workers\_to\_backend
34. passed: test\_compute\_dask.DaskComputeTests.test\_single\_worker\_scheduler\_executes\_folds\_on\_worker\_with\_monotonic\_progress
35. passed: test\_compute\_eeg.EEGTests.test\_asr\_reconstructs\_burst\_and\_preserves\_epoch\_shape
36. passed: test\_compute\_eeg.EEGTests.test\_asrpy\_calibration\_failure\_is\_reported\_clearly
37. passed: test\_compute\_eeg.EEGTests.test\_calibration\_and\_labels\_come\_from\_training\_indices
38. passed: test\_compute\_eeg.EEGTests.test\_csp\_discriminates\_labelled\_training\_epochs
39. passed: test\_compute\_eeg.EEGTests.test\_csp\_space\_keeps\_time\_axis\_and\_defers\_log\_to\_component\_power
40. passed: test\_compute\_eeg.EEGTests.test\_epoch\_schema\_rejects\_missing\_samples\_and\_mixed\_labels
41. passed: test\_compute\_eeg.EEGTests.test\_incompatible\_order\_is\_rejected\_instead\_of\_reordered
42. passed: test\_compute\_eeg.EEGTests.test\_real\_mne\_csp\_then\_asrpy\_on\_synthetic\_artifacts
43. passed: test\_compute\_eeg.EEGTests.test\_routes\_without\_asr\_keep\_power\_features\_and\_flat\_ica\_pca\_input
44. passed: test\_compute\_eeg.EEGTests.test\_steps\_keep\_graph\_order\_and\_choose\_the\_csp\_output\_from\_the\_next\_step
45. passed: test\_compute\_eeg.EEGTests.test\_transformers\_reject\_incompatible\_dimensions
46. passed: test\_compute\_graphql\_helpers.ComputeGraphqlRequestTests.test\_graphql\_request\_forwards\_headers\_and\_returns\_data
47. passed: test\_compute\_graphql\_helpers.ComputeGraphqlRequestTests.test\_graphql\_request\_raises\_on\_invalid\_response\_shapes
48. passed: test\_compute\_graphql\_helpers.ComputeGraphqlWrapperTests.test\_compute\_wrappers\_forward\_expected\_payloads
49. passed: test\_compute\_handler.ComputeHandlerTests.test\_build\_classifier\_normalizes\_svm\_and\_mlp\_settings
50. passed: test\_compute\_handler.ComputeHandlerTests.test\_compute\_requires\_an\_execution\_id
51. passed: test\_compute\_handler.ComputeHandlerTests.test\_emit\_reports\_progress\_for\_the\_claimed\_execution
52. passed: test\_compute\_handler.ComputeHandlerTests.test\_fetch\_path\_from\_backend\_rejects\_missing\_graph\_nodes
53. passed: test\_compute\_handler.ComputeHandlerTests.test\_format\_step\_log\_falls\_back\_for\_blank\_values
54. passed: test\_compute\_handler.ComputeHandlerTests.test\_load\_dataframe\_forwards\_token\_to\_signed\_download\_request
55. passed: test\_compute\_handler.ComputeHandlerTests.test\_load\_payload\_raises\_when\_missing
56. passed: test\_compute\_handler.ComputeHandlerTests.test\_load\_payload\_uses\_environment\_fallback
57. passed: test\_compute\_handler.ComputeHandlerTests.test\_main\_completes\_pipeline\_with\_result
58. passed: test\_compute\_handler.ComputeHandlerTests.test\_main\_emits\_progress\_error\_and\_reraises
59. passed: test\_compute\_handler.ComputeHandlerTests.test\_main\_uses\_environment\_token\_for\_the\_failure\_message
60. passed: test\_compute\_handler.ComputeHandlerTests.test\_main\_uses\_environment\_token\_for\_the\_final\_status
61. passed: test\_compute\_handler.ComputeHandlerTests.test\_run\_classifier\_times\_completed\_folds\_and\_forwards\_progress\_token
62. passed: test\_compute\_handler.ComputeHandlerTests.test\_run\_compute\_builds\_report\_and\_emits\_progress
63. passed: test\_compute\_handler.ComputeHandlerTests.test\_settings\_to\_dict\_skips\_blank\_and\_empty\_values
64. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_cloud\_reports\_executor\_before\_compute\_and\_repeats\_it\_at\_completion
65. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_completion\_wrapper\_includes\_optional\_machine\_metadata
66. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_failed\_computation\_still\_has\_initial\_executor\_metadata
67. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_local\_execution\_keeps\_existing\_completion\_payload
68. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_metadata\_transport\_error\_is\_surfaced\_before\_compute
69. passed: test\_compute\_machine\_info.ExecutorMetadataReportingTests.test\_rejected\_metadata\_report\_stops\_computation
70. passed: test\_compute\_machine\_info.MachineInfoTests.test\_current\_container\_limits\_cpu\_units\_and\_memory\_mib
71. passed: test\_compute\_machine\_info.MachineInfoTests.test\_gpu\_query\_zero\_is\_known\_but\_missing\_or\_failed\_tool\_is\_unknown
72. passed: test\_compute\_machine\_info.MachineInfoTests.test\_host\_capacity\_stays\_separate\_from\_container\_allocation
73. passed: test\_compute\_machine\_info.MachineInfoTests.test\_imdsv2\_uses\_token\_no\_proxy\_and\_bounded\_timeout
74. passed: test\_compute\_machine\_info.MachineInfoTests.test\_invalid\_or\_unlimited\_container\_values\_are\_omitted
75. passed: test\_compute\_machine\_info.MachineInfoTests.test\_missing\_host\_capacity\_does\_not\_use\_container\_capacity
76. passed: test\_compute\_machine\_info.MachineInfoTests.test\_unavailable\_imds\_is\_unknown\_without\_imdsv1\_fallback
77. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_csp\_then\_asr\_search\_uses\_the\_evaluation\_order\_and\_training\_component\_space
78. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_eeg\_inner\_splits\_map\_to\_training\_epochs\_and\_refit\_the\_selected\_settings
79. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_eeg\_space\_includes\_csp\_and\_asr\_with\_valid\_component\_and\_window\_bounds
80. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_fallback\_does\_not\_hide\_invalid\_scores\_when\_the\_trial\_limit\_is\_reached
81. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_invalid\_budgets\_are\_rejected
82. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_nested\_selection\_refits\_selected\_path\_without\_outer\_prediction\_rows
83. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_no\_completed\_trial\_fails\_explicitly\_for\_timeout\_or\_invalid\_scores
84. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_numeric\_csp\_regularization\_is\_sampled\_and\_used\_by\_the\_real\_transformer
85. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_real\_dask\_run\_continues\_with\_configured\_parameters\_when\_search\_times\_out
86. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_real\_dask\_search\_saves\_fold\_aligned\_parameters\_in\_completed\_report
87. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_search\_returns\_best\_successful\_parameters\_and\_skips\_failed\_trials
88. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_single\_asr\_reference\_stays\_in\_every\_inner\_training\_partition
89. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_timeout\_preserves\_checkpoint\_and\_terminates\_the\_slow\_fit
90. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_timeout\_without\_a\_completed\_trial\_returns\_the\_configured\_fallback
91. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_tpe\_search\_jointly\_tunes\_preprocessing\_ica\_pca\_and\_classifier
92. passed: test\_compute\_parameter\_search.ParameterSearchTests.test\_wide\_inputs\_never\_sample\_dimensionally\_invalid\_unwhitened\_ica

### desktop: пройдено 181 з 181

1. passed: App derives auth state from token and wires router callbacks
2. passed: App tells the user when the backend has not confirmed a sign-out
3. passed: App passes unauthenticated state when no token is present
4. passed: AppRouter redirects authenticated users from /login to /app
5. passed: AppRouter keeps /login accessible without a verified user
6. passed: AppRouter redirects authenticated users from /register to /app
7. passed: AppRouter keeps /register accessible without a verified user
8. passed: AppRouter redirects unauthenticated users away from private routes
9. passed: AppRouter renders authenticated pages when me query resolves
10. passed: AppRouter returns null while authenticated me query is loading
11. passed: AppRouter keeps the user signed in when the me query fails
12. passed: AppRouter restricts users page for role ADMIN
13. passed: AppRouter restricts users page for role RESEARCHER
14. passed: AppRouter restricts users page for role undefined
15. passed: LoginForm submits credentials and reports the session
16. passed: RegisterForm submits values and returns the registration session
17. passed: LoginPage and RegisterPage render auth cards and cross-links
18. passed: LoginPage explains that the session has ended
19. passed: the comparison shows the loading label only while a query is pending
20. passed: a failed query ends the loading state with a message
21. passed: a run that no longer exists ends the loading state with a message
22. passed: two paths with the same technologies but different node parameters differ in settings
23. passed: a different prediction data share is shown and highlighted
24. passed: identical runs have no highlighted settings
25. passed: metric rows give the mean per run, the per-fold values and the B - A difference
26. passed: confusion matrix cells are compared as row percentages
27. passed: equal means with different fold scores are highlighted per fold
28. passed: folds that round to the same shown score are not highlighted, a missing fold is
29. passed: ComputationCard runs bulk and re-run actions, renders table actions, and previews the graph
30. passed: isCurrentExecution notices a newer execution even though the run is still running
31. passed: claimExperimentRun refuses a claim that comes without an executionId
32. passed: formatTimeAgo reports at least one hour for recent timestamps
33. passed: formatTimeAgo switches to days after twenty four hours
34. passed: formatTimeAgo returns an empty string for invalid input
35. passed: DashboardPage sorts experiments by latest activity and refreshes data sources
36. passed: FilesPage handles upload, refresh, delete, and column renderers
37. passed: FilesPage blocks deleting a file used by a computing experiment and supports cancel
38. passed: ExperimentsPage opens modal, uploads files, submits creation, and navigates rows
39. passed: ExperimentDetailsPage saves settings, uploads replacement files, and updates the experiment
40. passed: buildGraphPaths returns labeled root to leaf paths
41. passed: buildGraphPaths localizes bilingual labels by locale
42. passed: buildGraphPaths falls back to Unknown node when label data is missing
43. passed: countGraphPaths counts every visible root to leaf combination
44. passed: countGraphPaths returns zero when the graph has no roots
45. passed: fileValidation accepts csv filenames regardless of case and whitespace
46. passed: fileValidation accepts supported csv mime types and empty browser mime type
47. passed: fileValidation rejects non-csv filename or unsupported mime type
48. passed: translateGraphQLError maps known backend codes and preserves unknown text
49. passed: translateGraphQLError decides on extensions.code before the message
50. passed: toAuthSession takes the tokens of a login or registration answer
51. passed: getErrorMessage prefers graphQL errors, then network errors, then fallback
52. passed: setFormikFormErrorFromApollo writes translated form-level error
53. passed: blocked accounts receive an account access message on the login form
54. passed: getIsMobile returns true when window is unavailable
55. passed: getIsMobile returns true below the mobile breakpoint
56. passed: getIsMobile returns false at desktop widths
57. passed: the constructor changes only the draft and writes it after "Save graph" and both checks
58. passed: the constructor deletes a branch only after confirmation and refuses one that would leave the parent unfinished
59. passed: collectDescendantIds returns the full subtree including the root node
60. passed: getGraphSignature normalizes optional fields and sorts settings keys
61. passed: getGraphSignature changes when only the visible label changes
62. passed: buildFlowElements places graph levels from top to bottom
63. passed: applyFlowNodePositionOverrides enables dragging and applies local positions
64. passed: getStageLabel and isClassificationStage handle known and unknown values
65. passed: getAllowedStages offers the parent stage and every later stage
66. passed: buildTechnologyIndex sorts technologies per stage and maps by stage:name
67. passed: technology helpers resolve explicit, label-based, and default selections
68. passed: addDraftNode adds a node under its parent and leaves the given draft unchanged
69. passed: addDraftNode adds a root node and accepts the parent stage itself
70. passed: addDraftNode refuses an inadmissible node and gives the reason
71. passed: draft operations are refused while the experiment is locked
72. passed: removeDraftNode removes the node with its whole branch and selects the parent
73. passed: removeDraftNode removes a whole multi-level branch and keeps the other branches
74. passed: removeDraftNode refuses a removal that would leave the parent a leaf without classification
75. passed: removeDraftNode refuses a node that is not in the draft
76. passed: updateDraftNode keeps the stage between the parent and the children
77. passed: validateLeafClassification passes when every leaf is a classification node
78. passed: validateLeafClassification names every leaf without classification
79. passed: validateGraphRules reports the construction rules the backend checks
80. passed: validateGraphForSave checks the leaves first, then the construction rules
81. passed: isSameGraphStructure ignores labels and order but not saved fields
82. passed: addDraftNode allows two compatible nodes of the same stage one after the other
83. passed: addDraftNode refuses a move to an earlier stage and keeps the draft
84. passed: addDraftNode and updateDraftNode refuse a technology of another stage
85. passed: validateGraphForSave refuses a graph with an unfinished branch
86. passed: GraphDraftEditor adds, edits and deletes nodes in the draft only
87. passed: GraphDraftEditor refuses an inadmissible change, keeps the draft and gives the reason
88. passed: GraphDraftEditor refuses a removal that would leave the parent without classification
89. passed: GraphDraftEditor saves only after the leaf check and the construction rules pass
90. passed: GraphDraftEditor starts one save for a double click
91. passed: GraphDraftEditor keeps the saved version and the draft when the backend refuses
92. passed: GraphDraftEditor keeps a change made while the save was running as unsaved
93. passed: GraphDraftEditor follows the server, but never over unsaved changes
94. passed: GraphDraftEditor refuses every change and every save while the experiment is locked
95. passed: GraphDraftEditor resets the draft and takes a graph saved by auto-fill
96. passed: GraphDraftEditor does not touch its state after it is unmounted
97. passed: GraphDraftEditor does not write a graph with an unfinished branch
98. passed: generated GraphQL wrappers and barrel files call Apollo hooks
99. passed: graphql client builds error, session and auth links with translated messages
100. passed: tokenService keeps both tokens together and reports an expired session
101. passed: types and localization exports stay aligned
102. passed: AuthLayout initializes mobile theme state and wires sidebar actions
103. passed: AppSidebar exposes nav link classes and footer actions
104. passed: Modal handles open and closed states
105. passed: Modal returns null when document is missing
106. passed: Alert, Button, InputControl, CheckboxField, and FileInput render expected props
107. passed: InputField, SubmitButton, and FormError reflect Formik state
108. passed: MetricWeightsSlider normalizes weights and propagates slider changes
109. passed: Graph settings helpers and modal normalize, validate, and save settings
110. passed: Graph settings keep window settings only when they are filled in
111. passed: Graph settings modal becomes read-only when experiment is locked
112. passed: GraphqlClient sends the bearer \<secret\> only when it has one
113. passed: LocalComputationWorker stays off without the service token
114. passed: LocalComputationWorker authenticates its requests and the container with the service token
115. passed: ResultView distinguishes EC2 type, logical host CPUs, and container limits
116. passed: ResultView preserves a known GPU count when its model is unavailable
117. passed: ResultView supports old metadata and does not turn missing GPU data into zero
118. passed: ResultView labels host and container resources in English
119. passed: formatWeightPercent formats weights as trimmed percents
120. passed: formatWeightPercent returns empty string for non-finite weights
121. passed: OptimizationCard starts optimization, renders leaderboard, and exposes history modal state
122. passed: buildHandlerPayload keeps run path order and normalizes node settings
123. passed: buildHandlerPayload rejects empty experiment graph
124. passed: buildHandlerPayload rejects missing path nodes
125. passed: the container gets the endpoint of the app with a host it can reach
126. passed: warmupLocalDockerImage builds the docker image when it is missing
127. passed: runPythonHandler starts docker with compute payload and writes handler input to stdin
128. passed: runPythonHandler passes the backend token to the container environment only
129. passed: renderer creates a root and mounts App into the root container
130. passed: renderer throws when root container is missing
131. passed: the report is requested with the access token and saved as a file
132. passed: a refused report is an error and nothing is saved
133. passed: an expired access token is refreshed and the report requested once more
134. passed: a session that cannot be refreshed leaves the 401 and sends no retry
135. passed: a report is not retried in a session that changed during the refresh
136. passed: a refresh that cannot reach the backend rejects with its network error
137. passed: a refresh that failed for now is a retryable error, not the 401
138. passed: a report that arrives after the session changed is not saved
139. passed: a report whose body is still arriving when the session changes is not saved
140. passed: the download button saves the report and shows that it is busy meanwhile
141. passed: the download button explains why the report was not downloaded
142. passed: the download button asks to try again when the session was not refreshed for now
143. passed: refreshSession sends the generated document and rotates the tokens
144. passed: requests that fail together share one refresh call
145. passed: a request sent with an access token that was refreshed since is only retried
146. passed: a rejected refresh token ends the session
147. passed: a session without a refresh token ends without calling the backend
148. passed: a network failure rejects with its error and keeps the session
149. passed: a refresh whose answer was lost is repeated as the same attempt
150. passed: a server error keeps the session
151. passed: a refresh answered after sign-out does not sign the user back in
152. passed: a refresh answered after another sign-in keeps the new account
153. passed: a rejection answered after another sign-in does not sign the new account out
154. passed: a new session does not wait for the refresh of the previous one
155. passed: a request of a previous session is not refreshed
156. passed: endSession signs out locally first and keeps the revocation until the backend confirms it
157. passed: a logout the backend did not confirm stays pending
158. passed: a pending logout is sent again until the backend confirms it
159. passed: an UNAUTHENTICATED error refreshes the session and retries the request once
160. passed: requests that fail at the same time share one refresh
161. passed: a request that fails again after the retry is not refreshed again
162. passed: a refresh that ends expired passes the original error on without a retry
163. passed: a refresh that ends unavailable passes the original error on without a retry
164. passed: a refresh that ends superseded passes the original error on without a retry
165. passed: a refresh that fails passes its error on instead of the expired token
166. passed: a request canceled while the refresh is pending is not sent again
167. passed: other errors are not treated as an ended session
168. passed: the refresh is asked for the session and token the request was sent with
169. passed: the auth link sends the current access token and records its session
170. passed: a retry within the same session is sent with the refreshed token
171. passed: a retry is dropped when the session changes after the refresh succeeds
172. passed: a mutation of one account is not replayed as the account that signed in meanwhile
173. passed: a refresh that loses the connection shows the network error and keeps the session
174. passed: StatusGraphNode root node renders only the localized title
175. passed: StatusGraphNode uses localized label for the info button
176. passed: only administrators have the users navigation entry
177. passed: account row actions follow status and protect the current administrator
178. passed: confirming block sends the selected account and closes on success
179. passed: confirming unblock sends the selected account and closes on success
180. passed: confirming role sends the selected account and closes on success
181. passed: a failed mutation keeps the selected account open and shows an error

### optimization: пройдено 35 з 35

1. passed: test\_optimization\_graphql\_helpers.OptimizationGraphqlRequestTests.test\_graphql\_request\_raises\_first\_graphql\_error\_message
2. passed: test\_optimization\_graphql\_helpers.OptimizationGraphqlRequestTests.test\_graphql\_request\_raises\_on\_invalid\_response\_shapes
3. passed: test\_optimization\_graphql\_helpers.OptimizationGraphqlWrapperTests.test\_optimization\_wrappers\_forward\_expected\_payloads
4. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_flatten\_numeric\_collects\_nested\_numeric\_values
5. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_load\_payload\_normalizes\_required\_fields
6. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_load\_payload\_rejects\_missing\_required\_params
7. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_main\_emits\_failed\_status\_and\_exits
8. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_min\_max\_normalize\_returns\_zeroes\_for\_flat\_values
9. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_ntps\_full\_run\_time\_with\_recorded\_fold\_count
10. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_optimize\_ignores\_older\_runs\_of\_a\_path\_after\_a\_rerun
11. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_optimize\_prefers\_pipeline\_with\_lower\_ntps
12. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_optimize\_raises\_when\_completed\_pipelines\_have\_no\_valid\_results
13. passed: test\_optimization\_handler.OptimizationHandlerTests.test\_optimize\_updates\_pipeline\_scores\_and\_best\_pipeline
14. passed: test\_optimization\_selection.OptimizationHandlerSelectionTests.test\_integral\_scores\_follow\_the\_evaluation\_model
15. passed: test\_optimization\_selection.OptimizationHandlerSelectionTests.test\_main\_reports\_solver\_failure
16. passed: test\_optimization\_selection.OptimizationHandlerSelectionTests.test\_optimize\_does\_not\_report\_best\_pipeline\_when\_solver\_fails
17. passed: test\_optimization\_selection.OptimizationHandlerSelectionTests.test\_optimize\_matches\_previous\_selection
18. passed: test\_optimization\_selection.OptimizationHandlerSelectionTests.test\_optimize\_with\_equal\_scores\_selects\_first\_pipeline
19. passed: test\_optimization\_selection.SelectionProblemTests.test\_empty\_set\_of\_configurations
20. passed: test\_optimization\_selection.SelectionProblemTests.test\_equal\_minimal\_scores\_select\_first\_listed
21. passed: test\_optimization\_selection.SelectionProblemTests.test\_equal\_scores\_of\_all\_configurations\_select\_first
22. passed: test\_optimization\_selection.SelectionProblemTests.test\_invalid\_input
23. passed: test\_optimization\_selection.SelectionProblemTests.test\_missing\_scipy\_is\_reported\_as\_solver\_error
24. passed: test\_optimization\_selection.SelectionProblemTests.test\_optimal\_value\_equals\_previous\_implementation
25. passed: test\_optimization\_selection.SelectionProblemTests.test\_problem\_matrix\_form
26. passed: test\_optimization\_selection.SelectionProblemTests.test\_result\_matches\_mathematical\_formulation
27. passed: test\_optimization\_selection.SelectionProblemTests.test\_several\_configurations\_with\_different\_scores
28. passed: test\_optimization\_selection.SelectionProblemTests.test\_single\_configuration
29. passed: test\_optimization\_selection.SelectionProblemTests.test\_solver\_exception
30. passed: test\_optimization\_selection.SelectionProblemTests.test\_solver\_objective\_inconsistent\_with\_vector
31. passed: test\_optimization\_selection.SelectionProblemTests.test\_solver\_receives\_formulas\_2\_42\_and\_2\_43
32. passed: test\_optimization\_selection.SelectionProblemTests.test\_solver\_solution\_violating\_constraints
33. passed: test\_optimization\_selection.SelectionProblemTests.test\_solver\_without\_confirmed\_optimum
34. passed: test\_optimization\_selection.SelectionProblemTests.test\_tie\_break\_never\_worsens\_main\_criterion
35. passed: test\_optimization\_selection.SelectionProblemTests.test\_unproven\_optimality\_gap

