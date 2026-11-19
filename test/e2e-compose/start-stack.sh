#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

COMPOSE=(docker compose -f docker-compose.yml)

if [ "${E2E_COMPOSE_BASE_ONLY:-0}" != "1" ]; then
  COMPOSE+=(-f docker-compose.local-build.yml)
fi

if [ "${E2E_COMPOSE_SKIP_UP:-0}" = "1" ]; then
  echo "E2E_COMPOSE_SKIP_UP=1: se asume que el stack ya está levantado."
  exit 0
fi

BUILD_ARGS=()
if [ "${E2E_COMPOSE_BUILD:-0}" = "1" ]; then
  BUILD_ARGS+=(--build)
fi

echo "Levantando el stack E2E (ocr-worker=1) y esperando healthchecks..."
"${COMPOSE[@]}" up -d --wait --wait-timeout 300 --scale ocr-worker=1 "${BUILD_ARGS[@]}"
