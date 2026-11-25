#!/usr/bin/env bash
# deploy.sh — despliegue declarativo pull-based en la VM de Azure (ADR-0018).
#
# El equipo copia a la VM (via scp/rsync, sin clonar el repositorio):
#   docker-compose.prod.yml, gateway/Caddyfile, gateway/kong.yml,
#   keycloak/realm-export.json, .env y este script.
#
# Flujo:
#   1. Valida .env y autentica contra el Registry con el Deploy Token
#      read_registry (variables DEPLOY_TOKEN_USER / DEPLOY_TOKEN).
#   2. Deriva de PUBLIC_DOMAIN las URLs publicas (Keycloak, issuer JWT,
#      Paperless, search-ui) y renderiza keycloak/realm-export.prod.json
#      y gateway/kong.prod.yml (redirect URIs HTTPS y CORS restringido).
#   3. docker compose pull de las referencias declaradas y up -d --wait
#      con reconciliacion de huerfanos (las migraciones corren solas via
#      ocr-migrate en depends_on).
#   4. Guarda en deploys/ el manifiesto de digests efectivamente
#      desplegados para rollback inmediato: ./deploy.sh --rollback
#   5. Verifica salud: prototype/ci-cd/verify-stack-health.sh si existe,
#      o sondas integradas (contenedores healthy + HTTP por el borde).
#
# Uso:   ./deploy.sh [--rollback] [--skip-health]
# Env:   DEPLOY_DIR (defecto: raiz del paquete copiado, ../.. del script)
#        COMPOSE_PROJECT_NAME (defecto: capstone)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="${DEPLOY_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
COMPOSE_FILE="$DEPLOY_DIR/docker-compose.prod.yml"
ENV_FILE="$DEPLOY_DIR/.env"
PROJECT="${COMPOSE_PROJECT_NAME:-capstone}"
REGISTRY="${DEPLOY_REGISTRY:-registry.gitlab.com}"
MANIFEST_DIR="$DEPLOY_DIR/deploys"
IMAGE_VARS=(OCR_IMAGE ACL_IMAGE PAPERLESS_IMAGE SEARCH_IMAGE SEARCH_UI_IMAGE)

ROLLBACK=0
SKIP_HEALTH=0
for arg in "$@"; do
  case "$arg" in
    --rollback) ROLLBACK=1 ;;
    --skip-health) SKIP_HEALTH=1 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "argumento desconocido: $arg" >&2; exit 2 ;;
  esac
done

log() { printf '[deploy] %s\n' "$*"; }
die() { printf '[deploy] ERROR: %s\n' "$*" >&2; exit 1; }

dc() {
  docker compose --project-directory "$DEPLOY_DIR" -p "$PROJECT" \
    --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

[ -f "$ENV_FILE" ] || die "falta $ENV_FILE (copie .env.production.example y rellene los REQUERIDO)"
[ -f "$COMPOSE_FILE" ] || die "falta $COMPOSE_FILE"
command -v docker >/dev/null || die "docker no esta instalado en la VM"

env_has() { grep -qE "^$1=" "$ENV_FILE"; }
env_val() { grep -oE "^$1=.*" "$ENV_FILE" | tail -1 | cut -d= -f2-; }

PUBLIC_DOMAIN="${PUBLIC_DOMAIN:-$(env_val PUBLIC_DOMAIN)}"
[ -n "$PUBLIC_DOMAIN" ] || die "PUBLIC_DOMAIN no definido en .env ni en el entorno"

# URLs derivadas del dominio; se exportan solo si .env no las fija.
# Tambien aplican en --rollback: el manifiesto solo trae digests.
env_has KEYCLOAK_HOSTNAME        || export KEYCLOAK_HOSTNAME="https://${PUBLIC_DOMAIN}/auth"
env_has JWT_ISSUER               || export JWT_ISSUER="https://${PUBLIC_DOMAIN}/auth/realms/paperless-ocr"
env_has PAPERLESS_URL            || export PAPERLESS_URL="https://${PUBLIC_DOMAIN}"
env_has PAPERLESS_CSRF_TRUSTED_ORIGINS || export PAPERLESS_CSRF_TRUSTED_ORIGINS="https://${PUBLIC_DOMAIN}"
env_has SEARCH_UI_KEYCLOAK_URL   || export SEARCH_UI_KEYCLOAK_URL="https://${PUBLIC_DOMAIN}/auth"

# --- Render de realm-export.prod.json y kong.prod.yml ----------------
# El realm importado debe aceptar las redirect URIs HTTPS del cliente
# publico search-ui y el CORS de Kong queda restringido al dominio.
render_prod_files() {
  command -v python3 >/dev/null || die "python3 es necesario para renderizar los manifiestos de produccion"
  PUBLIC_DOMAIN="$PUBLIC_DOMAIN" DEPLOY_DIR="$DEPLOY_DIR" python3 - <<'PY'
import json, os, re, sys

deploy = os.environ["DEPLOY_DIR"]
domain = os.environ["PUBLIC_DOMAIN"].rstrip("/")

src = os.path.join(deploy, "keycloak", "realm-export.json")
dst = os.path.join(deploy, "keycloak", "realm-export.prod.json")
with open(src, encoding="utf-8") as fh:
    realm = json.load(fh)
for client in realm.get("clients", []):
    if client.get("clientId") == "search-ui":
        for uri in [f"https://{domain}/*"]:
            if uri not in client["redirectUris"]:
                client["redirectUris"].insert(0, uri)
        for origin in [f"https://{domain}"]:
            if origin not in client["webOrigins"]:
                client["webOrigins"].insert(0, origin)
with open(dst, "w", encoding="utf-8") as fh:
    json.dump(realm, fh, ensure_ascii=False, indent=2)
print(f"[deploy] render {dst} (search-ui: https://{domain}/*)")

src = os.path.join(deploy, "gateway", "kong.yml")
dst = os.path.join(deploy, "gateway", "kong.prod.yml")
out, in_origins, replaced = [], False, False
with open(src, encoding="utf-8") as fh:
    for line in fh:
        if re.match(r"^\s+origins:\s*$", line):
            in_origins = True
        elif in_origins and re.match(r'^\s+- "\*"\s*$', line):
            indent = line[: len(line) - len(line.lstrip())]
            line = f'{indent}- "https://{domain}"\n'
            in_origins, replaced = False, True
        elif not re.match(r"^\s+-\s", line):
            in_origins = False
        out.append(line)
if not replaced:
    sys.exit("[deploy] ERROR: no se encontro el origen comodin de CORS en gateway/kong.yml")
with open(dst, "w", encoding="utf-8") as fh:
    fh.writelines(out)
print(f"[deploy] render {dst} (CORS restringido a https://{domain})")
PY
}

# --- Manifiestos de digests para rollback ----------------------------
save_manifest() {
  mkdir -p "$MANIFEST_DIR"
  local ts out var ref digest
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  out="$MANIFEST_DIR/$ts.env"
  : > "$out"
  for var in "${IMAGE_VARS[@]}"; do
    ref="$(env_val "$var")"
    [ -n "$ref" ] || continue
    digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$ref" 2>/dev/null || true)"
    [ -n "$digest" ] && printf '%s=%s\n' "$var" "$digest" >> "$out"
  done
  [ -f "$MANIFEST_DIR/current.env" ] && cp "$MANIFEST_DIR/current.env" "$MANIFEST_DIR/previous.env"
  cp "$out" "$MANIFEST_DIR/current.env"
  log "manifiesto de digests en $out (rollback: deploy.sh --rollback)"
}

# --- Verificacion de salud -------------------------------------------
verify_health() {
  if [ -x "$DEPLOY_DIR/prototype/ci-cd/verify-stack-health.sh" ]; then
    exec "$DEPLOY_DIR/prototype/ci-cd/verify-stack-health.sh"
  fi
  log "verify-stack-health.sh aun no existe; usando sondas integradas"
  local cid status unhealthy=0
  for cid in $(dc ps -q); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo '?')"
    [ "$status" = healthy ] || [ "$status" = running ] || [ "$status" = exited ] || { unhealthy=1; log "contenedor $cid en estado $status"; }
  done
  [ "$unhealthy" -eq 0 ] || die "hay contenedores no saludables; revise 'docker compose -p $PROJECT ps'"
  local base="https://${PUBLIC_DOMAIN}" code
  code="$(curl -fsS -o /dev/null -w '%{http_code}' "$base/auth/realms/paperless-ocr")" \
    && [ "$code" = 200 ] || die "Keycloak no responde en $base/auth (HTTP $code)"
  code="$(curl -fsS -o /dev/null -w '%{http_code}' "$base/")" \
    && { [ "$code" = 200 ] || [ "$code" = 301 ] || [ "$code" = 302 ]; } || die "Paperless/Kong no responde en $base (HTTP $code)"
  code="$(curl -fsS -o /dev/null -w '%{http_code}' "$base/v1/health")" \
    && { [ "$code" = 200 ] || [ "$code" = 401 ]; } || die "Search API no responde en $base/v1/health (HTTP $code)"
  log "sondas OK: Keycloak 200, Paperless y Search responden por HTTPS"
}

# --- Camino de rollback ----------------------------------------------
if [ "$ROLLBACK" -eq 1 ]; then
  [ -f "$MANIFEST_DIR/previous.env" ] || die "no hay manifiesto previo en $MANIFEST_DIR/previous.env"
  cat "$ENV_FILE" "$MANIFEST_DIR/previous.env" > "$MANIFEST_DIR/.env.rollback"
  ENV_FILE="$MANIFEST_DIR/.env.rollback"
  log "rollback hacia los digests de $MANIFEST_DIR/previous.env"
  dc pull
  dc up -d --wait --remove-orphans
  cp "$MANIFEST_DIR/previous.env" "$MANIFEST_DIR/current.env"
  [ "$SKIP_HEALTH" -eq 1 ] || verify_health
  log "rollback completado"
  exit 0
fi

# --- Despliegue normal ------------------------------------------------
if env_has DEPLOY_TOKEN_USER && env_has DEPLOY_TOKEN; then
  printf '%s' "$(env_val DEPLOY_TOKEN)" | \
    docker login "$REGISTRY" --username "$(env_val DEPLOY_TOKEN_USER)" --password-stdin >/dev/null
  log "sesion en $REGISTRY con Deploy Token read_registry"
else
  log "DEPLOY_TOKEN_* no presente en .env; se asume sesion docker previa"
fi

render_prod_files

log "descargando imagenes declaradas"
dc pull

log "reconciliando contenedores (up -d --wait --remove-orphans)"
dc up -d --wait --remove-orphans

save_manifest
[ "$SKIP_HEALTH" -eq 1 ] || verify_health
log "despliegue completado en https://${PUBLIC_DOMAIN}"
