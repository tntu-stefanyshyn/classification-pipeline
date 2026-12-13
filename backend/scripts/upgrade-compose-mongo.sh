#!/usr/bin/env bash
# Upgrades the data in the Compose volume `mongo-data` from MongoDB 7.0 to 9.0.
# mongod opens data only from the previous major version, so the data passes through 8.0:
# 7.0 (backup) -> 8.0 (feature compatibility 8.0) -> 9.0 (feature compatibility 9.0).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BACKUP_DIR="${REPO_DIR}/backend/backups/db"
CONTAINER="mongo-upgrade-$$"

cd "${REPO_DIR}"

VOLUME="$(
  docker compose config --format json \
    | node -pe 'JSON.parse(require("fs").readFileSync(0)).volumes["mongo-data"].name'
)"

if ! docker volume inspect "${VOLUME}" >/dev/null 2>&1; then
  echo "Том ${VOLUME} не знайдено: оновлювати нічого. docker compose up створить його з MongoDB 9."
  exit 0
fi

cleanup() {
  docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Starts mongod of the given image on the volume and waits until it answers; fails if it exits.
start_mongo() {
  local image="$1"
  docker run -d --name "${CONTAINER}" -v "${VOLUME}:/data/db" "${image}" >/dev/null
  for _ in $(seq 1 60); do
    if docker exec "${CONTAINER}" mongosh --quiet --eval 'db.adminCommand({ ping: 1 })' >/dev/null 2>&1; then
      return 0
    fi
    if [[ "$(docker inspect -f '{{.State.Running}}' "${CONTAINER}")" != "true" ]]; then
      echo "mongod з образу ${image} не стартував на томі ${VOLUME}:" >&2
      docker logs "${CONTAINER}" 2>&1 | grep '"s":"F"' >&2 || true
      return 1
    fi
    sleep 1
  done
  echo "mongod з образу ${image} не відповів за 60 секунд." >&2
  return 1
}

stop_mongo() {
  docker stop "${CONTAINER}" >/dev/null
  docker rm "${CONTAINER}" >/dev/null
}

feature_compatibility() {
  docker exec "${CONTAINER}" mongosh --quiet --eval \
    'db.adminCommand({ getParameter: 1, featureCompatibilityVersion: 1 }).featureCompatibilityVersion.version'
}

set_feature_compatibility() {
  docker exec "${CONTAINER}" mongosh --quiet --eval \
    "const r = db.adminCommand({ setFeatureCompatibilityVersion: '$1', confirm: true }); if (!r.ok) { printjson(r); quit(1); }"
}

echo "Зупиняю backend і mongo, щоб звільнити том ${VOLUME}"
docker compose stop backend mongo >/dev/null

if start_mongo mongo:9.0 2>/dev/null; then
  current="$(feature_compatibility)"
  if [[ "${current}" != "9.0" ]]; then
    set_feature_compatibility 9.0
  fi
  stop_mongo
  echo "Дані вже у форматі MongoDB 9.0. Запусти: docker compose up -d"
  exit 0
fi
cleanup

echo "1/3 MongoDB 7.0: бекап"
start_mongo mongo:7.0
current="$(feature_compatibility)"
if [[ "${current}" != "7.0" ]]; then
  echo "Очікувалась feature compatibility 7.0, а на томі ${current}. Онови вручну." >&2
  exit 1
fi
mkdir -p "${BACKUP_DIR}"
ARCHIVE="pre-mongo9-$(date +%Y%m%d-%H%M%S).archive.gz"
docker exec "${CONTAINER}" mongodump --archive="/tmp/${ARCHIVE}" --gzip --quiet
docker cp "${CONTAINER}:/tmp/${ARCHIVE}" "${BACKUP_DIR}/${ARCHIVE}"
echo "    бекап: ${BACKUP_DIR}/${ARCHIVE}"
stop_mongo

echo "2/3 MongoDB 8.0: feature compatibility 8.0"
start_mongo mongo:8.0
set_feature_compatibility 8.0
stop_mongo

echo "3/3 MongoDB 9.0: feature compatibility 9.0"
start_mongo mongo:9.0
set_feature_compatibility 9.0
stop_mongo

echo "Готово. Запусти: docker compose up -d"
