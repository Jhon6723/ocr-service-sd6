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

# Booting the API without env must fail fast with a clean config diagnostic
# (the app validates the environment before connecting to any dependency).
output="$(docker run --rm --network none "$CANDIDATE_IMAGE" 2>&1 || true)"
printf '%s\n' "$output" | grep -qiE 'config|environment|env' || {
  echo 'API did not produce the expected configuration diagnostic' >&2
  printf '%s\n' "$output" >&2
  exit 1
}

echo 'OCR image smoke passed: entrypoints present and config validation works'
