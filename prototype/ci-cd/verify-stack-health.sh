#!/usr/bin/env bash
# verify-stack-health.sh — verificacion determinista de salud del stack integrado.
#
# Comprueba:
#   1. Estado de contenedores Docker (running + healthy cuando tienen sonda, y
#      codigo de salida 0 en contenedores one-shot de migracion/inicializacion).
#   2. Sondas HTTP de liveness y readiness de Keycloak, OCR API, ACL, Kong,
#      Paperless-ngx, Search API y Search UI.
#
# Modos:
#   --mode auto   (defecto) usa prod si PUBLIC_DOMAIN esta definido (entorno o
#                 $DEPLOY_DIR/.env) y existe el proyecto productivo activo; de lo
#                 contrario verifica el entorno local de desarrollo.
#   --mode local  verifica el stack local (ocr-service + search-service opcional).
#   --mode prod   verifica el despliegue productivo de la VM (ADR-0018).
#
# Opciones adicionales:
#   --skip-search            omite Search API / Elasticsearch en modo local
#   --require-observability  exige que el stack de prototype/observability este sano
#   --timeout <segundos>     presupuesto maximo de espera por sonda HTTP (defecto: 45)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="${DEPLOY_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
SEARCH_DIR="${SEARCH_SERVICE_DIR:-$(cd "$ROOT_DIR/.." && pwd)/search-service}"
OBS_COMPOSE="$ROOT_DIR/prototype/observability/docker-compose.yml"

MODE="auto"
SKIP_SEARCH=0
REQUIRE_OBS=0
TIMEOUT_S=45

while [ "$#" -gt 0 ]; do
  case "$1" in
    --mode)
      [ "$#" -ge 2 ] || { echo "falta valor para --mode" >&2; exit 2; }
      MODE="$2"
      shift 2
      ;;
    --mode=*)
      MODE="${1#--mode=}"
      shift
      ;;
    --skip-search)
      SKIP_SEARCH=1
      shift
      ;;
    --require-observability)
      REQUIRE_OBS=1
      shift
      ;;
    --timeout)
      [ "$#" -ge 2 ] || { echo "falta valor para --timeout" >&2; exit 2; }
      TIMEOUT_S="$2"
      shift 2
      ;;
    --timeout=*)
      TIMEOUT_S="${1#--timeout=}"
      shift
      ;;
    -h|--help)
      sed -n '2,21p' "$0"
      exit 0
      ;;
    *)
      echo "[health] argumento desconocido: $1" >&2
      exit 2
      ;;
  esac
done

FAILURES=0

pass() { printf '[health] OK   %s\n' "$*"; }
fail() { printf '[health] FAIL %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
info() { printf '[health] INFO %s\n' "$*"; }

env_file_val() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  grep -oE "^${key}=.*" "$file" | tail -1 | cut -d= -f2- || true
}

resolve_mode() {
  if [ "$MODE" = "local" ] || [ "$MODE" = "prod" ]; then
    printf '%s' "$MODE"
    return
  fi
  if [ "$MODE" != "auto" ]; then
    echo "[health] modo invalido: $MODE (use auto, local o prod)" >&2
    exit 2
  fi

  local domain="${PUBLIC_DOMAIN:-$(env_file_val "$ROOT_DIR/.env" PUBLIC_DOMAIN)}"
  local prod_project="${COMPOSE_PROJECT_NAME:-capstone}"
  if [ -n "$domain" ] && [ -f "$ROOT_DIR/docker-compose.prod.yml" ]; then
    if [ -n "$(docker compose --project-directory "$ROOT_DIR" -p "$prod_project" --env-file "$ROOT_DIR/.env" -f "$ROOT_DIR/docker-compose.prod.yml" ps -q 2>/dev/null || true)" ]; then
      printf 'prod'
      return
    fi
  fi
  printf 'local'
}

check_container_id() {
  local label="$1" cid="$2" kind="${3:-long}"
  if [ -z "$cid" ]; then
    fail "contenedor $label no encontrado"
    return
  fi

  local state
  state="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.State.ExitCode}}' "$cid" 2>/dev/null || echo 'missing|none|1')"
  local status="${state%%|*}"
  local rest="${state#*|}"
  local health="${rest%%|*}"
  local exit_code="${rest#*|}"

  if [ "$kind" = "oneshot" ]; then
    if [ "$status" = "exited" ] && [ "$exit_code" = "0" ]; then
      pass "job inicializador $label finalizo con codigo 0"
    else
      fail "job inicializador $label en estado status=$status exit=$exit_code"
    fi
    return
  fi

  if [ "$status" != "running" ]; then
    fail "servicio $label no esta corriendo (status=$status)"
    return
  fi

  if [ "$health" != "none" ] && [ "$health" != "healthy" ]; then
    fail "servicio $label no esta saludable (health=$health)"
    return
  fi

  pass "contenedor $label activo (${health})"
}

probe_http() {
  local label="$1" url="$2" allowed_codes="$3" expected_substr="${4:-}"
  local deadline=$((SECONDS + TIMEOUT_S))
  local last_code="000" body_file
  body_file="$(mktemp)"

  while [ "$SECONDS" -le "$deadline" ]; do
    last_code="$(curl -sS -o "$body_file" -w '%{http_code}' --max-time 5 "$url" 2>/dev/null || echo '000')"
    case ",$allowed_codes," in
      *,"$last_code",*)
        if [ -z "$expected_substr" ] || grep -Fq "$expected_substr" "$body_file"; then
          rm -f "$body_file"
          pass "$label -> HTTP $last_code ($url)"
          return
        fi
        ;;
    esac
    sleep 3
  done

  rm -f "$body_file"
  fail "$label fallo tras ${TIMEOUT_S}s en $url (ultimo HTTP $last_code, esperado: $allowed_codes)"
}

probe_node_in_container() {
  local label="$1" cid="$2" url="$3" expected_substr="$4"
  if [ -z "$cid" ]; then
    fail "$label no ejecutable: contenedor ausente"
    return
  fi

  local deadline=$((SECONDS + TIMEOUT_S))
  while [ "$SECONDS" -le "$deadline" ]; do
    if docker exec "$cid" node -e "
      fetch('$url', { signal: AbortSignal.timeout(3000) })
        .then(async (r) => {
          const text = await r.text();
          if (r.status === 200 && text.includes('$expected_substr')) process.exit(0);
          process.exit(1);
        })
        .catch(() => process.exit(1));
    " >/dev/null 2>&1; then
      pass "$label -> HTTP 200 interno ($url)"
      return
    fi
    sleep 2
  done

  fail "$label no respondio 200 con '$expected_substr' en $url dentro del contenedor"
}

ACTIVE_MODE="$(resolve_mode)"
info "modo seleccionado: $ACTIVE_MODE"

if [ "$ACTIVE_MODE" = "prod" ]; then
  ENV_FILE="$ROOT_DIR/.env"
  PROD_PROJECT="${COMPOSE_PROJECT_NAME:-capstone}"
  PROD_COMPOSE="$ROOT_DIR/docker-compose.prod.yml"
  PUBLIC_DOMAIN="${PUBLIC_DOMAIN:-$(env_file_val "$ENV_FILE" PUBLIC_DOMAIN)}"
  if [ -z "$PUBLIC_DOMAIN" ]; then
    fail "PUBLIC_DOMAIN no definido para verificacion prod"
    exit 1
  fi

  # Las URLs derivadas son variables obligatorias (:?) del compose prod y no
  # estan en .env: deploy.sh las exporta al ejecutar este script via exec, pero
  # una corrida manual debe derivarlas igual para que `docker compose ps` pueda
  # interpolar el archivo.
  : "${KEYCLOAK_HOSTNAME:=https://${PUBLIC_DOMAIN}/auth}"
  : "${JWT_ISSUER:=https://${PUBLIC_DOMAIN}/auth/realms/paperless-ocr}"
  : "${PAPERLESS_URL:=https://${PUBLIC_DOMAIN}}"
  : "${PAPERLESS_CSRF_TRUSTED_ORIGINS:=https://${PUBLIC_DOMAIN}}"
  : "${SEARCH_UI_KEYCLOAK_URL:=https://${PUBLIC_DOMAIN}/auth}"
  export KEYCLOAK_HOSTNAME JWT_ISSUER PAPERLESS_URL \
         PAPERLESS_CSRF_TRUSTED_ORIGINS SEARCH_UI_KEYCLOAK_URL

  dc_prod() {
    docker compose --project-directory "$ROOT_DIR" -p "$PROD_PROJECT" \
      --env-file "$ENV_FILE" -f "$PROD_COMPOSE" "$@"
  }

  for svc in caddy postgres rabbitmq keycloak minio ocr-api ocr-relay ocr-worker acl \
             paperless-db paperless-broker paperless-webserver paperless-ocr-events \
             kong elasticsearch search-api search-indexer search-ui; do
    cid="$(dc_prod ps -a -q "$svc" 2>/dev/null | head -1 || true)"
    check_container_id "prod/$svc" "$cid" "long"
  done

  for oneshot in ocr-migrate minio-init; do
    cid="$(dc_prod ps -a -q "$oneshot" 2>/dev/null | head -1 || true)"
    [ -n "$cid" ] && check_container_id "prod/$oneshot" "$cid" "oneshot"
  done

  ocr_cid="$(dc_prod ps -q ocr-api 2>/dev/null | head -1 || true)"
  acl_cid="$(dc_prod ps -q acl 2>/dev/null | head -1 || true)"
  probe_node_in_container "OCR API liveness" "$ocr_cid" "http://127.0.0.1:3001/health/live" '"status":"ok"'
  probe_node_in_container "OCR API readiness" "$ocr_cid" "http://127.0.0.1:3001/health/ready" '"status":"ok"'
  probe_node_in_container "ACL liveness" "$acl_cid" "http://127.0.0.1:3000/health/live" '"status":"up"'
  probe_node_in_container "ACL readiness" "$acl_cid" "http://127.0.0.1:3000/health/ready" '"status":"up"'

  BASE_URL="https://${PUBLIC_DOMAIN}"
  KONG_ADMIN_PORT="${KONG_ADMIN_PORT:-$(env_file_val "$ENV_FILE" KONG_ADMIN_PORT)}"
  KONG_ADMIN_PORT="${KONG_ADMIN_PORT:-8003}"

  probe_http "Kong Admin status" "http://127.0.0.1:${KONG_ADMIN_PORT}/status" "200"
  probe_http "Keycloak realm OIDC" "${BASE_URL}/auth/realms/paperless-ocr" "200" '"realm":"paperless-ocr"'
  probe_http "Paperless-ngx via Caddy+Kong" "${BASE_URL}/" "200,301,302"
  # Kong rate-limita /v1/*: se acepta 429 como evidencia de ruta activa; la salud real la cubren los healthchecks de contenedor.
  probe_http "Search API liveness via Caddy+Kong" "${BASE_URL}/v1/health" "200,429"
  probe_http "Search API readiness via Caddy+Kong" "${BASE_URL}/v1/health/ready" "200,429"
  probe_http "Search UI via Caddy+Kong" "${BASE_URL}/search-ui" "200,307,308"
else
  dc_local() {
    docker compose --project-directory "$ROOT_DIR" "$@"
  }

  for svc in postgres rabbitmq keycloak minio ocr-api ocr-relay ocr-worker acl \
             paperless-db paperless-broker paperless-webserver paperless-ocr-events \
             kong search-ui; do
    cid="$(dc_local ps -a -q "$svc" 2>/dev/null | head -1 || true)"
    check_container_id "ocr/$svc" "$cid" "long"
  done

  for oneshot in ocr-migrate minio-init; do
    cid="$(dc_local ps -a -q "$oneshot" 2>/dev/null | head -1 || true)"
    [ -n "$cid" ] && check_container_id "ocr/$oneshot" "$cid" "oneshot"
  done

  KONG_PROXY_PORT="${KONG_PROXY_PORT:-$(env_file_val "$ROOT_DIR/.env" KONG_PROXY_PORT)}"
  KONG_PROXY_PORT="${KONG_PROXY_PORT:-8000}"
  KONG_ADMIN_PORT="${KONG_ADMIN_PORT:-$(env_file_val "$ROOT_DIR/.env" KONG_ADMIN_PORT)}"
  KONG_ADMIN_PORT="${KONG_ADMIN_PORT:-8003}"
  OCR_API_PORT="${OCR_API_PORT:-$(env_file_val "$ROOT_DIR/.env" OCR_API_PORT)}"
  OCR_API_PORT="${OCR_API_PORT:-3001}"

  acl_cid="$(dc_local ps -q acl 2>/dev/null | head -1 || true)"

  probe_http "Keycloak realm OIDC" "http://127.0.0.1:8081/realms/paperless-ocr" "200" '"realm":"paperless-ocr"'
  probe_http "OCR API liveness" "http://127.0.0.1:${OCR_API_PORT}/health/live" "200" '"status":"ok"'
  probe_http "OCR API readiness" "http://127.0.0.1:${OCR_API_PORT}/health/ready" "200" '"status":"ok"'
  probe_node_in_container "ACL liveness" "$acl_cid" "http://127.0.0.1:3000/health/live" '"status":"up"'
  probe_node_in_container "ACL readiness" "$acl_cid" "http://127.0.0.1:3000/health/ready" '"status":"up"'
  probe_http "Kong Admin status" "http://127.0.0.1:${KONG_ADMIN_PORT}/status" "200"
  probe_http "Paperless-ngx via Kong" "http://127.0.0.1:${KONG_PROXY_PORT}/" "200,301,302"
  probe_http "Search UI via Kong" "http://127.0.0.1:${KONG_PROXY_PORT}/search-ui" "200,307,308"

  if [ "$SKIP_SEARCH" -eq 0 ]; then
    for cname in sd6-search-es sd6-search-api sd6-search-indexer; do
      cid="$(docker ps -a -q --filter "name=^/${cname}$" 2>/dev/null | head -1 || true)"
      check_container_id "search/$cname" "$cid" "long"
    done
    search_api_cid="$(docker ps -q --filter "name=^/sd6-search-api$" 2>/dev/null | head -1 || true)"
    probe_node_in_container "Search API liveness" "$search_api_cid" "http://127.0.0.1:3000/v1/health" '"status":"ok"'
    probe_node_in_container "Search API readiness" "$search_api_cid" "http://127.0.0.1:3000/v1/health/ready" '"status":"ok"'
    # Kong rate-limita /v1/* a 10 req/min: un 429 tambien prueba que la ruta resuelve (el upstream caido daria 503).
    probe_http "Kong enruta /v1/* hacia Search API" "http://127.0.0.1:${KONG_PROXY_PORT}/v1/health" "200,429"
  fi
fi

OBS_RUNNING="$(docker compose -f "$OBS_COMPOSE" ps -q 2>/dev/null | head -1 || true)"
if [ "$REQUIRE_OBS" -eq 1 ] || [ -n "$OBS_RUNNING" ]; then
  for svc in loki promtail prometheus tempo grafana cadvisor node-exporter; do
    cid="$(docker compose -f "$OBS_COMPOSE" ps -a -q "$svc" 2>/dev/null | head -1 || true)"
    check_container_id "observability/$svc" "$cid" "long"
  done
  init_cid="$(docker compose -f "$OBS_COMPOSE" ps -a -q permissions-init 2>/dev/null | head -1 || true)"
  [ -n "$init_cid" ] && check_container_id "observability/permissions-init" "$init_cid" "oneshot"
fi

if [ "$FAILURES" -gt 0 ]; then
  printf '[health] RESULTADO: DEGRADADO (%d chequeos fallidos)\n' "$FAILURES" >&2
  exit 1
fi

info "RESULTADO: TODOS LOS CHEQUEOS PASARON"
