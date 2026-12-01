# Evidencias de la Semana 9

Carpeta de capturas reales para el PDF `entrega-semana9.pdf`. El script
`docs/build-delivery-pdf.sh` incrusta automáticamente los archivos que existan
en las carpetas de evidencia y, cuando falta uno, deja visible un placeholder
`[CAPTURA PENDIENTE: ...]`.

## Convención de nombres

```text
<tipo>/<NN>-<tema>-<detalle>.<ext>
```

- `NN`: orden de aparición en el PDF (`01`, `02`, ...).
- `tema`: repositorio o servicio (`ocr-service`, `acl-service`,
  `search-service`, `search-front-end`, `paperless-legacy`, `azure`,
  `grafana`, `loki`, `tempo`).
- `detalle`: descripción corta en minúsculas y con guiones.
- `ext`: `png`, `jpg` o `jpeg`.

No se renombran ni editan los originales de `capturas/`; las copias de esta
carpeta son las que consume el PDF.

## Carpetas y responsable sugerido

| Carpeta | Qué debe contener | Responsable sugerido |
| --- | --- | --- |
| `pipelines/` | Pipeline verde de cada uno de los 5 repositorios (vista de stages/jobs). | Jhon Rivera |
| `azure-https/` | Entorno corriendo por HTTPS con candado TLS, healthcheck productivo y contenedores del Registry. | Jhon Rivera |
| `grafana/` | Dashboard `OCR y Search - Vision general` con datos o paneles visibles. | Fabiana Lopez |
| `loki/` | Consulta LogQL en Grafana Explore con resultados y `correlation_id`/`job_id`. | Maria Hernandez |
| `tempo/` | Traza en Grafana Tempo y enlace log-traza. | Leonardo Bermudez |
| `azure-infra/` | Metadatos de Azure (NSG, IP, snapshot, NIC, grupo de recursos). No se incrustan por defecto. | Jhon Rivera |
| `descartadas/` | Capturas ambiguas o no útiles, conservadas sin editar. | — |

## Pies de figura

`captions.tsv` contiene dos columnas separadas por tabulador: ruta relativa a
`docs/evidence/` y pie de figura. El script solo incrusta las rutas listadas
allí y que además existan en disco. Para añadir una captura nueva:

1. Cópiela con la convención de nombres.
2. Añada su línea en `captions.tsv` con el pie `repo/servicio — qué demuestra`.
3. Regenere el PDF con `docs/build-delivery-pdf.sh`.

## Advertencia de datos sensibles

Las capturas de `azure-infra/` muestran el ID de suscripción de Azure y una de
ellas la IP privada `10.0.0.4`. Por eso **no** se incrustan en el PDF por
defecto. Antes de publicarlas fuera del equipo, recórtelas o difumínelas. No se
deben subir capturas con tokens, contraseñas, `DEPLOY_TOKEN`, contenido de
`.env` ni datos personales.

## Evidencia que falta

A la fecha de armado del PDF no había capturas de pipelines verdes, Grafana,
Loki ni Tempo. El PDF las deja como `[CAPTURA PENDIENTE: ...]` y el reporte
final lista el pendiente por responsable.
