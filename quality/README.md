# Quality checks

Reproducible quality checks of the system. Every command writes machine-readable records to
`quality-results/raw/`; `collect` turns them into `environment.json`, `results.csv`, `summary.md` and `quality.md`: the whole
report with the names of all tests in one file.
The checks use synthetic data and their own test accounts. They never read `backend/.env`.

The load check is started by hand against a server you name. Do not point it at a server with real users.

## Prerequisites

| Command                               | Needs                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| all                                   | Node.js 26, npm 11 or later, `npm ci` in the repository root                                               |
| `instance`                            | Docker with Compose, about 10 GB of disk, free ports 4400 and 4490                                         |
| `prepare`, `queue`, `recovery`        | the test server, its service token and storage URL                                                         |
| `recovery --interrupt kill`           | also the Docker daemon of the test server on this machine                                                  |
| `load`                                | the test server and the accounts made by `prepare`                                                         |
| `regression`                          | Docker and about 5 GB of disk; with `--mode host` Python 3.11 with `aws-jobs[dev]`, and `MONGODB_TEST_URI` |
| `client`                              | the test server, `accounts.json`, a desktop session, no installed copy of the client                       |
| `client` on Linux                     | Debian or Ubuntu with `dpkg`, `fakeroot`, `apt-get` and `sudo`; or Docker with `--container`               |
| `client-docker`                       | Docker, a desktop session (or `xvfb-run -a`), the images and the service token of the test server          |
| `usability`, `server-info`, `collect` | nothing else                                                                                               |

The first build of the images downloads several GB and is heavy on disk and memory. `--cpus 2 --memory 4g`
limits the containers of `regression` and `client --container`, but not the image builds. On WSL set
`memory=` and `processors=` in `.wslconfig` as well.

## Quick trial

`--trial` shortens every check and stores the results in `quality-results-trial/`, marked as trial data.
`collect` never mixes trial and full records.

```bash
npm ci
npm run quality -- instance up
export QUALITY_SERVER_URL=http://localhost:4400/graphql
npm run quality -- prepare --trial
npm run quality -- load --trial
npm run quality -- queue --trial
npm run quality -- recovery --trial
npm run quality -- collect --trial
```

## Full measurement

Commit the code first: the records store the commit. Run the checks one after another.

```bash
# 1. The machine of the server
npm ci
npm run quality -- instance up
npm run quality -- server-info

# 2. Data: 100 accounts, each with one completed experiment of 32 configurations
export QUALITY_SERVER_URL=http://localhost:4400/graphql
npm run quality -- prepare --sessions 100

# 3. API: levels 1, 50 and 100, three repeats of 7 minutes, more than 63 minutes in all
npm run quality -- load --server "$QUALITY_SERVER_URL" --levels 1,50,100 --runs 3 --warmup 120 --duration 300 --pause 3

# 4. Reliability
npm run quality -- queue --experiments 4 --workers 8
npm run quality -- recovery --attempts 5 --interrupt stop,kill

# 5. Existing tests, coverage, test groups, comparison with full enumeration
npm run quality -- regression

# 6. The client on every platform (see below), usability, report
npm run quality -- client
npm run quality -- client-docker
npm run quality -- usability init
npm run quality -- usability summary
npm run quality -- collect

# 7. Remove the test server with its database
npm run quality -- instance down
```

`quality-results/` is committed, so the results stay next to the code; `quality-results-trial/` is not.
A command refuses to replace an earlier full result; `--replace` allows it.

### Load generator on another machine

Better, because the generator then takes no resources from the server. On that machine:

```bash
export QUALITY_SERVER_URL=http://<server>:4400/graphql
export QUALITY_STORAGE_URL=http://<server>:4490
export QUALITY_SERVICE_TOKEN=<QUALITY_SERVICE_TOKEN from quality/.state/instance.env of the server>
npm run quality -- prepare --sessions 100
npm run quality -- load
```

### Results of several machines

Copy `quality-results/raw/` of every machine into one `quality-results/raw/` (file names do not
collide) and run `collect` there.

## Client on Windows, Linux and macOS

The check builds the package, installs it, starts it with an empty temporary profile, signs in through
the form, opens the prepared experiment, checks its ranking and uninstalls the client (`--keep` leaves it).

The address of the server becomes a part of the package. `quality/.state/accounts.json` must exist on
this machine for the same address: run `prepare --sessions 1` here with the variables above.

```bash
npm run quality -- client --server http://<server>:4400/graphql
npm run quality -- client --container   # Linux in a clean Debian container, on any Docker host
npm run quality -- client --unpacked    # start the build folder when the package cannot be made
```

`--unpacked` also skips the installation; `--note "<reason>"` puts the reason into the report. On Windows the
installer always writes to drive C, which needs about 1 GB of free space.

## Local Docker computation from the client

```bash
npm run quality -- client-docker --server http://localhost:4400/graphql
```

The client starts the compute container of the test instance (`eeg-quality-aws-jobs`; another one with
`--image`), so your own `aws-jobs` image stays untouched.

## Usability

`usability init` creates the empty form `quality-results/raw/usability/observations.csv` and the dataset
for the participants. The instructions for participants and the observer are in
[usability/instructions.uk.md](usability/instructions.uk.md) (in Ukrainian, the language of the participants).
Without observations the report says `not_run`.

## What the author saw

`npm run quality -- author-report` adds the confirmations in
[config/author-report.json](config/author-report.json): steps seen outside these checks, for example in class.
Their rows name the source and carry no numbers.

## Settings

Arguments win over environment variables, those over `quality/.state/instance.env`.

| Argument        | Variable                | Meaning                                                  |
| --------------- | ----------------------- | -------------------------------------------------------- |
| `--server`      | `QUALITY_SERVER_URL`    | GraphQL address of the test server                       |
| `--storage-url` | `QUALITY_STORAGE_URL`   | storage address as seen from this machine                |
| `--results`     | `QUALITY_RESULTS_DIR`   | results folder                                           |
| `--trial`       | `QUALITY_TRIAL=true`    | trial run                                                |
|                 | `QUALITY_SERVICE_TOKEN` | service token of the test server                         |
|                 | `QUALITY_ACCOUNTS_FILE` | accounts file, by default `quality/.state/accounts.json` |

`quality/.state/` holds the secrets and passwords of the test instance. It is ignored by git and Docker
and never copied into the results.

## How to read the results

- `pass` and `fail`: the check has a criterion. `measured`: no threshold was agreed. `not_run`: no value, the
  reason is in `notes`.
- **Errors of the API** are HTTP failures, timeouts, GraphQL errors and answers without the expected data.
- **Percentiles** use the nearest rank over the successful answers of the stable phase only; the share of
  failed requests is reported next to them.
- **Durations** come from the monotonic clock. The wall clock of WSL may jump by several seconds, so
  differences between timestamps in the history of a run are less reliable.
- **Python coverage** counts only the modules of `aws_jobs`, not the tests.
- **Access tests** are listed by name in [config/test-groups.json](config/test-groups.json). Many of them check
  the owner and the refusal at once, so the two groups overlap; `access_control` counts each test once.
  A listed test that disappears makes the group fail.

`npm run test:quality` tests the calculations of the checks themselves.
