#!/bin/sh
set -eu

: "${CANDIDATE_IMAGE:?}"

docker pull "$CANDIDATE_IMAGE"

# The multi-stage build must ship all three process entrypoints plus the
# Scribe runner asset copied by the build (a past failure mode).
docker run --rm --entrypoint sh "$CANDIDATE_IMAGE" -c '
  node --version &&
  test -f dist/main.js &&
  test -f dist/worker/main.js &&
  test -f dist/relay/main.js &&
  test -f dist/jobs/infrastructure/ocr/scribe-runner.mjs
'

# The API boots with defaults and exposes GET /health/live. With the network
# disabled only container loopback is available, so the liveness probe runs
# inside the container via docker exec.
container=
cleanup() {
  status=$?
  trap - EXIT
  if [ -n "$container" ]; then
    if [ "$status" -ne 0 ]; then
      docker logs "$container" >&2 || true
    fi
    docker rm --force "$container" > /dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

container="$(docker run --detach --network none "$CANDIDATE_IMAGE")"

attempt=0
while [ "$attempt" -lt 30 ]; do
  if [ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]; then
    echo 'API exited before becoming live' >&2
    exit 1
  fi
  if docker exec "$container" node -e "
    fetch('http://127.0.0.1:3000/health/live')
      .then((r) => process.exit(r.status === 200 ? 0 : 1))
      .catch(() => process.exit(1));
  "; then
    echo 'OCR image started and /health/live returned 200 (network disabled)'
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 1
done

echo 'API liveness did not pass within 30 attempts' >&2
exit 1
