#!/usr/bin/env bash
set -euo pipefail

API_URL="${OCR_API_URL:-http://localhost:3001}"
TOKEN_URL="${KEYCLOAK_TOKEN_URL:-http://localhost:8081/realms/paperless-ocr/protocol/openid-connect/token}"
CLIENT_ID="${KEYCLOAK_CLIENT_ID:-acl-service}"
CLIENT_SECRET="${KEYCLOAK_CLIENT_SECRET:-acl-service-dev-secret}"
SCOPE="${KEYCLOAK_SCOPE:-ocr}"
TIMEOUT_SECONDS="${VERIFY_LOGS_TIMEOUT_SECONDS:-60}"
CORRELATION_ID="${CORRELATION_ID:-verify-$(date +%s)-$$}"

json_field() {
  local field="$1"

  node -e '
    let data = "";
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      try {
        const value = JSON.parse(data)[process.argv[1]];
        if (value === undefined || value === null) {
          process.exit(1);
        }
        process.stdout.write(String(value));
      } catch {
        process.exit(1);
      }
    });
  ' "$field"
}

echo "Requesting an OCR token from ${TOKEN_URL}..."
if ! TOKEN_RESPONSE="$(curl -fsS \
  -X POST "$TOKEN_URL" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "client_id=${CLIENT_ID}" \
  --data-urlencode "client_secret=${CLIENT_SECRET}" \
  --data-urlencode "scope=${SCOPE}")"; then
  echo "Could not obtain a token. Is the stack running and Keycloak healthy?" >&2
  exit 1
fi

if ! TOKEN="$(printf '%s' "$TOKEN_RESPONSE" | json_field access_token)"; then
  echo "Token response did not include access_token." >&2
  exit 1
fi

BODY="$(printf '{"artifact_ref":"verify/%s.pdf","external_reference":"verify-logs"}' "$CORRELATION_ID")"

echo "Creating an OCR job with x-correlation-id=${CORRELATION_ID}..."
if ! RESPONSE="$(curl -fsS \
  -X POST "${API_URL%/}/v1/ocr/jobs" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -H "x-correlation-id: ${CORRELATION_ID}" \
  -d "$BODY")"; then
  echo "The OCR API rejected the job creation request." >&2
  exit 1
fi

if ! JOB_ID="$(printf '%s' "$RESPONSE" | json_field job_id)"; then
  echo "The OCR API response did not include job_id." >&2
  exit 1
fi

echo "Job ${JOB_ID} created; waiting for correlated API, relay and worker logs..."
deadline=$((SECONDS + TIMEOUT_SECONDS))
api_ok=0
relay_ok=0
worker_ok=0

has_correlated_log() {
  local service="$1"

  printf '%s\n' "$LOGS" |
    grep -F "\"correlation_id\":\"${CORRELATION_ID}\"" |
    grep -F "\"job_id\":\"${JOB_ID}\"" |
    grep -F "\"service\":\"${service}\"" >/dev/null
}

while [ "$SECONDS" -lt "$deadline" ]; do
  LOGS="$(docker compose logs --no-color ocr-api ocr-relay ocr-worker 2>/dev/null || true)"

  if [ "$api_ok" -eq 0 ] && has_correlated_log ocr-api; then
    api_ok=1
  fi

  if [ "$relay_ok" -eq 0 ] && has_correlated_log ocr-relay; then
    relay_ok=1
  fi

  if [ "$worker_ok" -eq 0 ] && has_correlated_log ocr-worker; then
    worker_ok=1
  fi

  if [ "$api_ok" -eq 1 ] && [ "$relay_ok" -eq 1 ] && [ "$worker_ok" -eq 1 ]; then
    echo "OK: correlation_id=${CORRELATION_ID} job_id=${JOB_ID}"
    echo "Found the same correlation_id and job_id in ocr-api, ocr-relay and ocr-worker."
    exit 0
  fi

  sleep 1
done

echo "Timed out after ${TIMEOUT_SECONDS}s. Missing correlated logs: api=${api_ok} relay=${relay_ok} worker=${worker_ok}" >&2
echo "Last logs:" >&2
docker compose logs --no-color --tail=50 ocr-api ocr-relay ocr-worker >&2 || true
exit 1
