#!/usr/bin/env bash
# Pruebas HTTP del spike de Kong Gateway (ADR-0011).
# Uso: ./test.sh
# Requiere Docker, Docker Compose, curl y Node.js (o la imagen node para generar el JWT).
set -uo pipefail

cd "$(dirname "$0")"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

BASE_URL="${BASE_URL:-http://127.0.0.1:${KONG_PROXY_PORT:-8000}}"
ADMIN_URL="${ADMIN_URL:-http://127.0.0.1:${KONG_ADMIN_PORT:-8001}}"
KONG_CONTAINER="${KONG_CONTAINER:-sd6-kong-poc-gateway}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PASS=0
FAIL=0

pass() {
  PASS=$((PASS + 1))
  printf '[PASS] %s\n' "$1"
}

fail() {
  FAIL=$((FAIL + 1))
  printf '[FAIL] %s\n' "$1"
  if [ "$#" -gt 1 ]; then
    printf '       %s\n' "$2"
  fi
}

assert_eq() {
  local description="$1"
  local expected="$2"
  local actual="$3"
  if [ "$expected" = "$actual" ]; then
    pass "$description"
  else
    fail "$description" "esperado=$expected obtenido=$actual"
  fi
}

assert_contains() {
  local file="$1"
  local needle="$2"
  local description="$3"
  if grep -qF -- "$needle" "$file"; then
    pass "$description"
  else
    fail "$description" "no se encontro en la respuesta: $needle"
  fi
}

compose() {
  docker compose "$@"
}

wait_for_admin() {
  local i
  for i in $(seq 1 60); do
    if curl -fsS "$ADMIN_URL/status" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

wait_for_upstream() {
  local upstream="$1"
  local state="$2"
  local i
  for i in $(seq 1 30); do
    if curl -sS "$ADMIN_URL/upstreams/$upstream/health" 2>/dev/null | grep -q "$state"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

printf '== Preparacion ==\n'
compose up -d --force-recreate >/dev/null
if ! wait_for_admin; then
  printf '[FAIL] Kong no respondio en %s\n' "$ADMIN_URL"
  compose logs kong
  exit 1
fi

KONG_VERSION="$(docker exec "$KONG_CONTAINER" kong version 2>/dev/null | tail -1)"
printf 'Kong: %s\n' "${KONG_VERSION:-desconocida}"
printf 'Proxy: %s\n' "$BASE_URL"
printf 'Admin: %s\n' "$ADMIN_URL"

curl -fsS "$ADMIN_URL/" -o "$TMP_DIR/admin.json"
if grep -Eq '"database"[[:space:]]*:[[:space:]]*"off"' "$TMP_DIR/admin.json"; then
  pass "Kong corre en modo DB-less (database=off)"
else
  fail "Kong corre en modo DB-less (database=off)" "la Admin API no reporta database=off"
fi

if command -v node >/dev/null 2>&1; then
  TOKEN="$(node scripts/make-test-jwt.js 2>/dev/null)"
else
  TOKEN="$(docker run --rm -v "$PWD:/work:ro" -w /work "node:${NODE_IMAGE_TAG:-22.23.5-alpine}" node scripts/make-test-jwt.js 2>/dev/null)"
fi
if [ -z "$TOKEN" ]; then
  printf '[FAIL] No se pudo generar el JWT de prueba\n'
  exit 1
fi
BAD_TOKEN="${TOKEN}x"

printf '\n== Ruteo por path ==\n'

STATUS="$(curl -sS -o "$TMP_DIR/paperless.json" -w '%{http_code}' "$BASE_URL/api/documents/?page=1")"
assert_eq "GET /api/documents llega al monolito (200)" "200" "$STATUS"
assert_contains "$TMP_DIR/paperless.json" '"service":"paperless"' "El upstream de Paperless recibio la peticion"

STATUS="$(curl -sS -o "$TMP_DIR/search.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/search?q=contrato")"
assert_eq "GET /v1/search llega al servicio de Busqueda (200)" "200" "$STATUS"
assert_contains "$TMP_DIR/search.json" '"service":"search"' "El upstream de Busqueda recibio la peticion"

STATUS="$(curl -sS -o "$TMP_DIR/suggest.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/suggest?prefix=con")"
assert_eq "GET /v1/suggest llega al servicio de Busqueda (200)" "200" "$STATUS"

STATUS="$(curl -sS -o "$TMP_DIR/health.json" -w '%{http_code}' "$BASE_URL/v1/health")"
assert_eq "GET /v1/health es publico (200)" "200" "$STATUS"

printf '\n== Correlation ID ==\n'

STATUS="$(curl -sS -D "$TMP_DIR/correlation.h" -o "$TMP_DIR/correlation.json" -w '%{http_code}' -H 'X-Correlation-ID: spike-corr-123' "$BASE_URL/api/documents/")"
assert_eq "La peticion con X-Correlation-ID responde 200" "200" "$STATUS"
RESP_CORR="$(grep -i '^x-correlation-id:' "$TMP_DIR/correlation.h" | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
assert_eq "Kong propaga el X-Correlation-ID enviado por el cliente" "spike-corr-123" "$RESP_CORR"
assert_contains "$TMP_DIR/correlation.json" '"received_correlation_id":"spike-corr-123"' "El servicio aguas abajo recibio el correlation id"

STATUS="$(curl -sS -D "$TMP_DIR/correlation-generated.h" -o "$TMP_DIR/correlation-generated.json" -w '%{http_code}' "$BASE_URL/api/documents/")"
assert_eq "La peticion sin X-Correlation-ID responde 200" "200" "$STATUS"
RESP_CORR="$(grep -i '^x-correlation-id:' "$TMP_DIR/correlation-generated.h" | tail -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//')"
if [[ "$RESP_CORR" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  pass "Kong genera un X-Correlation-ID UUID cuando falta"
else
  fail "Kong genera un X-Correlation-ID UUID cuando falta" "valor obtenido: ${RESP_CORR:-vacio}"
fi
assert_contains "$TMP_DIR/correlation-generated.json" '"received_correlation_id":"' "El servicio aguas abajo recibio el correlation id generado"

printf '\n== Validacion JWT ==\n'

STATUS="$(curl -sS -o "$TMP_DIR/jwt-none.json" -w '%{http_code}' "$BASE_URL/v1/search?q=contrato")"
assert_eq "Sin token, /v1/search responde 401" "401" "$STATUS"

STATUS="$(curl -sS -o "$TMP_DIR/jwt-invalid.json" -w '%{http_code}' -H "Authorization: Bearer $BAD_TOKEN" "$BASE_URL/v1/search?q=contrato")"
assert_eq "Con token invalido, /v1/search responde 401" "401" "$STATUS"

STATUS="$(curl -sS -o "$TMP_DIR/jwt-valid.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/search?q=contrato")"
assert_eq "Con token valido, /v1/search responde 200" "200" "$STATUS"

printf '\n== CORS ==\n'

STATUS="$(curl -sS -D "$TMP_DIR/cors.h" -o "$TMP_DIR/cors.json" -w '%{http_code}' -X OPTIONS -H 'Origin: http://localhost:3000' -H 'Access-Control-Request-Method: GET' "$BASE_URL/v1/search")"
assert_eq "El preflight OPTIONS responde 200" "200" "$STATUS"
if grep -qi '^access-control-allow-origin:[[:space:]]*\*' "$TMP_DIR/cors.h"; then
  pass "El preflight devuelve Access-Control-Allow-Origin"
else
  fail "El preflight devuelve Access-Control-Allow-Origin" "cabecera ausente"
fi

printf '\n== Limite de tamano ==\n'

dd if=/dev/zero of="$TMP_DIR/big.bin" bs=1M count=11 status=none
STATUS="$(curl -sS -o "$TMP_DIR/size.json" -w '%{http_code}' -H 'Expect:' -H 'Content-Type: application/octet-stream' --data-binary @"$TMP_DIR/big.bin" "$BASE_URL/api/documents/")"
assert_eq "Un body de 11 MiB supera el limite de 10 MiB (413)" "413" "$STATUS"
assert_contains "$TMP_DIR/size.json" 'Request size limit exceeded' "El rechazo proviene de request-size-limiting"

printf '\n== Health checks activos ==\n'

compose stop search-mock >/dev/null
if wait_for_upstream search-upstream UNHEALTHY; then
  pass "Kong marca search-upstream como UNHEALTHY al detener el mock"
else
  fail "Kong marca search-upstream como UNHEALTHY al detener el mock" "no se observo el estado en 30 s"
fi
STATUS="$(curl -sS -o "$TMP_DIR/search-down.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/search?q=contrato")"
assert_eq "Con el upstream caido, /v1/search responde 503" "503" "$STATUS"

compose start search-mock >/dev/null
if wait_for_upstream search-upstream HEALTHY; then
  pass "Kong recupera search-upstream como HEALTHY al reiniciar el mock"
else
  fail "Kong recupera search-upstream como HEALTHY al reiniciar el mock" "no se observo el estado en 30 s"
fi

printf '\n== Health checks pasivos ==\n'

curl -sS -X PUT "$ADMIN_URL/upstreams/paperless-upstream/targets/paperless-mock:8080/healthy" >/dev/null 2>&1 || true
curl -sS "$BASE_URL/control/fail?count=2" -o /dev/null
STATUS_1="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/api/documents/")"
STATUS_2="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/api/documents/")"
assert_eq "El mock forzado responde 503 (fallo 1)" "503" "$STATUS_1"
assert_eq "El mock forzado responde 503 (fallo 2)" "503" "$STATUS_2"

if wait_for_upstream paperless-upstream UNHEALTHY; then
  pass "El health check pasivo marca paperless-upstream como UNHEALTHY"
else
  fail "El health check pasivo marca paperless-upstream como UNHEALTHY" "no se observo el estado en 30 s"
fi
STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/api/documents/")"
assert_eq "Con el upstream marcado por el circuito, /api/documents responde 503" "503" "$STATUS"

curl -sS -X PUT "$ADMIN_URL/upstreams/paperless-upstream/targets/paperless-mock:8080/healthy" >/dev/null 2>&1 || true
if wait_for_upstream paperless-upstream HEALTHY; then
  pass "El target se puede marcar HEALTHY de nuevo desde la Admin API"
else
  fail "El target se puede marcar HEALTHY de nuevo desde la Admin API" "no se observo el estado en 30 s"
fi

printf '\n== Rate limiting ==\n'

GOT_429=0
for _i in $(seq 1 30); do
  STATUS="$(curl -sS -o "$TMP_DIR/rate.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/search?q=contrato")"
  if [ "$STATUS" = "429" ]; then
    GOT_429=1
    break
  fi
done
assert_eq "El limite de 10 req/min devuelve 429 al superarse" "1" "$GOT_429"
assert_contains "$TMP_DIR/rate.json" 'API rate limit exceeded' "El 429 proviene de rate-limiting"

printf '\nResumen: %d correctas, %d fallidas\n' "$PASS" "$FAIL"
printf 'Kong sigue en ejecucion. Detener con: docker compose down\n'

if [ "$FAIL" -ne 0 ]; then
  exit 1
fi
