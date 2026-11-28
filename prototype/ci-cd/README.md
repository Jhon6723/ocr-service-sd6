# Consolidacion CI/CD y Automatizacion de Entorno (Laboratorio E.9)

Punto central auditable de automatizacion continua, composicion local reproducible, verificacion determinista de salud y despliegue declarativo en la nube para los cinco repositorios del capstone.

## Arquitectura multi-repositorio de CI/CD

En GitLab CI el archivo `.gitlab-ci.yml` debe residir obligatoriamente en la raiz de cada repositorio para que los runners lo detecten de forma automatica en eventos de Merge Request y de rama. Para facilitar la auditoria del Laboratorio E.9 sin romper esa convencion de plataforma, `prototype/ci-cd/pipelines/` conserva copias de referencia sincronizadas de los cinco pipelines reales, y la prueba `test/ci-pipeline.spec.ts` verifica en cada ejecucion que `prototype/ci-cd/pipelines/ocr-service.gitlab-ci.yml` permanezca identico byte a byte al `.gitlab-ci.yml` raiz.

### Flujo comun de tres etapas e inmutabilidad por digest

Los cinco repositorios comparten el mismo modelo de promocion inmutable en tres etapas secuenciales sin directivas needs ni allow_failure que salten la barrera de calidad:

```text
  [stage: build]                     [stage: test]                         [stage: deploy]
   build_image           --->   verify_code / unit_tests      --->         publish_image
(compila imagen candidata        + contratos HTTP E2E en proceso      (promueve por digest SHA-256
 con --provenance=false          + smoke_image (--network none)        con buildx imagetools create
 y exporta candidate.env)        (+ http_integration en legado)        hacia commit SHA y develop/latest)
```

1. Construccion candidata (build): el job build_image construye la imagen para linux/amd64 desactivando atestaciones variables, la publica bajo una etiqueta efimera de pipeline y extrae su referencia inmutable RepoDigests en el artefacto dotenv `candidate.env`.
2. Compuertas bloqueantes de calidad y contrato (test): todos los jobs de la etapa test corren sin allow_failure. Si falla el tipado, el linter, una prueba unitaria, el contrato HTTP/JWT en proceso o el arranque aislado del contenedor con red deshabilitada (`ci/smoke.sh`), el pipeline se detiene y la etapa deploy nunca se ejecuta.
3. Promocion inmutable sin reconstruccion (deploy): `ci/publish.sh` valida que la referencia recibida provenga del repositorio del proyecto con un digest SHA-256 de 64 caracteres hexadecimales y re-etiqueta exactamente ese manifiesto mediante docker buildx imagetools create hacia el SHA del commit (y hacia el alias develop o latest en ramas protegidas, nunca en pipelines de Merge Request), emitiendo `publication.env`.

### Mapa de los cinco pipelines y sus compuertas bloqueantes

| Repositorio | Pipeline real | Copia auditable en `prototype/ci-cd/` | Pruebas bloqueantes en etapa test | Imagen publicada en GitLab Container Registry |
| --- | --- | --- | --- | --- |
| ocr-service | `.gitlab-ci.yml` | `prototype/ci-cd/pipelines/ocr-service.gitlab-ci.yml` | typecheck, build, lint, Jest unitario + `test/ci-pipeline.spec.ts`, contratos HTTP/JWT E2E en proceso (`test/health.e2e-spec.ts` y `test/jobs.e2e-spec.ts` via test:e2e:api) y `ci/smoke.sh` | `.../group-01/ocr-service` |
| acl-service | `../acl-service/.gitlab-ci.yml` | `prototype/ci-cd/pipelines/acl-service.gitlab-ci.yml` | build, lint + fronteras arquitectonicas, `ci/pipeline.test.cjs`, Jest unitario + contratos HTTP/JWT E2E (`test/acl.e2e-spec.ts`, `test/health.e2e-spec.ts`, `test/keycloak.e2e-spec.ts`, `test/boot.e2e-spec.ts`) y `ci/smoke.sh` | `.../group-01/acl-service` |
| paperless-legacy | `../paperless-legacy/.gitlab-ci.yml` | `prototype/ci-cd/pipelines/paperless-legacy.gitlab-ci.yml` | pytest unitario del plugin y outbox de eventos, `ci/smoke_check.py` sin red e integracion HTTP real en contenedor (`ci/http_integration.py`) | `.../group-01/paperless-legacy` |
| search-service | `../search-service/.gitlab-ci.yml` | `prototype/ci-cd/pipelines/search-service.gitlab-ci.yml` | typecheck, build, lint, Jest unitario + contratos HTTP/JWT Supertest (`test/search.spec.ts`, `test/health.spec.ts`, `test/admin-api.spec.ts`, `test/indexer.e2e.spec.ts`, `test/backfill.e2e.spec.ts`, `test/dlq-redrive.e2e.spec.ts`) y `ci/smoke.sh` | `.../group-01/search-service` |
| search-front-end | `../search-front-end/.gitlab-ci.yml` | `prototype/ci-cd/pipelines/search-front-end.gitlab-ci.yml` | compilacion estricta Next.js standalone (npm run build) y `ci/smoke.sh` | `.../group-01/search-front-end` |

## Contenido de `prototype/ci-cd/`

| Ruta | Proposito |
| --- | --- |
| `prototype/ci-cd/README.md` | Guia arquitectonica y operativa de los pipelines, composicion local, sondas de salud y despliegue en Azure. |
| `prototype/ci-cd/local-stack.sh` | Script simetrico de arranque, parada en orden inverso y consulta de estado para el entorno local multi-repositorio. |
| `prototype/ci-cd/verify-stack-health.sh` | Verificacion determinista de contenedores e interfaces HTTP (liveness/readiness) reutilizable en local y en la VM de Azure. |
| `prototype/ci-cd/deploy.sh` | Despliegue declarativo pull-based por digest en la VM Linux de Azure con soporte de rollback inmediato (ADR-0018). |
| `prototype/ci-cd/pipelines/` | Copias de referencia sincronizadas de los cinco `.gitlab-ci.yml` del grupo. |

## Composicion local automatizada (`docker-compose.override.yml` y `prototype/ci-cd/local-stack.sh`)

El archivo `docker-compose.override.yml` en la raiz de `ocr-service/` es cargado de forma automatica por Docker Compose v2 al ejecutar comandos locales sin banderas explicitas de archivo. Resuelve tres fricciones historicas del entorno de desarrollo:

1. Configura PAPERLESS_OCR_EVENT_OUTBOX_DIR en paperless-webserver para que el mecanismo de fallback nativo deposite los eventos OcrCompleted en el volumen compartido.
2. Declara paperless-ocr-events conectado a RabbitMQ con su healthcheck heredado de webserver desactivado, evitando bloqueos en el arranque con espera.
3. Reinicia los perfiles de search-ui para que tanto la subida como la bajada estandar incluyan la mini UI sin requerir banderas adicionales ni dejar contenedores huerfanos.

Los flujos que pasan archivos Compose explicitos con la bandera de archivo (como `prototype/ci-cd/deploy.sh` sobre `docker-compose.prod.yml` o `test/e2e-compose/start-stack.sh`) ignoran el override automaticamente.

### Uso recomendado del orquestador local

Levantar todo el workspace integrado (OCR + legado + Search + observabilidad opcional) y ejecutar al final las sondas de salud:

```bash
# Arranque rapido con imagenes locales existentes + observabilidad
prototype/ci-cd/local-stack.sh up --with-observability

# Recompilando imagenes desde los repositorios hermanos
prototype/ci-cd/local-stack.sh up --build --with-observability

# Solo el stack de ocr-service (sin ../search-service)
prototype/ci-cd/local-stack.sh up --skip-search
```

Consultar estado de los tres proyectos Compose:

```bash
prototype/ci-cd/local-stack.sh status
```

Detener todo en orden inverso estricto (observabilidad -> search-service -> ocr-service) liberando la red compartida sin contenedores huerfanos:

```bash
prototype/ci-cd/local-stack.sh down

# Para eliminar tambien los volumenes de datos locales:
prototype/ci-cd/local-stack.sh down --volumes
```

## Verificacion determinista de salud (`prototype/ci-cd/verify-stack-health.sh`)

El script devuelve codigo de salida 0 unicamente cuando todos los contenedores esperados estan en ejecucion saludable (y los jobs one-shot ocr-migrate y minio-init terminaron con codigo 0) y todas las sondas HTTP responden dentro del presupuesto de tiempo:

- Keycloak: documento OIDC del realm paperless-ocr (HTTP 200).
- OCR API: sondas /health/live y /health/ready (HTTP 200 con estado ok).
- ACL: sondas internas /health/live y /health/ready (HTTP 200 con estado up, validando conectividad hacia OCR API).
- Kong Gateway: estado administrativo en 127.0.0.1:8003/status (HTTP 200).
- Paperless-ngx a traves de Kong: ruta raiz / (HTTP 200, 301 o 302).
- Search API a traves de Kong: sondas /v1/health y /v1/health/ready (HTTP 200 con estado ok, validando conectividad con Elasticsearch).
- Search UI a traves de Kong: ruta /search-ui (HTTP 200, 307 o 308).
- Observabilidad (cuando esta levantada o se exige con bandera): contenedores loki, promtail, prometheus, tempo, grafana, cadvisor y node-exporter saludables.

Ejecucion directa:

```bash
# Modo local completo
prototype/ci-cd/verify-stack-health.sh --mode local

# Exigiendo tambien la pila de observabilidad
prototype/ci-cd/verify-stack-health.sh --mode local --require-observability

# En la VM de Azure (invocado automaticamente al final de prototype/ci-cd/deploy.sh)
prototype/ci-cd/verify-stack-health.sh --mode prod
```

## Despliegue productivo en Azure (`prototype/ci-cd/deploy.sh`)

En la VM Ubuntu de Azure for Students (ADR-0018) no se clonan los repositorios ni se compila codigo: se copian `docker-compose.prod.yml`, `gateway/Caddyfile`, `gateway/kong.yml`, `keycloak/realm-export.json`, `.env` (a partir de `.env.production.example`) y la carpeta `prototype/ci-cd/`. El script autentica con un Deploy Token de solo lectura, renderiza los manifiestos con el dominio HTTPS real, descarga las imagenes fijadas por digest, reconcilia el stack, guarda el manifiesto en `deploys/` para rollback inmediato e invoca automaticamente `prototype/ci-cd/verify-stack-health.sh`:

```bash
# Despliegue o actualizacion por pull
./prototype/ci-cd/deploy.sh

# Reversion inmediata al manifiesto previo de digests verificados
./prototype/ci-cd/deploy.sh --rollback
```
