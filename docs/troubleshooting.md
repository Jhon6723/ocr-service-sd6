# Troubleshooting: diagnóstico de fallos con la pila de observabilidad

Laboratorio E.9 (Actividades 2 y 3), issue ocr-service#65. Este documento
recoge simulaciones controladas de fallo sobre el entorno instrumentado, su
diagnóstico exclusivo a través de Grafana (métricas), Loki (logs) y Tempo
(trazas), y dos post-mortem de integración ya resueltos por el equipo. Cada
caso sigue la misma estructura: síntoma, simulación, detección en el
dashboard, consulta exacta, causa raíz, acción correctiva y medida preventiva.

Nota sobre evidencias: los archivos de logs/ adjuntos son muestras
representativas anonimizadas, reconstruidas a partir de los formatos reales
de log del código de cada servicio. Las capturas de pantalla de Grafana se
adjuntan al ejecutar cada simulación en el entorno instrumentado; el registro
de ejecución de la última sección indica qué capturar y con qué consulta.

## Herramientas y convenciones de diagnóstico

| Recurso | Ubicación | Uso en este documento |
| --- | --- | --- |
| Dashboard OCR y Search - Vision general (uid ocr-search-overview) | Grafana, http://127.0.0.1:3030 | Paneles de traffico, latencia, colas RabbitMQ, logs y salud de targets |
| Grafana Explore - datasource Loki | http://127.0.0.1:3100 | Consultas LogQL por service, correlation_id, job_id y trace_id |
| Grafana Explore - datasource Tempo | Solo en capstone-network | Trazas OTLP enlazadas desde los logs por trace_id |
| Prometheus | http://127.0.0.1:9090 | Consultas PromQL sobre metricas de aplicacion y de RabbitMQ |
| export-logs.sh | prototype/observability/scripts/export-logs.sh | Volcado JSONL de auditoria desde Loki hacia prototype/observability/logs/ |

Convenciones que el diagnóstico da por sabidas:

- correlation_id, job_id y trace_id son structured metadata en Loki, no
  labels del indice: se filtran con pipe (| correlation_id="..."), no con
  {correlation_id=...}.
- El label service tiene nombres distintos por dominio: acl-service en logs
  frente a acl en cAdvisor; search-indexer.* cubre las variantes del
  indexador. La tabla completa esta en prototype/observability/README.md.
- Cada linea de log JSON de los servicios NestJS lleva timestamp, level,
  service, correlation_id, job_id, trace_id y span_id; el campo derivado
  trace_id enlaza la linea con su traza en Tempo (Ver traza) y el
  recorrido inverso esta configurado con tracesToLogsV2.
- Las metricas de aplicacion usadas en las consultas son
  http_requests_total, http_request_duration_seconds, acl_parse_results_total,
  ocr_job_transitions_total, search_indexing_events_total,
  search_indexing_retries_total y las de cola rabbitmq_queue_messages*.

## Escenario 1: caida del worker OCR y degradacion controlada al legado

### Sintoma

La ingesta de un documento tarda mas de dos minutos y termina procesada por
el parser nativo de Paperless-ngx (Tesseract) en lugar del OCR remoto. El
documento no se pierde, pero el camino de ejecucion cambio silenciosamente
para el usuario: la ACL agoto su presupuesto de 120 s (ACL_TIMEOUT_MS)
esperando un job que nadie procesaba y respondio 504 OCR_TIMEOUT.

### Simulacion (runbook reproducible)

1. Verificar estado sano: dashboard sin errores 5xx, worker consumiendo
   (panel Salud de los targets y {service="ocr-worker"} en Loki).
2. Detener el consumidor: docker compose stop ocr-worker.
3. Anotar la hora de inicio y subir un documento PDF de prueba por la SPA de
   Paperless-ngx (o por API: POST /api/documents/post_document/ con el
   token del administrador de desarrollo).
4. Observar el panel Duracion de jobs OCR (p50, p95, p99): el percentil 99
   se dispara hacia los 120 s exactos del presupuesto de la ACL.
5. Esperar a que el plugin reciba el 504, active el fallback nativo y el
   documento aparezca en la SPA (texto extraido por Tesseract).
6. Verificar la cadena del evento legado: marcador acl-legacy-markers en el
   scratch, publicacion diferida por paperless-ocr-events e indexacion en
   Search.
7. Restaurar: docker compose start ocr-worker y confirmar el procesamiento
   tardio del job huérfano.

### Deteccion en el dashboard

- Panel Tasa de error HTTP 5xx: incremento de respuestas 504 con
  service="acl-service".
- Panel Duracion de jobs OCR: p99 pegado a 120 000 ms durante la ventana del
  documento afectado (el poller espera hasta el presupuesto, no falla antes).
- Panel Mensajes listos y sin confirmar (RabbitMQ): el mensaje JobQueued
  permanece listo en ocr.jobs.queue porque no hay consumidor.
- Panel Logs por servicio, correlation_id y job_id: con la variable
  correlation_id del documento se ve primero la creacion del job y despues
  el fallo del parse, sin ninguna linea de ocr-worker intermedia.

### Diagnostico paso a paso

1. Tomar el correlation_id del documento (aparece en el warning de
   degradacion del plugin y en la cabecera X-Correlation-ID que propaga
   Kong). Buscar el ciclo completo en Loki:

```logql
{service=~"acl-service|ocr-api|ocr-worker|paperless-webserver|paperless-ocr-events|search-indexer.*"} | correlation_id=~"CORRELATION_ID_DEL_DOCUMENTO"
```

2. Confirmar el timeout en la ACL y su clasificacion:

```logql
{service="acl-service"} | correlation_id="CORRELATION_ID_DEL_DOCUMENTO" |= "parse failed"
```

   La linea esperada es un warn con code=OCR_TIMEOUT y httpStatus=504, y el
   contador acl_parse_results_total{outcome="timeout"} sube en Prometheus:

```promql
sum by (outcome) (rate(acl_parse_results_total[5m]))
```

3. Confirmar que el job nunca fue consumido. En Tempo, abrir la traza del
   parse desde cualquier linea con trace_id: el span del worker (OCR process
   job) no existe para este correlation_id, solo los spans del ACL parse y
   del polling. En Prometheus el job quedo en QUEUED:

```bash
npm run admin -- stale-jobs --max-age-minutes 15
```

4. Confirmar la degradacion en el legado y la emision diferida del evento:

```logql
{service="paperless-webserver"} |= "CORRELATION_ID_DEL_DOCUMENTO"
{service="paperless-ocr-events"} |= "CORRELATION_ID_DEL_DOCUMENTO"
```

   La primera muestra el warning de fallback del plugin
   (paperless.parsing.acl) y el Native parser fallback completed; la segunda
   muestra event=ocr_completed_published con el message_id derivado de
   sha256(job_id:correlation_id).

5. Verificar la indexacion final en Search:

```logql
{service=~"search-indexer.*"} | correlation_id="CORRELATION_ID_DEL_DOCUMENTO"
```

```promql
sum by (outcome) (rate(search_indexing_events_total[5m]))
```

### Causa raíz

El consumidor de ocr.jobs.queue no existe (contenedor detenido): el job se
persistio en PostgreSQL como QUEUED con su outbox, pero nadie ejecuto el
reconocimiento. La ACL, fiel a su contrato, consumio todo el presupuesto de
120 s en polling y devolvio OCR_TIMEOUT (504). El plugin clasifico el fallo
como de infraestructura (AclUnavailableError) y, con PAPERLESS_ACL_FALLBACK
habilitado, delego el documento en el parser nativo, dejo el marcador de
compatibilidad y la signal document_consumption_finished disparo la emision
del evento OcrCompleted legado, que Search indexo como cualquier otro.

### Acción correctiva

No requiere reparacion de datos: la ingesta se completo por el camino
degradado. Se restaura el consumidor (docker compose start ocr-worker), se
confirma que procesa el mensaje que quedo listo y se deja constancia del
documento afectado en el registro de ejecucion.

### Medida preventiva

- El circuit breaker de la ACL (ADR-0008) convierte la caida sostenida en
  fallo rapido: con el breaker abierto los documentos siguientes degradan en
  milisegundos en lugar de ocupar un worker de Celery durante 120 s cada
  uno. Vigilar acl_parse_results_total{outcome="timeout"} con una alerta.
- El comando stale-jobs en la sonda operativa detecta jobs QUEUED sin
  consumidor antes de que el usuario lo note; programarlo como chequeo
  periodico.
- El rollback por score (PAPERLESS_ACL_SCORE=0 con force-recreate) sigue
  siendo la palanca de corte ante una caida prolongada; el breaker no la
  sustituye.

### Hallazgo de integracion: doble indexacion por identidad del documento

Al restaurar ocr-worker, el job QUEUED se procesa con normalidad y el relay
publica un OcrCompleted moderno cuyo external_reference es el nombre de
archivo original, mientras el evento legado ya indexo el mismo documento
fisico con external_reference paperless-{id}. Search deduplica por event_id,
no por identidad documental, asi que el indice termina con dos entradas del
mismo PDF (textos distintos: Tesseract y Scribe). La divergencia se detecta
comparando referencias por ventana:

```bash
npm run admin -- reconcile-search --date-from <ISO del ensayo> --date-to <ISO fin> --dry-run
```

Mitigacion inmediata del ensayo: borrar el documento de prueba por la API de
Paperless-ngx y reemitir la ventana limpia, o aceptar la duplicacion solo en
el entorno de pruebas. Prevencion real: fijar la identidad documental en el
contrato (contenido o external_reference estable compartido entre el evento
moderno y el legado), registrado como seguimiento de integracion.

## Escenario 2: fallo transitorio de Elasticsearch y del broker durante una rafaga

El escenario tiene dos variantes sobre el mismo procedimiento: (a) detener
Elasticsearch durante una rafaga de ingesta y consultas, y (b) reiniciar
RabbitMQ a mitad de la ingesta. La variante (a) ejercita la degradacion de
Search; la (b), la reconexion AMQP del relay y del worker (issue #59).

### Sintoma

Las consultas GET /v1/search devuelven 503 SERVICE_UNAVAILABLE y despues 503
desde Kong cuando el health check declara el upstream de busqueda
UNHEALTHY. Tras la recuperacion, parte de los documentos ingeridos durante
la ventana no aparecen en los resultados hasta intervenir la DLQ o el
comando de reconciliacion.

### Simulacion (runbook reproducible)

1. Verificar estado sano: GET /v1/health/ready de Search responde 200 a
   traves de Kong y el panel Salud de los targets muestra todo UP.
2. Anotar la hora. Iniciar una rafaga: subir 5-10 documentos seguidos por la
   SPA y lanzar consultas GET /v1/search en bucle cada pocos segundos
   (curl contra http://localhost:8000/v1/search con token de desarrollo).
3. Variante (a): docker compose -f docker-compose.yml -f
   docker-compose.capstone.yml stop elasticsearch (desde search-service).
   Variante (b): docker compose restart rabbitmq (desde ocr-service).
4. Observar durante 3-5 minutos: panel de latencia GET /v1/search, panel
   Mensajes en DLQ, panel Errores por servicio y los logs de
   search-indexer, search-api, ocr-relay y ocr-worker.
5. Restaurar: docker compose ... start elasticsearch (o esperar el
   reinicio de rabbitmq y la reconexion automatica).
6. Recuperar el indice: redrive de la DLQ y reconciliacion por ventana.

### Deteccion en el dashboard

- Panel Latencia GET /v1/search y Tasa de error HTTP 5xx: picos de 503 con
  service="search-api" durante la caida.
- Panel Salud de los targets: rabbitmq DOWN/UP en la variante (b); en la (a)
  los targets de aplicacion de search desaparecen del scrape al no
  responder.
- Panel Mensajes listos y sin confirmar: crecimiento de
  search.indexing.retry.queue, search.indexing.retry.30s.queue y
  search.indexing.retry.2m.queue en escalera, y entrada final en
  search.indexing.dlq (panel Mensajes en DLQ).
- Panel Logs por servicio: la cascada de reintentos del indexador con la
  consulta por correlation_id.

### Diagnostico paso a paso

1. Confirmar la caida del motor de busqueda y la respuesta de readiness:

```logql
{service="search-api"} |= "SERVICE_UNAVAILABLE"
{service="search-api"} |= "health/ready" |="503"
```

   En Kong, el health check activo marca el upstream UNHEALTHY y las
   consultas empiezan a responder 503 desde el propio gateway:

```logql
{service="kong"} |= "UNHEALTHY"
```

2. Confirmar la cascada de reintentos escalonados del indexador (backoff de
   5 s, 30 s y 2 minutos, con SEARCH_INDEXING_MAX_ATTEMPTS=4):

```logql
{service=~"search-indexer.*"} | correlation_id=~"CORRELATION_ID_RAFAGA" |= "retry"
```

   Las lineas esperadas anuncian el intento y la cola: retry 2/4 scheduled
   in search.indexing.retry.queue with TTL 5000 ms, despues la de 30 s y la
   de 2 min. Metricas de respaldo:

```promql
sum by (queue) (rate(search_indexing_retries_total[10m]))
rabbitmq_queue_messages_ready{queue=~"search.indexing.retry.*|search.indexing"}
```

3. Confirmar el destino final tras agotar intentos:

```logql
{service=~"search-indexer.*"} |= "exceeded max attempts"
```

   La linea reporta (5/4) y el envio a search.indexing.dlq; el panel
   Mensajes en DLQ sube a N y rabbitmq_queue_messages con
   queue="search.indexing.dlq" lo confirma.

4. En la variante (b), confirmar la reconexion AMQP implementada en #59: el
   worker drena el trabajo en curso y sale para recuperarse; el relay
   reconecta la sesion perezosamente; compose reinstancia por
   restart: unless-stopped:

```logql
{service=~"ocr-relay|ocr-worker"} |~ "closed unexpectedly|reconnect|ECONNREFUSED"
```

5. Verificar la perdida de eventos frente al indice (fuente de verdad
   outbox_message de ocr-service frente a ids indexados de search-service):

```bash
npm run admin -- reconcile-search --date-from <ISO inicio> --date-to <ISO fin> --dry-run
```

### Causa raíz

El indice es una vista materializada de soft state (BASE): sin Elasticsearch,
el espejo de indexacion falla de forma transitoria, el consumidor aplica el
backoff progresivo y, agotados los cuatro intentos, el mensaje muere en
search.indexing.dlq; los eventos publicados con el broker caido quedan
retenidos en la quorum queue y el relay republica al recuperarse gracias al
outbox. Nada de esto pierde el resultado OCR (vive en ocr_job), pero el
indice queda divergente hasta la intervencion.

### Acción correctiva

1. Restaurar el servicio caido.
2. Reprocesar la DLQ desde search-service una vez corregida la causa:

```bash
cd ../search-service
npm run admin -- list-dlq --limit 20
npm run admin -- redrive-dlq --limit 20
```

   El redrive publica en la cola de reintento inicial con x-attempt: 1, asi
   que el mensaje reingresa con presupuesto completo.
3. Reconciliar por ventana temporal para los eventos que ni siquiera
   alcanzaron la cola (publicados antes de que search estuviera sano):

```bash
npm run admin -- reconcile-search --date-from <ISO inicio> --date-to <ISO fin>
```

   El comando compara los external_reference SUCCEEDED de la ventana contra
   GET /v1/admin/indexed-documents de search-service y re-emite solo los
   faltantes por el espejo HTTP, de forma idempotente por event_id.
4. Verificar convergencia: el resumen del comando (scanned, indexed,
   duplicates, failed, skipped) debe coincidir con el conteo del indice.

### Medida preventiva

- La quorum queue ya da retencion durable ante caídas cortas; el seguimiento
  abierto de ADR-0006 (acotar reintentos de infraestructura con header de
  conteo de entregas) reduciria el ruido de la cola de reintento OCR.
- Programar reconcile-search como job periodico (por ejemplo cada hora sobre
  las ultimas 24 h) en el entorno desplegado, no solo como respuesta a
  incidentes.
- Alertar sobre rabbitmq_queue_messages{queue="search.indexing.dlq"} > 0:
  cualquier mensaje en DLQ es un evento de indexacion que requiere causa
  raíz, no solo redrive.

## Post-mortem A: carrera de arranque contra el listener AMQP 5672 (issue #59)

### Sintoma

Tras un docker compose up limpio, ocr-relay y ocr-worker salian con codigo 1
y quedaban detenidos aunque rabbitmq-diagnostics ping reportaba el nodo
sano. La ingesta posterior fallaba con ENGINE_UNAVAILABLE o dejaba jobs
QUEUED eternos.

### Deteccion con la pila actual

- Prometheus, panel Salud de los targets: rabbitmq UP mientras los targets
  de aplicacion estan DOWN (hasta #62/#8) o desaparecen tras el exit.
- Loki en el arranque:

```logql
{service=~"ocr-relay|ocr-worker"} |~ "ECONNREFUSED|connect ECONN" | level="error"
```

- docker events confirma el exit 1 previo a cualquier log de aplicacion util.

### Causa raíz

La condicion de salud de rabbitmq consultaba el nodo Erlang
(rabbitmq-diagnostics ping), que responde antes de que el listener AMQP del
puerto 5672 acepte conexiones. Los procesos Node intentaban conectar en esa
ventana, recibian ECONNREFUSED y, sin politica de reinicio ni reintentos,
terminaban.

### Acción correctiva (ya implementada)

Defensa en tres capas registrada en docs/decisions.md (actualizacion
2026-11-24): conector compartido con backoff exponencial configurable
(RABBITMQ_CONNECT_MAX_ATTEMPTS, RABBITMQ_CONNECT_INITIAL_DELAY_MS,
RABBITMQ_CONNECT_MAX_DELAY_MS) en src/jobs/infrastructure/amqp/ para el
arranque; reconexion perezosa de sesion en el relay; drenado del trabajo
activo y salida ordenada en el worker; y ajuste de compose con
check_port_connectivity en rabbitmq y restart unless-stopped en los tres
procesos.

### Medida preventiva

- Arrancar el stack siempre con --wait para que compose valide la salud
  real antes de dar por levantado el entorno.
- Ejercitar la variante (b) del Escenario 2 tras cada cambio en la
  topologia AMQP: el ensayo obligatorio no es reiniciar el proceso a mano,
  sino tumbar el contenedor del broker y verificar recuperacion sin
  intervencion.

## Post-mortem B: clasificador de una sola clase en Paperless-ngx upstream (issue #14471)

### Sintoma

La tarea consume_file falla despues de parsear correctamente el documento,
con el error index 1 is out of bounds for axis 0 with size 1 en
paperless.classifier. El documento queda guardado en la base del legado,
pero la tarea se reporta como fallida y, en el camino de fallback del
plugin, el evento OcrCompleted legado jamas se publica.

### Deteccion

- Loki:

```logql
{service="paperless-webserver"} |= "index 1 is out of bounds"
{service="paperless-webserver"} |= "error occurred while storing document"
```

- Cruzar con el marcador de fallback: existe un archivo en
  acl-legacy-markers del scratch para el checksum, pero no hay linea
  Queued legacy OcrCompleted ni event=ocr_completed_published para ese
  correlation_id:

```logql
{service=~"paperless-ocr-events"} | correlation_id="CORRELATION_ID_AFECTADO"
```

- La divergencia se manifesta en Search como un documento visible en la SPA
  que no aparece en los resultados, detectable con reconcile-search
  --dry-run (el external_reference paperless-{id} falta en el indice).

### Causa raíz

Bug upstream de Paperless-ngx: con un solo corresponsal (o una sola clase)
entrenado, el clasificador predict_correspondent evalua
classifier.classes_[best_idx] con un indice fuera de rango. El fallo ocurre
dentro del receptor set_correspondent de la signal
document_consumption_finished; el despachador de Django aborta el resto de
receptores, y como nuestro receptor on_document_finished
(src/paperless_acl_parser/signals.py) esta conectado a esa misma signal, el
evento legado de compatibilidad nunca se encola aunque el parse y el guardado
del documento hayan terminado.

### Acción correctiva

- Mitigacion inmediata documentada upstream: cambiar el algoritmo de
  matching de Auto a None para Tags, Correspondents, Document Types y
  Storage Paths (o asegurar al menos dos clases por matcher antes de
  entrenar).
- Recuperacion del evento perdido: el marcador de fallback sigue en disco,
  asi que basta re-encolar la emision para el documento afectado (repetir el
  guardado o emitir el evento manualmente desde el marcador) y verificar la
  indexacion con la consulta por correlation_id.
- Los documentos ya guardados no se pierden: el fallo es post-parse y
  post-save.

### Medida preventiva

- En los entornos de ensayo, sembrar siempre al menos dos corresponsales,
  dos tipos documentales y dos etiquetas antes de entrenar el clasificador,
  o fijar el matching en None en el .env de desarrollo.
- Alerta de texto en Loki sobre el traceback del clasificador: cualquier
  aparicion de index ... is out of bounds en paperless-webserver es un
  evento de integracion perdido hasta demostrar lo contrario.
- Mantener el seguimiento del fix upstream; al actualizar la imagen base de
  paperless-legacy (fijada por digest en el Dockerfile), reejecutar la
  matriz HTTP de integration_tests para confirmar que la signal vuelve a
  disparar la cadena completa.

## Registro de ejecucion y evidencias

| Simulacion | Fecha y hora (UTC) | Ejecuta | Capturas Grafana/Loki/Tempo | Volcado en logs/ |
| --- | --- | --- | --- | --- |
| Escenario 1 (worker caido) | pendiente | pendiente | pendiente | escenario-1-worker-caido.jsonl (muestra de referencia) |
| Escenario 2 (Elasticsearch / RabbitMQ) | pendiente | pendiente | pendiente | escenario-2-search-es-caido.jsonl (muestra de referencia) |
| Post-mortem A (#59) | resuelto 2026-11-24 | equipo | issue #59 | no aplica |
| Post-mortem B (#14471) | resuelto | equipo | issue upstream | no aplica |

Para cerrar el registro se ejecuta cada simulacion sobre el entorno
instrumentado siguiendo el runbook, se captura: (1) el panel Tasa de error
HTTP 5xx con la ventana del incidente, (2) la consulta LogQL por
correlation_id con el filtro aplicado visible, (3) la traza en Tempo del
documento afectado, y (4) el volcado real con
prototype/observability/scripts/export-logs.sh --range 1h, copiando las
lineas anonimizadas sobre las muestras de logs/. Cada simulacion restaura el
estado sano (docker compose start del servicio detenido y reconciliacion del
indice) antes de pasar a la siguiente.
