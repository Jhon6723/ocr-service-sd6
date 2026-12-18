# OCR Service

Microservicio OCR en NestJS y TypeScript con arquitectura de cuatro capas (API HTTP v1, Worker con Scribe.js, relay del outbox y CLI de administración) y orquestación central del capstone de modernización de Paperless-ngx (Kong Gateway, Keycloak, PostgreSQL, RabbitMQ, MinIO/S3, observabilidad y despliegue en Azure VM).

## Requisitos

- Node.js 20 para compilar y probar este repositorio en el host.
- Node.js 22 únicamente si se construye la ACL en el host (`../acl-service` declara Node 22); las imágenes Docker ya incluyen su runtime.
- npm y Docker Compose v2.
- Repositorios hermanos `../acl-service`, `../paperless-legacy`, `../search-front-end` y `../search-service` solo cuando se levanta compilando en local; en el modo de imágenes publicadas desde GitLab Container Registry basta con `ocr-service/` (y `../search-service` si se levanta el stack de búsqueda por separado).

## Instalación

```bash
npm install
```

## Stack completo con Docker Compose

El archivo `docker-compose.yml` raíz orquesta PostgreSQL, RabbitMQ, Keycloak, el almacenamiento S3-compatible, la ACL, Paperless-ngx, Kong, la API OCR, el relay del outbox, el Worker y la mini UI de búsqueda (ADR-0017). En desarrollo local, Docker Compose fusiona automáticamente `docker-compose.override.yml`, que inyecta PAPERLESS_OCR_EVENT_OUTBOX_DIR en el webserver, levanta el publicador de eventos de fallback paperless-ocr-events y habilita search-ui sin banderas manuales ni contenedores huérfanos al apagar. Las variables de desarrollo están documentadas en [`.env.example`](.env.example); cópielo a `.env` antes de ajustar valores:

Para logs, métricas y trazas del workspace, consulte el [stack de observabilidad](prototype/observability/README.md). Para la arquitectura multi-repositorio de pipelines, scripts de arranque/salud y despliegue en Azure, consulte [CI/CD y automatización](prototype/ci-cd/README.md).

```bash
cp .env.example .env
```

### Atajo recomendado: orquestador simétrico del workspace completo

Para levantar o detener en el orden correcto este repositorio junto con `../search-service` y, de forma opcional, `prototype/observability/`:

```bash
# Levanta OCR + legado + Search + observabilidad y ejecuta sondas de salud al final
prototype/ci-cd/local-stack.sh up --with-observability

# Verifica en cualquier momento contenedores y sondas HTTP de todo el stack
prototype/ci-cd/verify-stack-health.sh --mode local

# Apaga en orden inverso (observabilidad -> search-service -> ocr-service) sin huerfanos
prototype/ci-cd/local-stack.sh down
```

### Modo A: desde imágenes publicadas en GitLab Container Registry (pull sin build local)

Los cinco repositorios del grupo publican sus imágenes verificadas en el Container Registry privado de GitLab mediante el job publish_image (que genera el artefacto `publication.env` con el tag por commit, el alias develop o latest y el digest inmutable). La ruta del registro va siempre en minúsculas.

1. Autenticar Docker contra el registro privado de GitLab con un Personal Access Token o Deploy Token que tenga el alcance read_registry:

```bash
docker login registry.gitlab.com -u <usuario_gitlab>
```

2. Configurar en `.env` las imágenes publicadas de ACL, Paperless y la mini UI (puede usarse el alias develop o fijarse el digest sha256 reportado en `publication.env`):

```dotenv
ACL_IMAGE=registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/acl-service:develop
PAPERLESS_IMAGE=registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/paperless-legacy:develop
SEARCH_UI_IMAGE=registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/search-front-end:develop
```

3. Descargar las imágenes del registro y levantar el stack con la bandera sin compilación para no depender de los directorios hermanos:

```bash
# Descarga ACL, Paperless y la mini UI desde GitLab Container Registry
docker compose pull acl paperless-webserver search-ui

# Opcion 1 (100% pull): bajar tambien la imagen publicada de ocr-service y etiquetarla para el compose
docker pull registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/ocr-service:develop
docker tag registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/ocr-service:develop ocr-service:local

# Opcion 2 (hibrida): si prefiere compilar solo este repositorio local en lugar del pull anterior
# docker compose build ocr-api

# Levanta todos los contenedores sin compilar ../acl-service, ../paperless-legacy ni ../search-front-end
docker compose up -d --no-build --wait
```

### Modo B: compilación local desde repositorios hermanos

Manteniendo en `.env` los tags locales por defecto (capstone/acl-service:local, capstone/paperless-ngx-acl:local y capstone/search-ui:local), Docker Compose construye cada imagen desde `../acl-service`, `../paperless-legacy` y `../search-front-end`:

```bash
# Levanta todo el stack de ocr-service (incluye paperless-ocr-events y search-ui via docker-compose.override.yml)
docker compose up -d --build --wait
```

El archivo `docker-compose.local-build.yml` solo se conserva por compatibilidad con el arnés aislado de `test/e2e-compose/start-stack.sh` (que pasa banderas de archivo explícitas para levantar únicamente el subconjunto de Fase 1); para uso interactivo basta docker compose up -d --wait.

### Integración con el Microservicio de Búsqueda (Fase 2)

Una vez creada la red compartida capstone-network por el compose de `ocr-service/`, levante Elasticsearch, la API de búsqueda y el indexador desde `../search-service` usando el override `docker-compose.capstone.yml` (que conecta ambos procesos a capstone-network y apunta el indexador al RabbitMQ de OCR):

```bash
cd ../search-service

# Compilando desde el checkout local de search-service:
docker compose -f docker-compose.yml -f docker-compose.capstone.yml up -d --build elasticsearch search-api search-indexer

# O usando la imagen publicada en GitLab Container Registry sin compilar local:
docker pull registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/search-service:develop
docker tag registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/search-service:develop search-service-search-api
docker tag registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/search-service:develop search-service-search-indexer
docker compose -f docker-compose.yml -f docker-compose.capstone.yml up -d --no-build elasticsearch search-api search-indexer
```

Para detener el stack de OCR (detenga primero `prototype/observability/` y `../search-service` si los levantó manualmente, o use `prototype/ci-cd/local-stack.sh down`):

```bash
docker compose down --remove-orphans
```

Los valores por defecto son de desarrollo (credenciales de Keycloak, PostgreSQL, RabbitMQ y MinIO/S3). No use secretos reales en `.env` ni en el repositorio. El bucket S3-compatible se crea con el job minio-init; la API, el Worker y la ACL esperan a que termine.

### Variables de entorno

El archivo `.env.example` contiene la lista completa; este resumen agrupa las variables que cambian el comportamiento del stack:

| Grupo | Variables principales | Uso |
| --- | --- | --- |
| Imágenes y UI | ACL_IMAGE, PAPERLESS_IMAGE, SEARCH_UI_IMAGE, SEARCH_UI_BUILD_CONTEXT | Tags o digests del Container Registry para hacer pull, o tags locales para compilar desde los repositorios hermanos. |
| Mini UI de búsqueda | SEARCH_UI_KEYCLOAK_URL, SEARCH_UI_ALLOW_MANUAL_TOKEN | URL pública de Keycloak leída en runtime por Next.js y habilitación opcional del modo de token manual (ADR-0017; el override local la habilita sin perfil). |
| OCR PostgreSQL | `OCR_DB_NAME`, `OCR_DB_USER`, `OCR_DB_PASSWORD`, `OCR_DB_PORT` | Base `ocr` y puerto publicado `55432`; el compose construye `DATABASE_URL`. |
| RabbitMQ | `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS`, `RABBITMQ_PORT`, `RABBITMQ_MANAGEMENT_PORT` | Broker, consola de gestión y credenciales de desarrollo. |
| OCR API | `OCR_API_PORT`, `OCR_JWT_ISSUER`, `OCR_JWT_AUDIENCE`, `OCR_JWT_JWKS_URL` | Puerto de la API y validación JWT/JWKS con scope `ocr`. |
| ACL | `ACL_TIMEOUT_MS`, `ACL_POLL_INTERVAL_MS`, `ACL_JWT_*`, `OCR_OAUTH_*`, `OCR_MAX_FILE_BYTES` | Validación JWT de entrada, token de salida OAuth2 y timeout de polling al OCR. |
| S3/MinIO | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_FORCE_PATH_STYLE` | Bucket compartido por ACL, API y Worker; `minio-init` lo crea. |
| Paperless-ngx | `PAPERLESS_DB_PASSWORD`, `PAPERLESS_ADMIN_*`, `PAPERLESS_URL`, `PAPERLESS_CSRF_TRUSTED_ORIGINS`, `PAPERLESS_ACL_URL`, `PAPERLESS_ACL_SCORE`, `PAPERLESS_ACL_TIMEOUT`, `PAPERLESS_ACL_OAUTH_*` | Parser delgado, llamada OAuth2 a la ACL y origen público del gateway (evita el 403 CSRF de Django al entrar por Kong). |
| Keycloak | `KEYCLOAK_ADMIN`, `KEYCLOAK_ADMIN_PASSWORD`, `KEYCLOAK_HOSTNAME` | IdP y realm `paperless-ocr`. |
| Kong | `KONG_PROXY_PORT`, `KONG_ADMIN_PORT`, `KONG_LOG_LEVEL` | Gateway de borde (Fase 2): entrada única HTTP delante de Paperless-ngx y del Microservicio de Búsqueda. |
| Relay del outbox y conexión AMQP | OUTBOX_RELAY_POLL_INTERVAL_MS, OUTBOX_RELAY_BATCH_SIZE, OUTBOX_RELAY_MAX_ATTEMPTS, RABBITMQ_PUBLISH_TIMEOUT_MS, RABBITMQ_CONNECT_MAX_ATTEMPTS, RABBITMQ_CONNECT_INITIAL_DELAY_MS, RABBITMQ_CONNECT_MAX_DELAY_MS | Polling, tamaño de lote, timeout de confirmación y backoff exponencial de conexión inicial/reconexión AMQP para relay y Worker. |
| Búsqueda | SEARCH_OAUTH_*, SEARCH_UI_CLIENT_ID, SEARCH_DEMO_* | Credenciales de desarrollo del realm para el Microservicio de Búsqueda y la mini UI (Fase 2). |

### Realm Keycloak y credenciales de desarrollo

El realm paperless-ocr se define en `keycloak/realm-export.json` y se importa al crear el contenedor con el flag de importación; recrear el contenedor vuelve a importarlo desde cero, sin pasos manuales. Los clientes registrados son:

| Cliente | Tipo | Flujo | Token emitido |
| --- | --- | --- | --- |
| acl-service | Confidencial | Client Credentials | audience ocr-api, scope ocr — la ACL llama a la API OCR. |
| paperless-plugin | Confidencial | Client Credentials | audience acl-api, scope acl — el parser delgado llama a la ACL. |
| search-service | Confidencial | Client Credentials | audience search-api, scope search. |
| search-ui | Público | Authorization Code + PKCE (S256) | audience search-api, scope search — para la mini UI de búsqueda (ADR-0017). |

Los client scopes acl, ocr y search son scopes dedicados por superficie; en search además viven los mappers que agregan los claims user_id y groups a partir de los atributos de usuario paperless_user_id y paperless_groups, que el filtro de permisos del Microservicio de Búsqueda aplica conforme a ADR-0015.

Para desarrollo existe el usuario search-user con contraseña search-user-dev y atributos paperless_user_id igual a 2 y paperless_groups igual a [1], mapeados a la pk del usuario admin del legado (la pk 1 es el AnonymousUser interno de django-guardian), que permite probar el login OIDC de la mini UI y la búsqueda filtrada por permisos. El cliente search-ui tiene habilitado también el direct access grant únicamente como vía de prueba local sin navegador (ADR-0017); sus redirect URIs registradas cubren localhost:8000 (Kong), localhost:3000, localhost:3001 y localhost:8080. Las credenciales anteriores son de desarrollo y no representan secretos reales.

### Escalado del Worker

`ocr-worker` no publica puertos al host ni fija `container_name`, así que puede escalarse sin cambios:

```bash
docker compose up -d --scale ocr-worker=2 --wait
docker compose ps
```

Cada réplica declara `ocr.jobs.queue` con `prefetch=1` y emite logs JSON con `service=ocr-worker`; el nombre del contenedor distingue las réplicas. La verificación automatizada crea varios jobs, confirma que ambas réplicas procesaron al menos uno y vuelve a dejar una réplica (use `KEEP_SCALE=1` para conservar dos):

```bash
npm run verify:scaling
```

### Gateway Kong (Fase 2, ADR-0011)

Kong Gateway OSS 3.9.4 corre en modo DB-less como punto único de entrada HTTP del sistema dentro de `capstone-network`. La configuración declarativa vive en `gateway/kong.yml` y el contenedor la monta de solo lectura:

| Ruta por Kong (:8000) | Destino | Comentario |
| --- | --- | --- |
| GET /v1/search | search-api:3000 | Consulta del Microservicio de Búsqueda (rate-limiting 10 req/min por IP). |
| GET /v1/suggest | search-api:3000 | Sugerencias/autocompletado. |
| GET /v1/health* | search-api:3000 | Liveness y readiness del servicio de Búsqueda. |
| GET /search-ui y /search-ui/* | search-ui:3000 | Mini UI de búsqueda de solo lectura en Next.js con basePath /search-ui y strip_path desactivado (ADR-0017). |
| /* (cualquier otra) | paperless-webserver:8000 | SPA y API de Paperless-ngx (catch-all de menor prioridad; límite de body 20 MiB, alineado con OCR_MAX_FILE_BYTES). |

Políticas de borde declaradas: `correlation-id` (genera o propaga `X-Correlation-ID` y la devuelve en la respuesta — los servicios Nest la leen como `x-correlation-id` en sus logs JSON), `request-size-limiting` sobre el servicio de Paperless, `rate-limiting` local sobre el servicio de Búsqueda y `cors` global. No hay validación JWT ni consumidores en el borde: cada servicio destino valida el token contra el JWKS del realm (decisión 2026-11-19, ADR-0011).

Ambos upstreams tienen health checks activos y pasivos: Paperless se sondea con `GET /` y Búsqueda con `GET /v1/health/ready`, así que un upstream caído responde 503 desde Kong en lugar de enrutar a un servicio inservible.

El Microservicio de Búsqueda vive en el repositorio `search-service` y su `search-api` debe unirse a `capstone-network` (red externa compartida) para que Kong lo resuelva por DNS. Paperless-ngx ya está en la red por el propio compose.

Arranque y verificación:

```bash
docker compose up -d --wait kong            # kong espera a paperless-webserver
curl -i http://localhost:8000/              # SPA de Paperless via Kong
curl -i http://localhost:8000/v1/health     # health del servicio de Busqueda
curl -i http://localhost:8000/search-ui     # mini UI de busqueda (la levanta el override local por defecto)
```

Los cambios en `gateway/kong.yml` se aplican reiniciando el contenedor (DB-less no recarga en caliente): docker compose restart kong. La Admin API solo escucha en `127.0.0.1:8003` del host. En la respuesta se observa `X-Correlation-ID` (propagada si el cliente la envía) y los headers `X-RateLimit-*` en las rutas de búsqueda.

## Scripts

| Comando | Descripción |
| --- | --- |
| `npm run build` | Compila TypeScript en `dist/`. |
| `npm run build:watch` | Compila en modo observación. |
| `npm run lint` | Ejecuta ESLint sobre `src/` y `test/`. |
| `npm run lint:fix` | Ejecuta ESLint y aplica correcciones automáticas. |
| `npm test` | Ejecuta las pruebas unitarias con Jest. |
| `npm run test:cov` | Ejecuta las pruebas unitarias con cobertura. |
| `npm run typecheck` | Verifica tipos sin emitir archivos. |
| `npm run test:e2e` | Ejecuta la suite E2E de la API y después la suite E2E contra el stack Compose. |
| `npm run test:e2e:api` | Ejecuta solo las pruebas e2e de la API, sin contenedores. |
| `npm run test:e2e:compose` | Levanta el stack Compose y ejecuta la suite E2E contra los contenedores reales. |
| `npm run test:integration` | Ejecuta las pruebas de integración contra PostgreSQL y RabbitMQ. |
| `npm run verify:logs` | Verifica el correlation_id de punta a punta en API, relay y Worker. |
| `npm run verify:scaling` | Escala el Worker a 2 réplicas y verifica que ambas consumen de `ocr.jobs.queue`. |
| `npm run start:relay` | Inicia el relay del outbox con el publicador RabbitMQ. |
| `npm run migration:run` | Aplica las migraciones pendientes con ts-node. |
| `npm run migration:revert` | Revierte la última migración aplicada con ts-node. |
| `npm run migration:show` | Muestra el estado de las migraciones con ts-node. |
| `npm run migration:run:prod` | Aplica las migraciones desde `dist/`, sin devDependencies. |
| `npm run migration:revert:prod` | Revierte la última migración desde `dist/`, sin devDependencies. |
| `npm run migration:show:prod` | Muestra el estado desde `dist/`, sin devDependencies. |

## Base de datos y migraciones

Las migraciones viven en `migrations/` y usan el DataSource de CLI en `src/shared/config/data-source.ts`. La configuración mantiene `synchronize` y `migrationsRun` en `false`: el esquema solo cambia por migraciones y la API o el Worker no las ejecutan al arrancar.

La base local se levanta con el `docker-compose.yml` de la raíz:

```bash
docker compose up -d postgres
```

El DataSource exige `DATABASE_URL`. Para el compose local:

```bash
export DATABASE_URL=postgres://ocr:ocr@localhost:55432/ocr
```

### Desarrollo

Con `ts-node` disponible (devDependencies):

```bash
npm run migration:run
npm run migration:revert
npm run migration:show
```

### Producción

`npm run build` compila la API y el Worker en `dist/` y las migraciones en `dist/migrations/`. Los scripts de producción usan solo los archivos compilados y el binario `typeorm` (dependencia de producción), sin ts-node:

```bash
npm run build
npm run migration:run:prod
npm run migration:revert:prod
npm run migration:show:prod
```

Una imagen que copie `dist/`, `package.json` y las dependencias de producción puede ejecutar `npm run migration:run:prod` como proceso administrativo aparte. La API y el Worker no ejecutan migraciones al arrancar porque `migrationsRun` sigue en `false`.

`migration:run` crea `ocr_job`, `outbox_message` y `processed_message` en una base vacía. `migration:revert` elimina esas tablas. Para detener la base:

```bash
docker compose down
```

Para eliminar también el volumen de datos:

```bash
docker compose down -v
```

### RabbitMQ local y topología

El compose incluye RabbitMQ 3.13 con consola de gestión en el puerto 15672:

```bash
docker compose up -d rabbitmq
```

Exporte la URL AMQP con el usuario y la contraseña configurados en el compose. No repita credenciales reales en documentación, logs ni repositorio:

```bash
export RABBITMQ_URL='amqp://<usuario>:<contraseña>@localhost:5672'
```

La topología canónica de ADR-0006 es:

| Elemento | Configuración |
| --- | --- |
| `ocr.jobs` | Exchange `direct` durable; enruta `ocr.job.queued.v1` a `ocr.jobs.queue`. |
| `ocr.jobs.queue` | Quorum queue durable con DLX `ocr.jobs.dlx` y routing key de fallo `ocr.jobs.failed`. |
| `ocr.jobs.retry.queue` | Quorum queue durable con TTL fijo de 5000 ms; al expirar devuelve el mensaje a `ocr.jobs` con `ocr.job.queued.v1`. |
| `ocr.jobs.dlx` | Exchange `direct` durable; enruta `ocr.jobs.failed` a `ocr.jobs.dlq`. |
| `ocr.jobs.dlq` | Quorum queue durable para errores permanentes o intentos agotados. |
| `ocr.events` | Exchange `topic` durable; publica `ocr.completed.v1`. |

Los mensajes `JobQueued` usan el header `x-attempt` y viajan como persistentes con `contentType=application/json`. `OcrCompleted` usa `type=OcrCompleted`, `x-schema-version: 1` y `messageId` igual al `id` del outbox. Los nombres anteriores (`ocr.commands`, `ocr.job.queue`, `ocr.retry`, `ocr.job.retry`, `ocr.dlx`, `ocr.job.dead` y `ocr.job.completed`) no forman parte de la topología vigente.

Si el broker de desarrollo conserva colas con nombres o argumentos anteriores, elimínelas o recréelas antes de arrancar; `assertQueue` falla con `PRECONDITION_FAILED` cuando los argumentos no coinciden. No borre colas con mensajes que deban conservarse.

El relay valida RABBITMQ_URL y RABBITMQ_PUBLISH_TIMEOUT_MS (entero positivo, por defecto 5000) al arrancar, y el Worker valida RABBITMQ_URL. Ambos procesos aplican backoff exponencial con jitter en la conexión inicial y reconectan automáticamente la sesión AMQP ante caídas transitorias del broker (controlado por las variables RABBITMQ_CONNECT_MAX_ATTEMPTS, RABBITMQ_CONNECT_INITIAL_DELAY_MS y RABBITMQ_CONNECT_MAX_DELAY_MS).

### Pruebas de integración

Las pruebas de integración usan una base separada `ocr_test` en el PostgreSQL del compose y el RabbitMQ local. El usuario `ocr` puede crear la base:

```bash
docker compose up -d postgres rabbitmq
docker exec ocr-service-postgres psql -U ocr -d postgres -c "CREATE DATABASE ocr_test"
export DATABASE_URL=postgres://ocr:ocr@localhost:55432/ocr_test
export RABBITMQ_URL='amqp://<usuario>:<contraseña>@localhost:5672'
npm run migration:run
npm run test:integration
```

Las pruebas truncan `processed_message`, `outbox_message` y `ocr_job` antes de cada caso y eliminan/redeclaran las colas canónicas antes de cada prueba AMQP. No apunte estas suites a una base o a un broker con datos que se quieran conservar. Sin `DATABASE_URL` se omite la suite PostgreSQL; sin `RABBITMQ_URL` se omite la suite AMQP. `npm test` no ejecuta estas suites.

La suite `keycloak.integration-spec.ts` valida el guard JWT/JWKS contra un IdP real y se omite a menos que se configuren:

```bash
docker compose up -d keycloak
export KEYCLOAK_ISSUER=http://localhost:8081/realms/paperless-ocr
export KEYCLOAK_OCR_CLIENT_ID=acl-service
export KEYCLOAK_OCR_CLIENT_SECRET=acl-service-dev-secret
export KEYCLOAK_ACL_CLIENT_ID=paperless-plugin
export KEYCLOAK_ACL_CLIENT_SECRET=paperless-plugin-dev-secret
npm run test:integration
```

## Entradas

Los comandos de inicio usan los archivos compilados en `dist/`, por lo que primero debe ejecutarse `npm run build`.

### API

```bash
npm run start:api
```

Inicia la aplicación HTTP de NestJS. El puerto se toma de `PORT`; si no está definido se usa `3000`. Solo se aceptan enteros entre `1` y `65535`; un valor inválido impide el inicio.

Healthchecks:

- `GET /health/live` responde `200` con `{ "status": "ok" }`.
- `GET /health/ready` responde `200` con `{ "status": "ok" }` cuando las dependencias con sonda responden; hoy verifica la conectividad del object storage cuando `S3_ENDPOINT` está configurado (HeadBucket). Si el almacenamiento no responde devuelve `503` con el detalle de la dependencia.

`/health/live` comprueba únicamente que la aplicación está iniciada; no verifica PostgreSQL ni RabbitMQ.

Endpoints OCR:

- `POST /v1/ocr/jobs` crea un trabajo y responde `202`.
- `GET /v1/ocr/jobs/:id` devuelve el estado público.
- `GET /v1/ocr/jobs/:id/result` devuelve el resultado si el trabajo está en `SUCCEEDED`.

El contrato completo está en [`docs/openapi-ocr-v1.yaml`](docs/openapi-ocr-v1.yaml).

Ejemplo de creación:

```bash
curl -i -X POST http://localhost:3000/v1/ocr/jobs \
  -H 'Content-Type: application/json' \
  -d '{
    "artifact_ref": "documents/sample.pdf",
    "options": { "language": "spa" },
    "external_reference": "paperless-demo-001",
    "correlation_id": "demo-001"
  }'
```

Reglas del contrato:

- `artifact_ref` identifica el documento de entrada; la API no recibe binarios.
- `external_reference` debe estar presente y acepta `string | null`.
- `correlation_id` es opcional; si falta, el servicio genera uno.
- `GET /result` devuelve `409` mientras el trabajo está en `PENDING`, `QUEUED` o `PROCESSING`.
- `GET /result` devuelve `404` si el trabajo no existe.
- `DEAD_LETTERED` se expone como `FAILED`, conservando `error_code`.
- En los mensajes `JobQueued` y `OcrCompleted` se conservan los cinco campos obligatorios de ADR-0006. Como el ADR exige `external_reference` como cadena, un valor HTTP `null` se representa en el mensaje como cadena vacía.

#### Autenticación JWT/JWKS (ADR-0012)

Los endpoints `POST /v1/ocr/jobs` y `GET /v1/ocr/jobs*` exigen un bearer token RS256 emitido por Keycloak con audience `ocr-api` y scope `ocr`. El guard valida firma contra el JWKS del realm, issuer, audience, expiración y scope, y expone el `client_id`/`sub` del llamante en la request para auditoría. `/health/*` queda fuera del guard.

| Variable | Descripción |
| --- | --- |
| `OCR_JWT_ISSUER` | Issuer del realm, por ejemplo `http://localhost:8081/realms/paperless-ocr`. Obligatoria cuando se configura un JWKS. |
| `OCR_JWT_AUDIENCE` | Audience requerida; por defecto `ocr-api`. |
| `OCR_JWT_JWKS_URL` | Endpoint JWKS remoto (Keycloak en compose o producción). |
| `OCR_JWT_JWKS_JSON` | Documento JWKS embebido en JSON para el modo local de pruebas: la validación de firma, issuer, audience, expiración y scope sigue siendo real, solo cambia el origen de la clave pública. |

Las reglas de fallo son cerradas: token ausente, firma inválida, issuer/audience incorrectos o expiración responden `401` con `UNAUTHORIZED`; un token válido sin el scope `ocr` responde `403` con `FORBIDDEN`; y sin material de claves configurado la superficie responde `503` con `AUTH_NOT_CONFIGURED` en lugar de quedar abierta. Un token emitido para la superficie de la ACL (audience `acl-api`, scope `acl`) es rechazado — defensa en profundidad entre credenciales.

Ejemplo con el realm de docker-compose:

```bash
TOKEN=$(curl -s -X POST http://localhost:8081/realms/paperless-ocr/protocol/openid-connect/token \
  -d grant_type=client_credentials \
  -d client_id=acl-service \
  -d client_secret=acl-service-dev-secret | jq -r .access_token)

curl -i http://localhost:3000/v1/ocr/jobs/<job-id> \
  -H "Authorization: Bearer $TOKEN"
```

#### Object storage S3-compatible (ADR-0009)

El almacenamiento de binarios sigue el patrón claim check: la ACL sube el documento de entrada, el contrato transporta solo `artifact_ref` y el Worker descarga por referencia y sube el PDF buscable como `outputs/{job_id}/archive.pdf`. La ACL y el Worker enlazan el adaptador S3 real (`@aws-sdk/client-s3`) cuando `S3_ENDPOINT` está configurado; sin esa variable la API y el Worker mantienen el adaptador in-memory para pruebas, mientras la ACL falla de forma controlada porque el claim check compartido es obligatorio.

| Variable | Descripción |
| --- | --- |
| `S3_ENDPOINT` | Endpoint S3, por ejemplo `http://localhost:9000` para el MinIO del compose. |
| `S3_BUCKET` | Bucket compartido de artefactos; el compose lo crea como `ocr-artifacts`. |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | Credenciales del almacenamiento. |
| `S3_REGION` | Región de firma; por defecto `us-east-1` (MinIO la ignora). |
| `S3_FORCE_PATH_STYLE` | Direccionamiento path-style para almacenes autoalojados; por defecto `true`. Usar `false` con S3 gestionado virtual-hosted. |

El compose levanta MinIO en los puertos 9000 (API) y 9001 (consola) con credenciales minioadmin/minioadmin por defecto, configurables vía `S3_ACCESS_KEY`/`S3_SECRET_KEY`. Como MinIO dejó de publicar imágenes oficiales, se usa la compilación comunitaria ghcr.io/coollabsio/minio fijada a RELEASE.2025-10-15T17-29-55Z; el servicio minio-init crea el bucket automáticamente con mc.

### Worker

```bash
npm run start:worker
```

Inicializa el contexto de NestJS del Worker, valida `RABBITMQ_URL`, declara la topología AMQP y consume `ocr.jobs.queue` con `prefetch=1` y ACK/NACK manual. Los errores inesperados durante el procesamiento (p. ej. una caída temporal de PostgreSQL) republican el mensaje en `ocr.jobs.retry.queue` para su reintento con backoff; los mensajes con formato inválido o cuyo job no existe o no es procesable se envían a la DLQ. Ante `SIGINT` o `SIGTERM` cancela el consumidor, espera el trabajo en curso y cierra el canal y la conexión. Con `OCR_ENGINE=scribe` (valor del compose) el consumidor ejecuta Scribe.js en un proceso hijo aislado mediante `ScribeOcrEngine`; sin la variable se usa el adaptador `UnavailableOcrEngine` que falla controlado. El almacenamiento sigue la misma selección por entorno: S3 real con `S3_ENDPOINT` o el adaptador in-memory del scaffold cuando no está configurado. Antes de invocar a Scribe, el runner rechaza PDFs con diccionario `/Encrypt` para que un documento protegido termine como `ENCRYPTED_PDF` en la DLQ en lugar de producir texto vacío.

### Relay del outbox

```bash
npm run start:relay
```

Proceso independiente que lee `outbox_message` en `PENDING` con `FOR UPDATE SKIP LOCKED`, procesa hasta `OUTBOX_RELAY_BATCH_SIZE` filas ordenadas por `created_at` y marca `PUBLISHED` con `published_at` solo después de que RabbitMQ confirma la publicación. El `messageId` es el `id` de la fila del outbox. Para `JobQueued`, el `attempt` es `ocr_job.attempts + 1` y viaja como `x-attempt`: el primer intento se publica en `ocr.jobs`; los intentos mayores se envían directamente a `ocr.jobs.retry.queue`, que los devuelve a `ocr.jobs` tras 5000 ms. `OcrCompleted` se publica en `ocr.events` con routing key `ocr.completed.v1`, `type=OcrCompleted` y `x-schema-version: 1`.

Si la publicación falla o vence `RABBITMQ_PUBLISH_TIMEOUT_MS`, incrementa `attempts` y deja la fila `PENDING`, o la marca `FAILED` cuando `attempts >= OUTBOX_RELAY_MAX_ATTEMPTS`. Un fallo detiene el lote; las filas restantes se reintentan en el siguiente polling.

Variables con valores por defecto: `OUTBOX_RELAY_POLL_INTERVAL_MS=1000`, `OUTBOX_RELAY_BATCH_SIZE=10`, `OUTBOX_RELAY_MAX_ATTEMPTS=5` y `RABBITMQ_PUBLISH_TIMEOUT_MS=5000`. Deben ser enteros positivos; un valor inválido impide el arranque. `DATABASE_URL` y `RABBITMQ_URL` son obligatorias para este proceso. `start:relay` ya usa el publicador RabbitMQ real y no falla por falta de publicador.

### Administración

```bash
npm run admin -- <comando>
```

Inicializa el contexto de NestJS de administración y ejecuta el comando indicado.

| Comando | Descripción |
| --- | --- |
| `stale-jobs [--max-age-minutes N]` | Lista en JSON los jobs en `QUEUED` sin cambios desde hace más de N minutos (por defecto 15). Sirve para detectar jobs cuyo mensaje se perdió o fue a la DLQ. Requiere `DATABASE_URL`. |
| `list-dlq [--limit N]` | Inspecciona los mensajes de `ocr.jobs.dlq` sin eliminarlos (límite por defecto 10). Requiere `RABBITMQ_URL`. |
| `redrive-dlq [--limit N]` | Reencola mensajes de la DLQ a través de `ocr.jobs.retry.queue` para que el Worker los reprocese (límite por defecto 100). Requiere `RABBITMQ_URL`. |
| `reemit-search-events [--date-from ISO] [--date-to ISO] [--limit N] [--dry-run]` | Backfill hacia search-service: re-emite los eventos `OcrCompleted` de los jobs `SUCCEEDED` de la ventana al espejo HTTP `POST /v1/events/ocr-completed`. El `event_id` es el `id` del outbox (re-emisión idempotente: search responde `DUPLICATE` sin reindexar). Requiere `DATABASE_URL` y las variables `SEARCH_*` de abajo. |
| `reconcile-search [--date-from ISO] [--date-to ISO] [--limit N] [--dry-run]` | Reconciliación por ventana temporal: compara los `external_reference` `SUCCEEDED` contra los IDs indexados de search-service (`GET /v1/admin/indexed-documents`) y re-emite solo los faltantes. `--dry-run` solo reporta. Mismos requisitos que `reemit-search-events`. |

Los comandos de backfill/reconciliación reconstruyen el cuerpo enriquecido ADR-0015 desde `ocr_job` (`result_text`, `result_ref`, `result_page_count`), fuente de verdad del resultado OCR; `metadata` y `created_at` documental se propagan desde el payload registrado en la outbox. Jobs `SUCCEEDED` sin `external_reference` o sin `result_ref` se reportan en `skipped` y no se reemiten. Requieren un cliente de servicio en el realm con scope `search:admin` (Keycloak): `SEARCH_SERVICE_URL` (por ejemplo `http://localhost:3000` o la ruta Kong `/search-api`), `SEARCH_TOKEN_URL` (endpoint token del realm), `SEARCH_CLIENT_ID` y `SEARCH_CLIENT_SECRET`.

## Estado actual

El proyecto incluye:

- Estructura de cuatro capas: dominio, aplicación, presentación e infraestructura.
- Dominio de `OcrJob` con estados y transiciones encapsuladas.
- `OcrJobResult` embebido en `OcrJob` con `resultRef`, `text`, `pageCount` y `warnings`.
- Siete códigos estables de error, incluido `INVALID_REQUEST`.
- Contratos `JobQueued` y `OcrCompleted` con los cinco campos de ADR-0006.
- Casos de uso `CreateJobUseCase`, `GetJobStatusUseCase`, `GetJobResultUseCase` y `ProcessJobUseCase`.
- `JobsController`, DTOs, mapeo de estados públicos y contrato HTTP OCR v1.
- Módulo de composición con adaptadores productivos seleccionados por entorno (PostgreSQL, RabbitMQ, S3/MinIO, Scribe.js y Keycloak JWKS) y respaldo in-memory para pruebas unitarias.
- Persistencia PostgreSQL opcional de `ocr_job`, `outbox_message` y `processed_message` con TypeORM y transacciones, activa cuando `DATABASE_URL` está definida; el resultado OCR (texto, páginas y warnings) se guarda en `ocr_job`.
- Relay del outbox con polling, `FOR UPDATE SKIP LOCKED`, publisher confirms, timeout de publicación, reintentos acotados y entrada `start:relay` separada.
- Publicador `amqplib` y consumidor AMQP alineados con la topología y los contratos de ADR-0006, con deduplicación por `messageId` y cierre ordenado.
- Entradas separadas para API, Worker, relay y administración.
- Healthchecks básicos de la API.
- Logs JSON de una línea con `correlation_id` y `job_id` en ACL, API, relay y Worker.
- Pruebas unitarias, arquitectónicas, e2e de API y e2e de Compose.

Los adaptadores in-memory solo sirven para pruebas y para ejecutar el servicio sin infraestructura externa: los caminos reales se seleccionan por entorno — PostgreSQL con DATABASE_URL, RabbitMQ con RABBITMQ_URL, S3-compatible con S3_ENDPOINT y Scribe.js con OCR_ENGINE=scribe. Sin esas variables el motor temporal falla de forma controlada con ENGINE_UNAVAILABLE.

El Worker consume mensajes reales y ejecuta `ProcessJobUseCase` con los adaptadores seleccionados por entorno. El resultado OCR se persiste en PostgreSQL (texto, páginas y warnings). La suite de Compose cubre el camino feliz con texto y PDF buscable, la publicación de `OcrCompleted`, la correlación en ACL/API/Worker (`verify:logs` añade el relay), seguridad con Keycloak, rollback, DLQ, documento cifrado, apertura del circuit breaker y consumo con dos réplicas del Worker. El evento OcrCompleted ya transporta el cuerpo enriquecido de ADR-0015 (result_text, result_ref y metadatos documentales), que el indexador del Microservicio de Búsqueda consume desde search.indexing enlazada a ocr.events. La integración AMQP cubre topología, confirms, enrutamiento de reintento, deduplicación y cierre ordenado.

Quedan NO verificados: la caída y recuperación real del contenedor RabbitMQ con worker y relay en ejecución, el timeout de confirmación con un broker que acepta la conexión pero deja de confirmar, y el crash del relay después de confirmar y antes de marcar PUBLISHED. La reconexión automática AMQP con backoff exponencial ya está implementada en relay y Worker (variables RABBITMQ_CONNECT_MAX_ATTEMPTS, RABBITMQ_CONNECT_INITIAL_DELAY_MS y RABBITMQ_CONNECT_MAX_DELAY_MS); lo pendiente es ejercitarla en una caída real del contenedor del broker, no reiniciar el proceso manualmente.

`maxAttempts` del job no se persiste: el relay usa `outbox_message.attempts` y su propio máximo configurable, no el `maxAttempts` del job.

## Pruebas

Unitarias y arquitectónicas:

```bash
npm test
```

Suite E2E completa: primero la API sin contenedores (NestJS real desde `AppModule` y `supertest`) y después el stack Compose real:

```bash
npm run test:e2e
```

Solo la API, sin contenedores:

```bash
npm run test:e2e:api
```

Integración contra PostgreSQL y RabbitMQ locales (requiere las variables descritas en la sección de migraciones):

```bash
npm run test:integration
```

E2E contra el stack Compose real:

```bash
npm run test:e2e:compose
```

El script de arranque levanta el stack con `--wait` y `ocr-worker=1`. Variables opcionales:

- `E2E_COMPOSE_SKIP_UP=1`: no levanta el stack; ejecuta Jest contra el stack que ya está corriendo.
- `E2E_COMPOSE_BUILD=1`: agrega `--build` al arranque.
- `E2E_COMPOSE_BASE_ONLY=1`: usa solo `docker-compose.yml`, sin el override local.

La suite cubre seguridad con Keycloak real (token inválido, scope/audience cruzado y token válido), rollback del parser con `PAPERLESS_ACL_SCORE=0`, DLQ de RabbitMQ, camino feliz con texto y PDF buscable, correlación de logs, documento cifrado, apertura del circuit breaker y pool de dos Workers. No se simulan S3, texto OCR ni resultados; los detalles del entorno están en [`docs/bloqueos-e2e-fase1.md`](docs/bloqueos-e2e-fase1.md).

Verificación del correlation_id de punta a punta:

```bash
npm run verify:logs
```

Verificación del escalado del Worker:

```bash
npm run verify:scaling
```

## Transición y migración OCR

La estrategia principal de #53 es Expand–Migrate–Contract con backfill selectivo, sin escritura dual por defecto. El ownership, las puertas de corte, la idempotencia y los runbooks están en [ADR-0013](docs/adr/0013-emc-migracion-ocr.md).

El ADR registra el diseño de la transición, no una migración ejecutada: el backfill y el rollback operacional de #53 siguen condicionados a las evidencias del lado de Paperless-ngx en #52. En el servicio, los caminos productivos ya están integrados y se seleccionan por entorno — PostgreSQL (`DATABASE_URL`), RabbitMQ (`RABBITMQ_URL`), object storage S3-compatible (`S3_ENDPOINT`, [ADR-0009](docs/adr/0009-object-storage-s3.md)) y Scribe.js (`OCR_ENGINE=scribe`) — con evidencia en la suite de Compose (camino feliz con texto y PDF buscable, publicación de `OcrCompleted`, seguridad con Keycloak, rollback, DLQ, documento cifrado, apertura del circuit breaker y dos réplicas del Worker). Los adaptadores in-memory quedan únicamente como respaldo para pruebas y para desarrollo sin infraestructura; no deben presentarse como persistencia, broker, storage ni motor OCR productivos en las evidencias de #52/#53.

En el workspace del curso, el documento y las evidencias del Laboratorio E.7 se mantienen en `../laboratories/lab_7/`, fuera de este repositorio desplegable. La ADR conserva aquí la decisión de arquitectura; el cierre de #52/#53 requiere los ensayos y las reflexiones correspondientes.
