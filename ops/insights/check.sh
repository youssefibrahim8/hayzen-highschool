#!/bin/sh
set -eu
cd "$(dirname "$0")"
db="insights-check-$$"
socket="$(docker volume create)"
cleanup() {
  docker rm -f "$db" >/dev/null
  docker volume rm "$socket" >/dev/null
}
trap cleanup EXIT
docker run --rm -d --name "$db" --network none --tmpfs /var/lib/postgresql/data \
  -v "$socket:/var/run/postgresql" -v "$PWD/init.sql:/docker-entrypoint-initdb.d/init.sql:ro" \
  -e POSTGRES_DB=insights -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine \
  postgres -c listen_addresses= >/dev/null
for i in $(seq 1 30); do
  if docker exec "$db" sh -c 'test "$(cat /proc/1/comm)" = postgres && pg_isready -U collector -d insights' >/dev/null; then break; fi
  sleep 1
done
docker exec -u postgres "$db" psql -d insights -v ON_ERROR_STOP=1 -c 'grant temporary on database insights to collector'
docker run --rm --network none -v "$socket:/var/run/postgresql:ro" hayzen-insights-collector node --experimental-strip-types check.mjs
