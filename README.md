# Classification Pipeline

Desktop application and backend for building and running classification experiments.

## Documentation

Start with the [documentation index](docs/index.md). Documentation is written in English only;
Ukrainian is used just for the translations shown in the app UI.

- [Setup guide](SETUP.md) - local setup for WSL/Linux, Docker computations, and S3 uploads.
- [Getting started](docs/getting-started/index.md)
- [User guide](docs/user-guide/index.md) - using the application, the dataset (CSV) format and troubleshooting.
- [Architecture](docs/architecture/overview.md) - system overview, lifecycle, data model, run execution, decisions and known limitations.
- [Experiments and computations](docs/domain/experiments.md) - statuses, validations and graph rules.
- [API](docs/api/index.md) - GraphQL and REST endpoints.
- [Continuous integration](docs/operations/ci.md) - automated checks and the Windows, macOS and Linux installer artifacts.
- [AWS Batch](docs/operations/aws-batch.md) - running computations in AWS.
- [aws-jobs](aws-jobs/README.md) - Python jobs and Docker images.

## Quick start

Use Node.js 26 and npm 11 or newer. The Node.js version is recorded in [`.nvmrc`](.nvmrc).

```bash
cp backend/.env.example backend/.env   # set JWT_SECRET, BACKEND_SERVICE_TOKEN and the S3 values
cp desktop/.env.example desktop/.env   # set the same BACKEND_SERVICE_TOKEN
docker compose up -d                   # MongoDB, backend, compute images
npm install && npm run start:desktop   # Electron runs on the host
```

See the [setup guide](SETUP.md) for details (S3 CORS, WSL2, running the backend without Docker).
The desktop starts the local computation worker and prepares its Docker image automatically.
