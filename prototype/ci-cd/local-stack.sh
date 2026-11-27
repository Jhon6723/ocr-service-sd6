#!/usr/bin/env bash
# local-stack.sh — arranque y parada simetrica del entorno local multi-repositorio.
#
# Orquesta en el orden exigido por la red compartida capstone-network:
#   Subida (up):
#     1. ocr-service (docker-compose.yml + docker-compose.override.yml) -> crea
#        capstone-network, levanta OCR, ACL, Paperless-ngx, paperless-ocr-events,
#        Kong, Keycloak, MinIO y search-ui.
#     2. ../search-service (docker-compose.yml + docker-compose.capstone.yml) ->
#        une elasticsearch, search-api y search-indexer a capstone-network.
#     3. prototype/observability (opcional con --with-observability).
#     4. Ejecuta prototype/ci-cd/verify-stack-health.sh (salvo --skip-verify).
#
#   Bajada (down):
#     Orden inverso estricto (observabilidad -> search-service -> ocr-service con
#     --remove-orphans) para no dejar contenedores huerfanos ni endpoints colgados
#     en capstone-network.
#
# Uso:
#   prototype/ci-cd/local-stack.sh up   [--build|--no-build] [--with-observability] [--skip-search] [--skip-verify]
#   prototype/ci-cd/local-stack.sh down [--volumes]
#   prototype/ci-cd/local-stack.sh status

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OCR_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
SEARCH_DIR="${SEARCH_SERVICE_DIR:-$(cd "$OCR_DIR/.." && pwd)/search-service}"
OBS_COMPOSE="$OCR_DIR/prototype/observability/docker-compose.yml"

ACTION="${1:-}"
[ -n "$ACTION" ] && shift || true

BUILD_FLAG=""
WITH_OBS=0
SKIP_SEARCH=0
SKIP_VERIFY=0
REMOVE_VOLUMES=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --build) BUILD_FLAG="--build" ;;
    --no-build) BUILD_FLAG="--no-build" ;;
    --with-observability) WITH_OBS=1 ;;
    --skip-search) SKIP_SEARCH=1 ;;
    --skip-verify) SKIP_VERIFY=1 ;;
    --volumes|-v) REMOVE_VOLUMES=1 ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "[local-stack] opcion desconocida: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { printf '[local-stack] %s\n' "$*"; }

case "$ACTION" in
  up)
    if [ ! -f "$OCR_DIR/.env" ]; then
      cp "$OCR_DIR/.env.example" "$OCR_DIR/.env"
      log "creado $OCR_DIR/.env desde .env.example"
    fi

    ocr_args=(up -d --wait --remove-orphans)
    [ -n "$BUILD_FLAG" ] && ocr_args+=("$BUILD_FLAG")
    log "1/3 levantando ocr-service (+ docker-compose.override.yml)..."
    (cd "$OCR_DIR" && docker compose "${ocr_args[@]}")

    if [ "$SKIP_SEARCH" -eq 0 ]; then
      if [ ! -d "$SEARCH_DIR" ]; then
        echo "[local-stack] ERROR: no existe $SEARCH_DIR (use --skip-search para omitirlo)" >&2
        exit 1
      fi
      search_args=(-f docker-compose.yml -f docker-compose.capstone.yml up -d --wait)
      [ -n "$BUILD_FLAG" ] && search_args+=("$BUILD_FLAG")
      search_args+=(elasticsearch search-api search-indexer)
      log "2/3 levantando search-service en capstone-network..."
      (cd "$SEARCH_DIR" && docker compose "${search_args[@]}")
    else
      log "2/3 omitiendo search-service (--skip-search)"
    fi

    if [ "$WITH_OBS" -eq 1 ]; then
      log "3/3 levantando stack de observabilidad..."
      (cd "$OCR_DIR" && docker compose -f "$OBS_COMPOSE" up -d --wait)
    else
      log "3/3 observabilidad no solicitada (pase --with-observability para incluirla)"
    fi

    if [ "$SKIP_VERIFY" -eq 0 ]; then
      verify_args=(--mode local)
      [ "$SKIP_SEARCH" -eq 1 ] && verify_args+=(--skip-search)
      [ "$WITH_OBS" -eq 1 ] && verify_args+=(--require-observability)
      "$SCRIPT_DIR/verify-stack-health.sh" "${verify_args[@]}"
    fi
    ;;

  down)
    down_extra=()
    [ "$REMOVE_VOLUMES" -eq 1 ] && down_extra+=(-v)

    if [ -f "$OBS_COMPOSE" ]; then
      log "1/3 deteniendo observabilidad (si esta activa)..."
      (cd "$OCR_DIR" && docker compose -f "$OBS_COMPOSE" down --remove-orphans "${down_extra[@]}" 2>/dev/null || true)
    fi

    if [ -d "$SEARCH_DIR" ] && [ -f "$SEARCH_DIR/docker-compose.capstone.yml" ]; then
      log "2/3 deteniendo search-service..."
      (cd "$SEARCH_DIR" && docker compose -f docker-compose.yml -f docker-compose.capstone.yml down --remove-orphans "${down_extra[@]}" 2>/dev/null || true)
    fi

    log "3/3 deteniendo ocr-service y liberando capstone-network..."
    (cd "$OCR_DIR" && docker compose down --remove-orphans "${down_extra[@]}")
    log "entorno local detenido sin contenedores huerfanos"
    ;;

  status)
    log "=== ocr-service ==="
    (cd "$OCR_DIR" && docker compose ps)
    if [ -d "$SEARCH_DIR" ]; then
      log "=== search-service ==="
      (cd "$SEARCH_DIR" && docker compose -f docker-compose.yml -f docker-compose.capstone.yml ps)
    fi
    if [ -f "$OBS_COMPOSE" ]; then
      log "=== observability ==="
      (cd "$OCR_DIR" && docker compose -f "$OBS_COMPOSE" ps)
    fi
    ;;

  *)
    sed -n '2,23p' "$0" >&2
    exit 2
    ;;
esac
