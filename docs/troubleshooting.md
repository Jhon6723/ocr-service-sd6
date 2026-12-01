# Troubleshooting

Guía de diagnóstico del capstone ocr-service. La Parte A cubre pipeline,
entorno local, Azure y observabilidad; la Parte B cubre simulaciones de fallo
y post-mortem con la pila de observabilidad (issue ocr-service#65).

## Parte A: Despliegue, entorno y observabilidad

Guía de diagnóstico para el pipeline, el entorno local y el despliegue en la VM
de Azure (ADR-0018). Cada entrada describe el síntoma, la causa verificada en
el código o en el runbook y la corrección aplicada o recomendada.

Documentos relacionados:

- [Guía de despliegue](deployment.md)
- [Runbook de Azure](runbook-despliegue-azure-vm.md)
- [Observabilidad](../../prototype/observability/README.md)
- [CI/CD](../../prototype/ci-cd/README.md)

### 1. Pipeline de CI/CD

#### 1.1 `publish_image` falla con "Expected a candidate digest"

**Síntoma**: el job de promoción termina antes de publicar.

**Causa**: `ci/publish.sh` exige que `CANDIDATE_IMAGE` sea una referencia
`.../ci@sha256:<64 hex>`; un tag mutable se rechaza a propósito.

**Corrección**: no reutilice un tag. Revise que `build_image` haya exportado
`candidate.env` y que el job de test lo consuma con `dependencies`. Si el
digest no tiene 64 caracteres hexadecimales, el manifiesto está corrupto:
repita el pipeline desde `build_image`.

#### 1.2 El digest publicado no coincide con el candidato

**Síntoma**: `Published digest differs from the verified candidate`.

**Causa**: entre la construcción y la promoción se reescribió el manifiesto o
se usó una etiqueta en lugar del digest.

**Corrección**: vuelva a ejecutar el pipeline completo. No promocione a mano
con `docker tag`/`docker push`; eso rompe la garantía de inmutabilidad.

#### 1.3 Un job de test falla y no hay despliegue

**Comportamiento esperado**: ningún job de prueba tiene `allow_failure` y la
etapa `deploy` solo se ejecuta después de que `test` termine con éxito. Revise
el log del job que falló (typecheck, lint, Jest, pytest, smoke o integración
HTTP) y corríjalo en el repositorio correspondiente.

### 2. Entorno local

#### 2.1 `capstone-network` no existe

**Síntoma**: la observabilidad no arranca o Promtail no ve contenedores.

**Causa**: `prototype/observability/docker-compose.yml` declara la red como
`external: true` y no la crea.

**Corrección**:

```bash
docker network create capstone-network
```

O levante primero el stack principal (`docker compose up -d` en
`ocr-service/`), que la crea con el nombre fijo `capstone-network`.

#### 2.2 Contenedores huérfanos o puertos ocupados al reiniciar

**Síntoma**: `down` deja contenedores o el arranque falla por un puerto en uso.

**Corrección**: use el orquestador simétrico, que baja en orden inverso
(observabilidad, búsqueda, OCR) con `--remove-orphans`:

```bash
prototype/ci-cd/local-stack.sh down
```

Si un puerto sigue ocupado, revise `docker compose ps` y `ss -ltnp`. Los
puertos por defecto son 3001 (OCR API), 8000 (Kong), 8081 (Keycloak), 8001
(Paperless), 55432 (PostgreSQL), 15672 (RabbitMQ) y 3030/9090/3100
(observabilidad).

#### 2.3 `verify-stack-health.sh` falla en Search

**Síntoma**: contenedores `sd6-search-*` no encontrados o sondas `/v1/health`
en error.

**Causa**: `search-service` no se levantó o Elasticsearch no está listo.

**Corrección**: levante `../search-service` con
`docker compose -f docker-compose.yml -f docker-compose.capstone.yml up -d
--wait elasticsearch search-api search-indexer`, o use `--skip-search` si no
lo necesita. Kong devuelve `429` cuando la ruta existe pero se supera el límite
de 10 req/min; el script lo acepta como evidencia de enrutamiento.

### 3. Azure, red y TLS

#### 3.1 `PolicyDenied` al crear recursos

**Causa**: la suscripción de Azure for Students limita las regiones
permitidas (`chilecentral`, `francecentral`, `spaincentral`,
`mexicocentral`, `northcentralus`).

**Corrección**: cree los recursos en `mexicocentral` u otra región permitida.
No insista en `eastus`.

#### 3.2 `SkuNotAvailable` o cuota de vCPU insuficiente

**Causa**: cuota regional de 6 vCPU y límites por familia; algunos SKU de
4 vCPU no están disponibles en todas las regiones.

**Corrección**: consulte `az vm list-usage --location <region>` y use
`Standard_B4s_v2` en `mexicocentral` (configuración verificada). Como piso,
8 GiB de RAM más swap.

#### 3.3 El DNS del dominio no resuelve (`NXDOMAIN`)

**Causa**: el DNS label se perdió al recrear la IP pública o Azure DNS aún no
propagó.

**Corrección**:

```bash
az network public-ip update -g rg-capstone-sd6 -n pip-capstone-sd6 \
  --dns-name capstone-sd6-g1
dig @8.8.8.8 capstone-sd6-g1.mexicocentral.cloudapp.azure.com
```

La propagación tarda entre 2 y 5 minutos. El acceso por IP funciona antes que
por FQDN.

#### 3.4 Caddy no emite el certificado

**Síntoma**: error ACME o navegador sin candado.

**Causa**: el dominio no resuelve, el puerto 80 no está abierto o el label DNS
es incorrecto.

**Corrección**: confirme la regla `AllowHTTP` (prioridad 110), el registro DNS
y que `PUBLIC_DOMAIN` en `.env` no incluya `https://` ni barra final. Revise
`docker logs capstone-caddy-1`.

#### 3.5 Keycloak no arranca (`unhealthy`) y bloquea a sus dependientes

**Síntoma**: `keycloak unhealthy`, 8 servicios dependientes sin arrancar.

**Causa verificada**: el healthcheck apuntaba a `/health/ready`, pero con
`KC_HTTP_RELATIVE_PATH=/auth` los endpoints del puerto de gestión quedan en
`/auth/health/ready`.

**Corrección**: el healthcheck de `docker-compose.prod.yml` ya usa
`/auth/health/ready`. Si editó el archivo, mantenga ese prefijo. Recuerde que
`docker compose config` no ejecuta healthchecks: valide con `up` real.

#### 3.6 `verify-stack-health.sh --mode prod` dice "contenedor no encontrado"

**Causa**: las variables derivadas (`KEYCLOAK_HOSTNAME`, `JWT_ISSUER`,
`PAPERLESS_URL`, `SEARCH_UI_KEYCLOAK_URL`) son obligatorias (`:?`) en el
compose y solo las exporta `deploy.sh`.

**Corrección**: el script ya las deriva de `PUBLIC_DOMAIN` en modo prod. Si
las invoca a mano, asegúrese de que `.env` define `PUBLIC_DOMAIN` y de estar en
el directorio del paquete de despliegue.

#### 3.7 El puerto 3000 o 9090 no responde desde Internet

**Comportamiento esperado**: no están expuestos. Grafana escucha en
`127.0.0.1:3030` y Prometheus en `127.0.0.1:9090`. Use túnel SSH:

```bash
ssh -L 3030:127.0.0.1:3030 -L 9090:127.0.0.1:9090 \
  azureuser@<IP-o-FQDN-de-la-VM>
```

### 4. Observabilidad

#### 4.1 Grafana arranca pero el dashboard no aparece

**Causa**: el provider no encuentra el JSON o Grafana aún no recargó.

**Corrección**: verifique el montaje de
`prototype/observability/grafana/dashboards` en
`/var/lib/grafana/dashboards`, revise `docker logs
observability-grafana` y espere hasta 30 s (`updateIntervalSeconds: 30`). El
dashboard es de solo lectura (`allowUiUpdates: false`); los cambios se hacen en
el JSON versionado.

#### 4.2 Loki, Tempo, Prometheus o Grafana no arrancan por permisos

**Causa**: los volúmenes nombrados se crean propiedad de `root`, pero los
procesos corren con UID no root.

**Corrección**: compruebe que `permissions-init` terminó con código 0 y
vuelva a ejecutarlo:

```bash
docker compose -f prototype/observability/docker-compose.yml up permissions-init
```

#### 4.3 Promtail está `healthy` pero no hay logs en Loki

**Causa**: Promtail solo recolecta contenedores de `capstone-network` y
descarta los que empiezan por `observability-`. Además, el healthcheck de Loki
solo comprueba que el binario arranca (imagen distroless), no que acepte
escrituras.

**Corrección**: confirme que el servicio está en `capstone-network`, consulte
`docker logs observability-promtail` y pruebe una consulta LogQL en Grafana
Explore:

```logql
{service="ocr-api"}
```

Si no hay streams, revise que el contenedor no sea del propio stack de
observabilidad y que el archivo de posición de Promtail exista.

#### 4.4 Logs sin `service`, `level`, `correlation_id`, `job_id` o `trace_id`

**Causa**: la línea no es JSON o el campo no se llama igual.

**Corrección**: Promtail extrae los campos del `JsonLogger`
(`timestamp`, `level`, `service`, `correlation_id`, `job_id`, `trace_id`).
Las líneas no JSON (Kong, Keycloak, PostgreSQL, RabbitMQ) siguen su curso sin
esos labels. Use `correlation_id`/`job_id` como structured metadata en LogQL:

```logql
{service=~".+"} | correlation_id=~".*corr-test.*" | job_id=~".*job-test.*"
```

#### 4.5 Paneles de CPU y memoria vacíos aunque cAdvisor esté `UP`

**Causa**: con el image store de containerd, cAdvisor antiguo no resuelve la
capa de escritura de los contenedores y solo exporta el cgroup raíz.

**Corrección**: use cAdvisor v0.53 o superior (el stack usa v0.55.1). Además,
`max_housekeeping_interval` (15 s) debe ser menor o igual al `scrape_interval`
de Prometheus (15 s) para que existan al menos dos muestras en la ventana de
`rate`.

#### 4.6 Paneles de RabbitMQ vacíos aunque el target esté `UP`

**Causa**: en RabbitMQ 3.13, `/metrics` devuelve totales globales sin la
etiqueta `queue`.

**Corrección**: el job `rabbitmq` de `prometheus.yml` ya consulta
`/metrics/per-object`. Mantenga esa ruta.

#### 4.7 Paneles de aplicación muestran "No data"

**Comportamiento esperado**: `ocr-api`, `acl`, `search-api` y
`search-indexer` aún no publican `/metrics` (dependen de `ocr-service#62` y
`search-service#8`). Los targets están declarados a propósito para que la
brecha sea visible. No es un fallo del stack de observabilidad.

#### 4.8 Tempo no muestra trazas

**Causa**: las aplicaciones deben exportar OTLP a `http://tempo:4318` dentro
de `capstone-network`; Tempo no publica puertos al host.

**Corrección**: compruebe `OTEL_EXPORTER_OTLP_ENDPOINT` en los servicios y
pruebe una traza sintética desde el contenedor de Grafana:

```bash
START_NS=$(date +%s%N)
END_NS=$((START_NS + 1000000000))
docker exec -i observability-grafana curl -s -X POST http://tempo:4318/v1/traces \
  -H 'Content-Type: application/json' \
  --data-binary @- <<EOF
{
  "resourceSpans": [{
    "resource": {"attributes": [{
      "key": "service.name",
      "value": {"stringValue": "observability-test"}
    }]},
    "scopeSpans": [{
      "scope": {"name": "manual"},
      "spans": [{
        "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
        "spanId": "00f067aa0ba902b7",
        "name": "test-span",
        "kind": 1,
        "startTimeUnixNano": "$START_NS",
        "endTimeUnixNano": "$END_NS",
        "status": {}
      }]
    }]
  }]
}
EOF
```

Busque el `trace_id` en Grafana Explore con el datasource Tempo.

### 5. Rollback y recuperación

#### 5.1 No hay manifiesto previo para rollback

**Síntoma**: `deploy.sh --rollback` falla con "no hay manifiesto previo".

**Causa**: es el primer despliegue o se borró `deploys/`.

**Corrección**: haga rollback manual fijando el digest anterior en `.env`
(sección 3.7 de la [guía de despliegue](deployment.md)) y re-ejecute
`deploy.sh`. A partir de ese despliegue se generará `previous.env`.

#### 5.2 Un servicio quedó en una versión incorrecta

**Corrección**:

```bash
cat deploys/current.env
cat deploys/previous.env
./prototype/ci-cd/deploy.sh --rollback
./prototype/ci-cd/verify-stack-health.sh --mode prod
```

Si el rollback automático tampoco es válido, fije manualmente el digest de
cada imagen en `.env` y repita el despliegue normal.

#### 5.3 Pérdida de datos o del entorno

El entorno completo vive en una sola VM y un disco administrado. Antes de la
entrega se creó un snapshot incremental del disco del SO
(`snap-capstone-sd6-20261128`). Para restaurar, cree un disco desde el
snapshot y adjúntelo a una VM nueva. El procedimiento está en el
[runbook](runbook-despliegue-azure-vm.md).

### 6. Seguridad operativa

- No incluya tokens, contraseñas, `DEPLOY_TOKEN` ni contenido de `.env` en
  capturas, logs, tickets o commits.
- Los logs de aplicación no deben contener tokens, documentos completos ni
  datos personales innecesarios.
- Promtail monta `/var/run/docker.sock` en solo lectura; aun así permite
  inspeccionar todos los contenedores del host. Es un riesgo aceptado del
  prototipo; la alternativa es un socket-proxy con lista blanca.
- El NSG debe mantener `DenyAllInbound` para todo lo que no sea 22/80/443.
- Grafana no debe conservar `admin/admin` en la VM; defina
  `GRAFANA_ADMIN_PASSWORD` antes de levantar la observabilidad.
- Al terminar la demo, apague la VM con `az vm deallocate` (no solo
  `shutdown`), para detener el cobro de cómputo.

## Parte B: Diagnóstico de incidentes con la pila de observabilidad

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

### Herramientas y convenciones de diagnóstico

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

### Escenario 1: caida del worker OCR y degradacion controlada al legado

#### Sintoma

La ingesta de un documento tarda mas de dos minutos y termina procesada por
el parser nativo de Paperless-ngx (Tesseract) en lugar del OCR remoto. El
documento no se pierde, pero el camino de ejecucion cambio silenciosamente
para el usuario: la ACL agoto su presupuesto de 120 s (ACL_TIMEOUT_MS)
esperando un job que nadie procesaba y respondio 504 OCR_TIMEOUT.

#### Simulacion (runbook reproducible)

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

#### Deteccion en el dashboard

- Panel Tasa de error HTTP 5xx: incremento de respuestas 504 con
  service="acl-service".
- Panel Duracion de jobs OCR: p99 pegado a 120 000 ms durante la ventana del
  documento afectado (el poller espera hasta el presupuesto, no falla antes).
- Panel Mensajes listos y sin confirmar (RabbitMQ): el mensaje JobQueued
  permanece listo en ocr.jobs.queue porque no hay consumidor.
- Panel Logs por servicio, correlation_id y job_id: con la variable
  correlation_id del documento se ve primero la creacion del job y despues
  el fallo del parse, sin ninguna linea de ocr-worker intermedia.

#### Diagnostico paso a paso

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

#### Causa raíz

El consumidor de ocr.jobs.queue no existe (contenedor detenido): el job se
persistio en PostgreSQL como QUEUED con su outbox, pero nadie ejecuto el
reconocimiento. La ACL, fiel a su contrato, consumio todo el presupuesto de
120 s en polling y devolvio OCR_TIMEOUT (504). El plugin clasifico el fallo
como de infraestructura (AclUnavailableError) y, con PAPERLESS_ACL_FALLBACK
habilitado, delego el documento en el parser nativo, dejo el marcador de
compatibilidad y la signal document_consumption_finished disparo la emision
del evento OcrCompleted legado, que Search indexo como cualquier otro.

#### Acción correctiva

No requiere reparacion de datos: la ingesta se completo por el camino
degradado. Se restaura el consumidor (docker compose start ocr-worker), se
confirma que procesa el mensaje que quedo listo y se deja constancia del
documento afectado en el registro de ejecucion.

#### Medida preventiva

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

#### Hallazgo de integracion: doble indexacion por identidad del documento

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

### Escenario 2: fallo transitorio de Elasticsearch y del broker durante una rafaga

El escenario tiene dos variantes sobre el mismo procedimiento: (a) detener
Elasticsearch durante una rafaga de ingesta y consultas, y (b) reiniciar
RabbitMQ a mitad de la ingesta. La variante (a) ejercita la degradacion de
Search; la (b), la reconexion AMQP del relay y del worker (issue #59).

#### Sintoma

Las consultas GET /v1/search devuelven 503 SERVICE_UNAVAILABLE y despues 503
desde Kong cuando el health check declara el upstream de busqueda
UNHEALTHY. Tras la recuperacion, parte de los documentos ingeridos durante
la ventana no aparecen en los resultados hasta intervenir la DLQ o el
comando de reconciliacion.

#### Simulacion (runbook reproducible)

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

#### Deteccion en el dashboard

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

#### Diagnostico paso a paso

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

#### Causa raíz

El indice es una vista materializada de soft state (BASE): sin Elasticsearch,
el espejo de indexacion falla de forma transitoria, el consumidor aplica el
backoff progresivo y, agotados los cuatro intentos, el mensaje muere en
search.indexing.dlq; los eventos publicados con el broker caido quedan
retenidos en la quorum queue y el relay republica al recuperarse gracias al
outbox. Nada de esto pierde el resultado OCR (vive en ocr_job), pero el
indice queda divergente hasta la intervencion.

#### Acción correctiva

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

#### Medida preventiva

- La quorum queue ya da retencion durable ante caídas cortas; el seguimiento
  abierto de ADR-0006 (acotar reintentos de infraestructura con header de
  conteo de entregas) reduciria el ruido de la cola de reintento OCR.
- Programar reconcile-search como job periodico (por ejemplo cada hora sobre
  las ultimas 24 h) en el entorno desplegado, no solo como respuesta a
  incidentes.
- Alertar sobre rabbitmq_queue_messages{queue="search.indexing.dlq"} > 0:
  cualquier mensaje en DLQ es un evento de indexacion que requiere causa
  raíz, no solo redrive.

### Post-mortem A: carrera de arranque contra el listener AMQP 5672 (issue #59)

#### Sintoma

Tras un docker compose up limpio, ocr-relay y ocr-worker salian con codigo 1
y quedaban detenidos aunque rabbitmq-diagnostics ping reportaba el nodo
sano. La ingesta posterior fallaba con ENGINE_UNAVAILABLE o dejaba jobs
QUEUED eternos.

#### Deteccion con la pila actual

- Prometheus, panel Salud de los targets: rabbitmq UP mientras los targets
  de aplicacion estan DOWN (hasta #62/#8) o desaparecen tras el exit.
- Loki en el arranque:

```logql
{service=~"ocr-relay|ocr-worker"} |~ "ECONNREFUSED|connect ECONN" | level="error"
```

- docker events confirma el exit 1 previo a cualquier log de aplicacion util.

#### Causa raíz

La condicion de salud de rabbitmq consultaba el nodo Erlang
(rabbitmq-diagnostics ping), que responde antes de que el listener AMQP del
puerto 5672 acepte conexiones. Los procesos Node intentaban conectar en esa
ventana, recibian ECONNREFUSED y, sin politica de reinicio ni reintentos,
terminaban.

#### Acción correctiva (ya implementada)

Defensa en tres capas registrada en docs/decisions.md (actualizacion
2026-11-24): conector compartido con backoff exponencial configurable
(RABBITMQ_CONNECT_MAX_ATTEMPTS, RABBITMQ_CONNECT_INITIAL_DELAY_MS,
RABBITMQ_CONNECT_MAX_DELAY_MS) en src/jobs/infrastructure/amqp/ para el
arranque; reconexion perezosa de sesion en el relay; drenado del trabajo
activo y salida ordenada en el worker; y ajuste de compose con
check_port_connectivity en rabbitmq y restart unless-stopped en los tres
procesos.

#### Medida preventiva

- Arrancar el stack siempre con --wait para que compose valide la salud
  real antes de dar por levantado el entorno.
- Ejercitar la variante (b) del Escenario 2 tras cada cambio en la
  topologia AMQP: el ensayo obligatorio no es reiniciar el proceso a mano,
  sino tumbar el contenedor del broker y verificar recuperacion sin
  intervencion.

### Post-mortem B: clasificador de una sola clase en Paperless-ngx upstream (issue #14471)

#### Sintoma

La tarea consume_file falla despues de parsear correctamente el documento,
con el error index 1 is out of bounds for axis 0 with size 1 en
paperless.classifier. El documento queda guardado en la base del legado,
pero la tarea se reporta como fallida y, en el camino de fallback del
plugin, el evento OcrCompleted legado jamas se publica.

#### Deteccion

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

#### Causa raíz

Bug upstream de Paperless-ngx: con un solo corresponsal (o una sola clase)
entrenado, el clasificador predict_correspondent evalua
classifier.classes_[best_idx] con un indice fuera de rango. El fallo ocurre
dentro del receptor set_correspondent de la signal
document_consumption_finished; el despachador de Django aborta el resto de
receptores, y como nuestro receptor on_document_finished
(src/paperless_acl_parser/signals.py) esta conectado a esa misma signal, el
evento legado de compatibilidad nunca se encola aunque el parse y el guardado
del documento hayan terminado.

#### Acción correctiva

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

#### Medida preventiva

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

### Registro de ejecucion y evidencias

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