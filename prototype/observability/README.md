# Stack de observabilidad (Laboratorio E.9)

Stack local de logs, metricas y trazas para el workspace del capstone. Se
levanta aparte del stack principal de OCR y no modifica su archivo Compose. El
objetivo es tener evidencia operativa de los servicios mientras se completa la
migracion Strangler Fig: Loki recibe los logs, Prometheus recoge metricas,
Tempo almacena trazas OTLP y Grafana consume los tres datasources con
aprovisionamiento declarativo.

## Mapa de servicios

| Servicio | Imagen y version | Puerto interno | Publicado en el host |
| --- | --- | --- | --- |
| permissions-init | busybox:1.37.0 | ninguno | no |
| loki | grafana/loki:3.6.0 | 3100 | si, 127.0.0.1:3100 |
| promtail | grafana/promtail:3.6.0 | 9080 | no |
| prometheus | prom/prometheus:v3.6.0 | 9090 | si, 127.0.0.1:9090 |
| tempo | grafana/tempo:2.9.1 | 3200, 4317, 4318 | no |
| grafana | grafana/grafana:12.4.0 | 3000 | si, 127.0.0.1:3030 |
| cadvisor | gcr.io/cadvisor/cadvisor:v0.55.1 | 8080 | no |
| node-exporter | prom/node-exporter:v1.10.0 | 9100 | no |

El contenedor permissions-init ajusta una vez la propiedad de los volumenes
nombrados y termina. Loki, Tempo, Prometheus y Grafana no corren como root.

## Flujo de datos

```text
contenedores de capstone-network (logs json-file)
        |
        v
    Promtail  --->  Loki  <---  Grafana Explore y paneles de logs
                       ^
                       |
aplicaciones (ocr-api, acl, search) ---------> /metrics --------------> Prometheus ---> Grafana
infraestructura (cadvisor, node-exporter) ---> /metrics -------------->     ^
RabbitMQ (plugin 15692) ---------------------> /metrics/per-object --->     |
        |
        +------ OTLP 4317/4318 ------> Tempo ---> Grafana (trazas)
```

Promtail descubre contenedores por la API de Docker, se queda solo con los de
capstone-network y descarta los del propio stack observability- para no
autoingerir sus logs. Los campos del JsonLogger se separan en labels de baja
cardinalidad (service y level) y en structured metadata (correlation_id,
job_id y trace_id).

## Requisitos previos

- Docker Engine con Compose v2. El stack se probo en Linux (Ubuntu), que es el
  destino real de la VM de Azure.
- La red externa capstone-network debe existir antes de levantar el stack:

```bash
docker network create capstone-network
```

- curl y python3 en el host para el script de volcado de auditoria. El script
  usa python3 para parsear la respuesta de Loki y para la rotacion; no depende
  de jq.

## Arranque, parada y limpieza

```bash
docker compose -f prototype/observability/docker-compose.yml up -d
```

Para esperar a que todos los servicios queden healthy:

```bash
docker compose -f prototype/observability/docker-compose.yml up -d --wait
```

Parada sin borrar datos:

```bash
docker compose -f prototype/observability/docker-compose.yml down
```

Limpieza completa, incluidos los volumenes nombrados de Loki, Prometheus,
Tempo, Grafana y las posiciones de Promtail:

```bash
docker compose -f prototype/observability/docker-compose.yml down -v
```

## URLs y credenciales de desarrollo

| Recurso | URL local | Credenciales |
| --- | --- | --- |
| Grafana | http://127.0.0.1:3030 | admin / admin por defecto |
| Prometheus | http://127.0.0.1:9090 | sin autenticacion |
| Loki | http://127.0.0.1:3100 | sin autenticacion |
| Tempo | no publicado | sin autenticacion, solo en capstone-network |

Todos los puertos publicados escuchan solo en 127.0.0.1. Para acceder desde
otra maquina se usa un tunel SSH. Un solo comando habilita los tres puertos:

```bash
ssh -L 3030:127.0.0.1:3030 \
    -L 9090:127.0.0.1:9090 \
    -L 3100:127.0.0.1:3100 \
    usuario@vm
```

En la VM de Azure del capstone el host es
capstone-sd6-g1.mexicocentral.cloudapp.azure.com (o su IP estatica) y el
usuario azureuser; el procedimiento completo esta en
docs/runbook-despliegue-azure-vm.md, seccion "Acceso operativo a la
observabilidad (tunel SSH)". Tempo no es accesible por tunel (no publica
puerto): las trazas se consultan desde Grafana con el datasource Tempo.

ADVERTENCIA: el usuario y la contrasena por defecto de Grafana son solo para
desarrollo local. En la VM de Azure se debe definir GRAFANA_ADMIN_PASSWORD con
un valor propio antes de levantar el stack, como parte del despliegue descrito
en el ADR-0018 (despliegue en la VM de Azure con Docker Compose). No se guardan
secretos en el repositorio.

## Variables de entorno

| Variable | Default | Uso |
| --- | --- | --- |
| LOKI_PORT | 3100 | Puerto local publicado de Loki |
| PROMETHEUS_PORT | 9090 | Puerto local publicado de Prometheus |
| GRAFANA_PORT | 3030 | Puerto local publicado de Grafana (el 3000 del host suele estar ocupado) |
| GRAFANA_ADMIN_USER | admin | Usuario administrador de Grafana |
| GRAFANA_ADMIN_PASSWORD | admin | Contrasena administrador; cambiar en la VM |
| EXPORT_LOG_KEEP | 14 | Archivos de auditoria que conserva la rotacion |

## Dashboard provisionado

El dashboard se llama OCR y Search - Vision general, tiene el uid fijo
ocr-search-overview y se carga desde
`prototype/observability/grafana/dashboards/ocr-search-overview.json`. El
provider esta en `prototype/observability/grafana/provisioning/dashboards/dashboards.yml`
y monta esa carpeta en solo lectura.

El dashboard se actualiza cada 10 segundos y abre con un rango de los ultimos
30 minutos. Incluye una variable multi de servicio con los valores ocr-api,
ocr-relay, ocr-worker, acl, acl-service, search, search-api y search-indexer.*
(mas la opcion All) y dos variables de texto para correlation_id y job_id.

La edicion desde la interfaz queda deshabilitada (editable false en el JSON y
allowUiUpdates false en el provider). La fuente de verdad es el JSON versionado:
un cambio hecho en la UI se perderia en el siguiente arranque y no pasaria por
revision. Para cambiarlo se edita el archivo y se reinicia Grafana.

## Consultar logs en Grafana Explore

En Grafana, abra Explore y seleccione el datasource Loki. Ejemplos de LogQL:

```logql
{service="ocr-api"}
```

```logql
{service=~"ocr-api|acl-service|search-api|search-indexer.*"} |= "error"
```

```logql
{service="ocr-api"} | correlation_id="corr-test-123"
```

```logql
{service="ocr-api"} | job_id="job-test-456"
```

correlation_id, job_id y trace_id son structured metadata, no labels del
indice. Por eso se filtran con la sintaxis de pipe y aceptan expresiones
regulares:

```logql
{service=~".+"} | correlation_id=~".*corr-test.*" | job_id=~".*job-test.*"
```

## Correlacion de log a traza

El datasource de Loki tiene un campo derivado sobre trace_id que enlaza a
Tempo. En una linea de log con trace_id aparece el enlace Ver traza. El
recorrido inverso, de una traza a sus logs, esta configurado en Tempo con
tracesToLogsV2.

Si hace falta consultar a mano:

```logql
{service="ocr-api"} | trace_id="4bf92f3577b34da6a3ce929d0e0e4736"
```

## Metricas esperadas de las aplicaciones

El repositorio todavia no publica metricas propias: llegan con ocr-service#62
y search-service#8. Los paneles de aplicacion del dashboard se alimentan de
esta convencion y, hasta que exista, muestran No data. Es lo esperado.

| Metrica | Tipo | Labels | Uso |
| --- | --- | --- | --- |
| http_requests_total | counter | service, method, route, status_code | RPS y tasa de error 5xx |
| http_request_duration_seconds_bucket | histogram, segundos | service, method, route, status_code | Latencia de GET /v1/search y GET /v1/suggest |
| ocr_job_duration_seconds_bucket | histogram, segundos | service | Latencia de creacion y procesamiento de jobs OCR |

Los paneles de latencia calculan p50, p95 y p99 con histogram_quantile sobre
el bucket correspondiente. Los paneles de recursos usan cAdvisor y filtran por
la etiqueta container_label_com_docker_compose_service, que es la que expone
este entorno para los servicios ocr-api, ocr-worker, ocr-relay, acl y search.

### Convencion del label service en los tres dominios

La variable service del dashboard filtra tres dominios que hoy usan nombres
distintos para el mismo servicio; las opciones de la variable cubren ambos
conjuntos a proposito:

| Servicio | Label en logs (Loki) | Label en cAdvisor (compose) | Convencion metricas (#62, #8) |
| --- | --- | --- | --- |
| API OCR | ocr-api | ocr-api | ocr-api |
| Relay outbox | ocr-relay | ocr-relay | ocr-relay |
| Worker | ocr-worker | ocr-worker | ocr-worker |
| ACL | acl-service | acl | acl |
| API Busqueda | search-api | search-api | search |
| Indexer | search-indexer, search-indexer-amqp, search-indexer-consumer | search-indexer | search |

Los filtros usan regex ancladas (service=~"valor" exige coincidencia total,
no substring): por eso acl no coincide con acl-service en Loki y
search-indexer no coincide con search-indexer-consumer. La opcion
search-indexer.* de la variable cubre las tres variantes del indexer.

Regla para ocr-service#62 y search-service#8: al instrumentar, emitir el
label service con el MISMO nombre que el campo service del JsonLogger de cada
servicio (ocr-api, ocr-relay, ocr-worker, acl-service, search-api,
search-indexer). Si la convencion final difiere de la tabla anterior,
actualizar la tabla y las opciones de la variable service del dashboard en la
misma issue; no dejar que converjan por accidente en la revision de #65.

## Targets de Prometheus

| Target | Estado esperado |
| --- | --- |
| prometheus, cadvisor, node-exporter, loki, tempo, grafana | UP |
| rabbitmq | UP solo mientras corre el stack principal |
| ocr-api, acl, search | DOWN hasta ocr-service#62 y search-service#8 |

Los tres targets de aplicacion estan declarados a proposito aunque todavia no
respondan: asi el panel de salud muestra la brecha de forma visible.

## Enviar una traza de prueba OTLP

Tempo escucha OTLP gRPC en 4317 y OTLP HTTP en 4318, solo dentro de
capstone-network. Una forma rapida de probar es reutilizar el contenedor de
Grafana, que trae curl y ya esta en la red:

```bash
START_NS=$(date +%s%N)
END_NS=$((START_NS + 1000000000))
docker exec -i observability-grafana curl -s -X POST http://tempo:4318/v1/traces \
  -H 'Content-Type: application/json' \
  --data-binary @- <<EOF
{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"observability-test"}}]},"scopeSpans":[{"scope":{"name":"manual"},"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7","name":"test-span","kind":1,"startTimeUnixNano":"$START_NS","endTimeUnixNano":"$END_NS","status":{}}]}]}]}
EOF
```

Despues se busca la traza por su trace_id en Grafana Explore con el datasource
Tempo.

## Volcado de auditoria

El script `prototype/observability/scripts/export-logs.sh` consulta la API de
Loki y escribe un archivo JSONL por ejecucion en
`prototype/observability/logs/`. El nombre incluye fecha y hora UTC con
nanosegundos para que dos ejecuciones seguidas no se pisen. Despues rota los
archivos y conserva solo los ultimos EXPORT_LOG_KEEP (14 por defecto).

```bash
prototype/observability/scripts/export-logs.sh --service ocr-api --range 2h --limit 10000
```

```bash
EXPORT_LOG_KEEP=7 prototype/observability/scripts/export-logs.sh --range 24h
```

Opciones: --service (por defecto todos), --range (por defecto 1h), --limit (por
defecto 5000) y --keep (por defecto 14). El contenido de
`prototype/observability/logs/` no se versiona: el `.gitignore` local ignora
todo salvo su README y el propio `.gitignore`. Los logs de aplicacion no deben
contener datos sensibles (tokens, passwords, documentos completos ni datos
personales innecesarios); esa regla del AGENTS.md aplica antes de que la linea
llegue a Loki.

## Limitaciones conocidas

- cAdvisor y Node Exporter dan cifras fieles en Linux con Docker Engine. En
  Docker Desktop (Windows o Mac) quedan detras de una VM ligera: las metricas
  de contenedor son aproximadas y las de CPU, disco y red del host no
  representan al equipo.
- Promtail esta en fin de vida. La ruta de migracion es Grafana Alloy, que
  cubre la recoleccion de logs con el componente loki.source.docker. Se
  mantiene Promtail aqui porque es el mecanismo ya probado en este laboratorio.
- La retencion es de 7 dias en Prometheus, Loki y Tempo. Los volumenes estan
  dimensionados para una VM modesta, no para retencion historica.
- Los paneles de aplicacion muestran No data hasta que aterricen ocr-service#62
  y search-service#8. El panel de RabbitMQ solo tiene datos con el stack
  principal corriendo.
- El stack escucha solo en 127.0.0.1. El acceso remoto requiere tunel SSH.
- Socket de Docker: Promtail monta /var/run/docker.sock en solo lectura para el descubrimiento de contenedores. Aun en solo lectura, da acceso a la API del daemon y permite inspeccionar todos los contenedores del host. En la VM de Azure (ADR-0018) el stack comparte host con el resto de los servicios, por lo que este riesgo se acepta de forma explicita para el prototipo. La alternativa de endurecimiento es colocar un proxy de socket (por ejemplo tecnativa/docker-socket-proxy) que exponga solo los endpoints de lectura necesarios.
- Healthcheck de Loki: la imagen 3.x es distroless y no trae sh, curl ni wget, por lo que el healthcheck solo comprueba que el binario arranca (loki -version), no que acepte escrituras. Promtail puede quedar healthy mientras Loki aun no esta listo; Promtail reintenta el envio, asi que el efecto es marginal. Una sonda real contra /ready requeriria un sidecar o una prueba externa.

## Troubleshooting

- Permisos de volumenes: si Loki, Tempo, Prometheus o Grafana no arrancan por
  permisos, revise que permissions-init haya terminado. Se puede volver a
  ejecutar con docker compose up permissions-init.
- Puerto 3000 ocupado: Grafana se publica en 127.0.0.1:3030. Si tambien esta
  ocupado, cambie GRAFANA_PORT.
- Red inexistente: si aparece el error de que capstone-network no existe,
  creela con docker network create capstone-network.
- Dashboard no visible: revise los logs de Grafana y que el mount de
  `prototype/observability/grafana/dashboards` exista. El provider recarga cada
  30 segundos.
- Logs vacios: Promtail solo lee contenedores de capstone-network y descarta
  los que empiezan por observability-. Verifique que el contenedor de la
  aplicacion este en esa red.
- Paneles de CPU y memoria vacios pese a target cadvisor UP: revise el image
  store del Docker del host con docker info. Con el store de containerd
  (driver-type io.containerd.snapshotter.v1, default en Docker Engine
  reciente), cAdvisor v0.52.x no resuelve la capa de escritura de los
  contenedores y solo exporta el cgroup raiz, sin labels de compose. Se
  resolvio subiendo a v0.55.1, que soporta ese store. La version minima
  requerida es v0.53 o superior. Ademas, si el panel de memoria muestra datos
  pero el de CPU queda vacio, verifique que max_housekeeping_interval de
  cAdvisor sea menor o igual al scrape_interval de Prometheus (15s), para que
  existan al menos dos muestras dentro de la ventana de rate de un minuto.
- Paneles de colas RabbitMQ vacios pese a target rabbitmq UP: en RabbitMQ 3.13
  la ruta por defecto /metrics devuelve totales globales del broker sin la
  etiqueta queue. El job rabbitmq en `prototype/observability/prometheus/prometheus.yml`
  debe consultar /metrics/per-object para obtener el desglose por cola.
