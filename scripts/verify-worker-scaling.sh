#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.local-build.yml)
API_URL="${OCR_API_URL:-http://localhost:3001}"
TOKEN_URL="${KEYCLOAK_TOKEN_URL:-http://localhost:8081/realms/paperless-ocr/protocol/openid-connect/token}"
CLIENT_ID="${KEYCLOAK_CLIENT_ID:-acl-service}"
CLIENT_SECRET="${KEYCLOAK_CLIENT_SECRET:-acl-service-dev-secret}"
SCOPE="${KEYCLOAK_SCOPE:-ocr}"
JOBS="${SCALING_JOBS:-8}"
TIMEOUT_SECONDS="${SCALING_TIMEOUT_SECONDS:-60}"
KEEP_SCALE="${KEEP_SCALE:-0}"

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

cleanup() {
  if [ "$KEEP_SCALE" != "1" ]; then
    "${COMPOSE[@]}" up -d --scale ocr-worker=1 --wait >/dev/null 2>&1 || true
  fi
}

TMP_JOBS="$(mktemp)"
trap 'rm -f "$TMP_JOBS"; cleanup' EXIT

echo "Escalando ocr-worker a 2 réplicas..."
"${COMPOSE[@]}" up -d --scale ocr-worker=2 --wait --wait-timeout 300

mapfile -t WORKER_IDS < <("${COMPOSE[@]}" ps -q ocr-worker)
if [ "${#WORKER_IDS[@]}" -ne 2 ]; then
  echo "Se esperaban 2 contenedores ocr-worker y hay ${#WORKER_IDS[@]}." >&2
  exit 1
fi

for id in "${WORKER_IDS[@]}"; do
  name="$(docker inspect --format '{{.Name}}' "$id" | sed 's#^/##')"
  logs="$(docker logs "$id" 2>&1)"
  if ! printf '%s\n' "$logs" | grep -F '"service":"ocr-worker"' >/dev/null; then
    echo "${name} no emite logs con service=ocr-worker." >&2
    exit 1
  fi
  if ! printf '%s\n' "$logs" | grep -F 'with prefetch 1' >/dev/null; then
    echo "${name} no confirma prefetch 1 en sus logs." >&2
    exit 1
  fi
  echo "OK: ${name} consume ocr.jobs.queue con prefetch 1."
done

echo "Solicitando token y creando ${JOBS} jobs de prueba..."
if ! TOKEN_RESPONSE="$(curl -fsS \
  -X POST "$TOKEN_URL" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "client_id=${CLIENT_ID}" \
  --data-urlencode "client_secret=${CLIENT_SECRET}" \
  --data-urlencode "scope=${SCOPE}")"; then
  echo "No se pudo obtener token. ¿Está Keycloak healthy?" >&2
  exit 1
fi

if ! TOKEN="$(printf '%s' "$TOKEN_RESPONSE" | json_field access_token)"; then
  echo "La respuesta de Keycloak no incluye access_token." >&2
  exit 1
fi

for i in $(seq 1 "$JOBS"); do
  CORRELATION_ID="scaling-$(date +%s)-${i}-$$"
  BODY="$(printf '{"artifact_ref":"e2e/%s.pdf","external_reference":"%s","correlation_id":"%s"}' \
    "$CORRELATION_ID" "$CORRELATION_ID" "$CORRELATION_ID")"

  if ! RESPONSE="$(curl -fsS \
    -X POST "${API_URL%/}/v1/ocr/jobs" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d "$BODY")"; then
    echo "La API rechazó el job ${CORRELATION_ID}." >&2
    exit 1
  fi

  if ! JOB_ID="$(printf '%s' "$RESPONSE" | json_field job_id)"; then
    echo "La respuesta de la API no incluye job_id." >&2
    exit 1
  fi

  printf '%s\n' "$JOB_ID" >> "$TMP_JOBS"
done

echo "Esperando que ambas réplicas procesen al menos un job..."
deadline=$((SECONDS + TIMEOUT_SECONDS))
while [ "$SECONDS" -lt "$deadline" ]; do
  all_workers_seen=1

  for id in "${WORKER_IDS[@]}"; do
    name="$(docker inspect --format '{{.Name}}' "$id" | sed 's#^/##')"
    logs="$(docker logs "$id" 2>&1)"
    found_job=""

    while IFS= read -r job_id; do
      if printf '%s\n' "$logs" |
        grep -F "\"job_id\":\"${job_id}\"" |
        grep -F '"message":"Processing job ' >/dev/null; then
        found_job="$job_id"
        break
      fi
    done < "$TMP_JOBS"

    if [ -n "$found_job" ]; then
      echo "OK: ${name} procesó el job ${found_job}."
    else
      all_workers_seen=0
    fi
  done

  if [ "$all_workers_seen" -eq 1 ]; then
    echo "Escalado verificado: ambas réplicas consumieron de ocr.jobs.queue."
    exit 0
  fi

  sleep 2
done

echo "No se observó consumo en ambas réplicas dentro de ${TIMEOUT_SECONDS}s." >&2
for id in "${WORKER_IDS[@]}"; do
  name="$(docker inspect --format '{{.Name}}' "$id" | sed 's#^/##')"
  echo "--- ${name} (últimas líneas) ---" >&2
  docker logs --tail=40 "$id" >&2 || true
done
exit 1
