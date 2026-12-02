#!/usr/bin/env bash
# build-delivery-pdf.sh — ensambla entrega-semana9.pdf (Laboratorio E.9).
#
# Orden del documento:
#   1. Portada del equipo (Grupo 01).
#   2. Indice (TOC de pandoc).
#   3. docs/deployment.md.
#   4. Diagramas nuevos y previos relevantes.
#   5. Evidencias reales de docs/evidence/ con pies de figura; si falta una
#      captura, deja "[CAPTURA PENDIENTE: ...]".
#   6. docs/troubleshooting.md.
#
# Requiere Docker (imagen pandoc/latex) o pandoc + xelatex locales.
# Uso: docs/build-delivery-pdf.sh [salida.pdf]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
EVID="$ROOT/docs/evidence"
CAPTIONS="$EVID/captions.tsv"
OUT_MD="$ROOT/.delivery-semana9.md"
OUT_PDF="${1:-$ROOT/docs/entrega-semana9.pdf}"

[ -f "$ROOT/docs/deployment.md" ] || { echo "falta docs/deployment.md" >&2; exit 1; }
[ -f "$ROOT/docs/troubleshooting.md" ] || { echo "falta docs/troubleshooting.md" >&2; exit 1; }

rm -f "$OUT_MD"

add() { printf '%s\n' "$*" >> "$OUT_MD"; }
newpage() { add ""; add '\newpage'; add ""; }

add '<!-- deployment.md -->'
cat "$ROOT/docs/deployment.md" >> "$OUT_MD"
newpage

add '# Diagramas'
add ""
add '## Pipeline CI/CD y despliegue en Azure'
add ""
if [ -s "$ROOT/docs/diagrams/vigentes/cicd-azure-deployment.png" ]; then
  add '![Pipeline CI/CD multi-repositorio y despliegue inmutable en Azure](docs/diagrams/vigentes/cicd-azure-deployment.png){width=95%}'
else
  add '[CAPTURA PENDIENTE: renderizar docs/diagrams/vigentes/cicd-azure-deployment.png]'
fi
add ""
add 'Fuente PlantUML: `docs/diagrams/vigentes/cicd-azure-deployment.puml`.'
add ""
add '\newgeometry{paperwidth=841.89bp,paperheight=595.28bp,margin=2cm}'
add '\pdfpagewidth=841.89bp'
add '\pdfpageheight=595.28bp'
add '\setlength{\textwidth}{25.7cm}'
add '\setlength{\hsize}{25.7cm}'
add '\setlength{\columnwidth}{25.7cm}'
add '\subsection*{Arquitectura de observabilidad}'
add '\addcontentsline{toc}{subsection}{Arquitectura de observabilidad}'
add '\begin{figure}[H]'
add '\centering'
add '\includegraphics[width=\linewidth]{docs/diagrams/vigentes/observability-architecture.png}'
add '\caption{Logs (Loki), métricas (Prometheus) y trazas (Tempo) convergiendo en Grafana}'
add '\end{figure}'
add '\noindent Fuente PlantUML: \texttt{docs/diagrams/vigentes/observability-architecture.puml}.'
add '\restoregeometry'
add '\pdfpagewidth=595.28bp'
add '\pdfpageheight=841.89bp'
add ''
add '## Diagramas previos relevantes'
add ""
for pair in \
  "despliegue-azure-caddy-kong.png|Borde TLS con Caddy + Kong en la VM de Azure (ADR-0018)." \
  "legacy-ocr-fallback.png|Fallback del plugin ACL al parser nativo y OcrCompleted diferido."
do
  img="${pair%%|*}"
  cap="${pair#*|}"
  if [ -s "$ROOT/docs/diagrams/$img" ]; then
    add "![$cap](docs/diagrams/$img){width=100%}"
    add ""
    newpage
  fi
done

add '# Evidencias'
add ""
add 'Las capturas siguientes son reales y se copiaron sin editar desde `capturas/` a `docs/evidence/`. Los pies indican el repositorio o servicio y qué demuestra cada una.'
add ""

declare -A CAP=()
if [ -f "$CAPTIONS" ]; then
  while IFS=$'\t' read -r rel cap; do
    [ -n "${rel:-}" ] || continue
    [ "${rel#\#}" != "$rel" ] && continue
    CAP["$rel"]="$cap"
  done < "$CAPTIONS"
fi

add_image() {
  local rel="$1" cap="$2"
  if [ -s "$EVID/$rel" ]; then
    add "![$cap](docs/evidence/$rel){width=92%}"
    add ""
  else
    add "[CAPTURA PENDIENTE: $cap]"
    add ""
  fi
}

add '## Entorno en Azure por HTTPS'
add ""
found_https=0
for f in "$EVID"/azure-https/*; do
  [ -f "$f" ] || continue
  case "$f" in *.gitkeep) continue ;; esac
  rel="azure-https/$(basename "$f")"
  add_image "$rel" "${CAP[$rel]:-$(basename "$f")}"
  found_https=1
done
[ "$found_https" -eq 1 ] || add '[CAPTURA PENDIENTE: entorno corriendo por HTTPS en Azure con candado TLS]'
add ""

add '## Pipelines verdes por repositorio'
add ""
for repo in ocr-service acl-service search-service search-front-end paperless-legacy; do
  found=0
  for f in "$EVID"/pipelines/*"$repo"*; do
    [ -f "$f" ] || continue
    rel="pipelines/$(basename "$f")"
    add_image "$rel" "${CAP[$rel]:-Pipeline verde de $repo}"
    found=1
  done
  if [ "$found" -eq 0 ]; then
    add "[CAPTURA PENDIENTE: pipeline verde de $repo (stages build/test/deploy)]"
    add ""
  fi
done
add ""

add '## Dashboard de Grafana'
add ""
found=0
for f in "$EVID"/grafana/*; do
  [ -f "$f" ] || continue
  case "$f" in *.gitkeep) continue ;; esac
  rel="grafana/$(basename "$f")"
  add_image "$rel" "${CAP[$rel]:-Dashboard OCR y Search en Grafana}"
  found=1
done
[ "$found" -eq 1 ] || add '[CAPTURA PENDIENTE: dashboard "OCR y Search - Vision general" en Grafana]'
add ""

add '## Consultas en Loki'
add ""
found=0
for f in "$EVID"/loki/*; do
  [ -f "$f" ] || continue
  case "$f" in *.gitkeep) continue ;; esac
  rel="loki/$(basename "$f")"
  add_image "$rel" "${CAP[$rel]:-Consulta LogQL en Grafana Explore con Loki}"
  found=1
done
[ "$found" -eq 1 ] || add '[CAPTURA PENDIENTE: consulta LogQL en Grafana Explore (Loki) con correlation_id/job_id]'
add ""

add '## Trazas en Tempo'
add ""
found=0
for f in "$EVID"/tempo/*; do
  [ -f "$f" ] || continue
  case "$f" in *.gitkeep) continue ;; esac
  rel="tempo/$(basename "$f")"
  add_image "$rel" "${CAP[$rel]:-Traza en Grafana Tempo y enlace log-traza}"
  found=1
done
[ "$found" -eq 1 ] || add '[CAPTURA PENDIENTE: traza en Grafana Tempo y enlace log-traza]'
add ""
newpage

add '<!-- troubleshooting.md -->'
cat "$ROOT/docs/troubleshooting.md" >> "$OUT_MD"

mkdir -p "$(dirname "$OUT_PDF")"

HEADER="$ROOT/.delivery-header.tex"
cat > "$HEADER" <<'TEX'
\usepackage{float}
TEX

META="$ROOT/.delivery-meta.yaml"
cat > "$META" <<'YAML'
title: "Desarrollo de Software 6 — Laboratorio E.9 (Semana 9)"
subtitle: "Despliegue, CI/CD y observabilidad"
author:
  - "Grupo 01"
  - "Jhon Rivera Valenzuela"
  - "Fabiana Lopez Fernandez"
  - "Maria Hernandez Serrano"
  - "Leonardo Bermudez Forero"
date: "2026-11-29"
lang: es
YAML

PANDOC_ARGS=(
  --pdf-engine=xelatex
  --toc
  --toc-depth=2
  -V documentclass=report
  -V classoption=oneside
  -V lang=es
  -V papersize=a4
  -V geometry:margin=2cm
  -V fontsize=10pt
  -V toc-title="Índice"
  -V colorlinks=true
  -V linkcolor=blue
  -V urlcolor=blue
  --metadata-file=".delivery-meta.yaml"
  --include-in-header=".delivery-header.tex"
)

if command -v pandoc >/dev/null 2>&1 && command -v xelatex >/dev/null 2>&1; then
  echo "[pdf] usando pandoc + xelatex locales"
  (cd "$ROOT" && pandoc "${PANDOC_ARGS[@]}" -o "$OUT_PDF" "$OUT_MD")
elif command -v docker >/dev/null 2>&1; then
  echo "[pdf] usando Docker (pandoc/latex)"
  MD_ARG="$(basename "$OUT_MD")"
  PDF_ARG="$(realpath --relative-to="$ROOT" "$OUT_PDF")"
  docker run --rm \
    --user "$(id -u):$(id -g)" \
    -e HOME=/tmp \
    -v "$ROOT:/work" \
    -w /work \
    pandoc/latex:latest "${PANDOC_ARGS[@]}" -o "$PDF_ARG" "$MD_ARG"
else
  echo "ERROR: se requiere pandoc + xelatex o Docker con pandoc/latex" >&2
  exit 1
fi

rm -f "$OUT_MD" "$META" "$HEADER"

if [ -s "$OUT_PDF" ]; then
  echo "[pdf] generado: $OUT_PDF ($(du -h "$OUT_PDF" | cut -f1))"
else
  echo "ERROR: no se genero el PDF" >&2
  exit 1
fi
