#!/usr/bin/env bash
# Volcado rotado de auditoria desde la API de Loki.
#
# Consulta Loki por rango de tiempo y escribe un archivo .jsonl por ejecucion
# en prototype/observability/logs. No envia credenciales ni cabeceras de
# autenticacion: Loki escucha sin autenticacion en 127.0.0.1.
#
# Dependencias del host: curl y python3. Si falta alguna, el script falla con
# un mensaje claro.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="${LOG_DIR:-$STACK_DIR/logs}"
LOKI_URL="${LOKI_URL:-http://127.0.0.1:${LOKI_PORT:-3100}}"
KEEP="${EXPORT_LOG_KEEP:-14}"

SERVICE="${SERVICE:-}"
RANGE="${RANGE:-1h}"
LIMIT="${LIMIT:-5000}"

usage() {
  cat <<'EOF'
Uso: export-logs.sh [opciones]

Opciones:
  -s, --service NOMBRE   Servicio a exportar (por defecto todos).
  -r, --range RANGO      Rango hacia atras, formato de date: 1h, 30m, 1d (por defecto 1h).
  -l, --limit N          Maximo de lineas a pedir a Loki (por defecto 5000).
  -k, --keep N           Archivos .jsonl a conservar tras rotar (por defecto 14).
  -h, --help             Muestra esta ayuda.

Variables de entorno:
  LOKI_PORT              Puerto local de Loki (por defecto 3100).
  LOKI_URL               URL completa de Loki; tiene prioridad sobre LOKI_PORT.
  LOG_DIR                Directorio de salida (por defecto prototype/observability/logs).
  EXPORT_LOG_KEEP        Equivalente a --keep.
  SERVICE, RANGE, LIMIT  Equivalentes a las opciones correspondientes.

Ejemplos:
  export-logs.sh --service ocr-api --range 2h --limit 10000
  EXPORT_LOG_KEEP=7 export-logs.sh --range 24h
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -s | --service)
      SERVICE="${2:?Falta el valor de --service}"
      shift 2
      ;;
    -r | --range)
      RANGE="${2:?Falta el valor de --range}"
      shift 2
      ;;
    -l | --limit)
      LIMIT="${2:?Falta el valor de --limit}"
      shift 2
      ;;
    -k | --keep)
      KEEP="${2:?Falta el valor de --keep}"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Argumento desconocido: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

command -v curl >/dev/null 2>&1 || {
  echo "Error: falta curl en el host. Instalelo antes de ejecutar el volcado." >&2
  exit 1
}
command -v python3 >/dev/null 2>&1 || {
  echo "Error: falta python3 en el host. Se usa para parsear Loki y rotar archivos." >&2
  exit 1
}

if ! [[ "$LIMIT" =~ ^[0-9]+$ ]] || [[ "$LIMIT" -lt 1 ]]; then
  echo "Error: --limit debe ser un entero positivo." >&2
  exit 2
fi
if ! [[ "$KEEP" =~ ^[0-9]+$ ]] || [[ "$KEEP" -lt 1 ]]; then
  echo "Error: --keep debe ser un entero positivo." >&2
  exit 2
fi

# Normaliza atajos como 1h, 30m o 1d a una expresion que date entienda.
case "$RANGE" in
  [0-9]*s) RANGE_DESC="-${RANGE%s} seconds" ;;
  [0-9]*m) RANGE_DESC="-${RANGE%m} minutes" ;;
  [0-9]*h) RANGE_DESC="-${RANGE%h} hours" ;;
  [0-9]*d) RANGE_DESC="-${RANGE%d} days" ;;
  *) RANGE_DESC="-$RANGE" ;;
esac

if ! START_NS="$(date -u -d "$RANGE_DESC" +%s%N 2>/dev/null)"; then
  echo "Error: rango invalido '$RANGE'. Use formatos como 1h, 30m o 1d." >&2
  exit 2
fi
END_NS="$(date -u +%s%N)"

if [[ -z "$SERVICE" || "$SERVICE" == "all" || "$SERVICE" == "todos" ]]; then
  QUERY='{service=~".+"}'
else
  QUERY="{service=\"${SERVICE}\"}"
fi

mkdir -p "$LOG_DIR"
OUT_FILE="$LOG_DIR/audit-$(date -u +%Y%m%dT%H%M%S%NZ).jsonl"
TMP_FILE="$(mktemp)"
trap 'rm -f "$TMP_FILE"' EXIT

echo "Consultando Loki en $LOKI_URL (rango $RANGE, limite $LIMIT)..." >&2
if ! curl -sS -G "$LOKI_URL/loki/api/v1/query_range" \
  --data-urlencode "query=$QUERY" \
  --data-urlencode "start=$START_NS" \
  --data-urlencode "end=$END_NS" \
  --data-urlencode "limit=$LIMIT" \
  --data-urlencode "direction=backward" \
  -o "$TMP_FILE"; then
  echo "Error: fallo la consulta HTTP a Loki. Verifique que el stack este arriba y el puerto." >&2
  exit 1
fi

python3 - "$TMP_FILE" "$OUT_FILE" <<'PY'
import json
import sys

src, out = sys.argv[1], sys.argv[2]

with open(src, encoding="utf-8") as handle:
    try:
        payload = json.load(handle)
    except json.JSONDecodeError as exc:
        sys.stderr.write("Error: Loki no devolvio JSON valido: %s\n" % exc)
        sys.exit(1)

if payload.get("status") != "success":
    sys.stderr.write("Error: Loki devolvio estado no exitoso: %s\n" % payload.get("status"))
    sys.exit(1)

streams = payload.get("data", {}).get("result", [])
rows = []
for stream in streams:
    for timestamp, line in stream.get("values", []):
        rows.append((int(timestamp), line))

rows.sort(key=lambda item: item[0])

with open(out, "w", encoding="utf-8") as handle:
    for timestamp, line in rows:
        try:
            obj = json.loads(line)
            if not isinstance(obj, dict):
                raise ValueError
        except (json.JSONDecodeError, ValueError):
            obj = {"timestamp": timestamp, "message": line}
        handle.write(json.dumps(obj, ensure_ascii=False) + "\n")

print("Lineas exportadas: %d" % len(rows))
PY

echo "Archivo generado: $OUT_FILE" >&2

python3 - "$LOG_DIR" "$KEEP" <<'PY'
import os
import sys

log_dir, keep = sys.argv[1], int(sys.argv[2])

files = [
    os.path.join(log_dir, name)
    for name in os.listdir(log_dir)
    if name.startswith("audit-") and name.endswith(".jsonl")
]
# El nombre lleva timestamp UTC con ancho fijo, asi que el orden lexicografico
# descendente equivale al orden cronologico y evita empates por mtime.
files.sort(reverse=True)

removed = 0
for path in files[keep:]:
    os.remove(path)
    removed += 1

print("Rotacion: %d conservados, %d eliminados." % (min(len(files), keep), removed))
PY
