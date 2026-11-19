# Estado y límites de la suite E2E de la Fase 1

- Fecha: 2026-11-19
- Alcance: entorno Docker Compose de la Fase 1 descrito en la issue de integración.
- Estado: suite E2E de Compose implementada y ejecutable sin casos omitidos. B1 quedó resuelto; B2 se mantiene como límite del contrato de eventos, no como bloqueo del flujo OCR.

## 1. Integraciones verificadas

### Autenticación JWT/Keycloak

- La API OCR valida JWT RS256 con JWKS remoto o local, issuer, audience, expiración y scope `ocr`: `src/jobs/presentation/auth/jwt-scope.guard.ts`, aplicado en `src/jobs/presentation/jobs.controller.ts`. La configuración vive en `src/shared/config/auth.config.ts`.
- La ACL valida JWT de entrada con scope `acl`, audience `acl-api`, issuer, expiración y firma: `../acl-service/src/acl/presentation/acl.guard.ts`, aplicado en `../acl-service/src/acl/presentation/acl.controller.ts`.
- La ACL obtiene tokens de salida con OAuth2 Client Credentials y los cachea: `../acl-service/src/adapters/tokens/oauth2-access-token.provider.ts`; su configuración está en `../acl-service/src/config/acl-config.ts`.
- El plugin de Paperless obtiene el token de la ACL por OAuth2 Client Credentials: `../paperless-legacy/src/paperless_acl_parser/token_provider.py` y `../paperless-legacy/src/paperless_acl_parser/config.py`.
- El contenedor de Keycloak y el realm están en `docker-compose.yml` y `keycloak/realm-export.json`. El realm incluye los clientes `acl-service` y `paperless-plugin` con secretos de desarrollo y los scopes `acl` y `ocr`.

### Object storage S3/MinIO (B1 resuelto)

- OCR implementa el puerto `ArtifactStorage` con `InMemoryArtifactStorage` y `S3ArtifactStorage`: `src/jobs/infrastructure/storage/s3-artifact-storage.ts`. El binding elige S3 cuando `S3_ENDPOINT` está definido y cae a memoria en caso contrario: `src/jobs/jobs.module.ts`.
- La ACL implementa `S3ArtifactStorage` con `@aws-sdk/client-s3`: `../acl-service/src/adapters/storage/s3-artifact-storage.ts`. La configuración se valida en `../acl-service/src/config/storage.config.ts` y el binding elige S3 con `S3_ENDPOINT` o falla de forma controlada sin él: `../acl-service/src/acl/acl.module.ts`.
- La ACL sube el documento de entrada, el contrato transporta solo `artifact_ref`, el Worker descarga por referencia y sube el PDF buscable como `outputs/{job_id}/archive.pdf`. El bucket compartido es `ocr-artifacts`.
- MinIO usa `ghcr.io/coollabsio/minio:RELEASE.2025-10-15T17-29-55Z` (ADR-0009) y el job `minio-init` crea el bucket. La API, el Worker y la ACL dependen de que `minio-init` termine.

### Logs JSON y correlación

- ACL, API, relay y Worker emiten logs JSON de una línea con `timestamp`, `level`, `service`, `message` y, cuando aplica, `correlation_id` y `job_id`.
- La ACL propaga el contexto con `AsyncLocalStorage`: `../acl-service/src/logging/log-context.ts` y `../acl-service/src/logging/json.logger.ts`.
- `npm run verify:logs` crea un job con `x-correlation-id` y comprueba que el mismo `correlation_id` y `job_id` aparecen en `ocr-api`, `ocr-relay` y `ocr-worker`. La suite Compose también verifica la correlación en `acl`, `ocr-api` y `ocr-worker` tras el camino feliz.

### Worker OCR y resiliencia

- El Worker consume `ocr.jobs.queue` con `prefetch=1` y ACK/NACK manual. Los errores inesperados van a `ocr.jobs.retry.queue`; los permanentes o agotados, a `ocr.jobs.dlq`.
- Con `OCR_ENGINE=scribe` el Worker ejecuta Scribe.js en un proceso hijo aislado. El runner rechaza PDFs con diccionario `/Encrypt` para clasificarlos como `ENCRYPTED_PDF` en lugar de aceptar texto vacío: `src/jobs/infrastructure/ocr/scribe-runner.mjs`.
- La ACL envuelve las llamadas al OCR y al almacenamiento en un circuit breaker (`opossum`). La suite Compose detiene `ocr-api`, provoca fallos consecutivos y verifica la apertura del breaker en los logs; después reinicia la ACL para restaurar el estado cerrado.

## 2. Límite vigente: B2

- El esquema persiste el resultado OCR en `ocr_job`: `result_text`, `result_page_count`, `result_warnings` y `error_message`, mediante `migrations/1794960000000-add-ocr-job-result-fields.ts` y `src/jobs/infrastructure/persistence/postgres/entities/ocr-job.entity.ts`.
- `GET /v1/ocr/jobs/{id}/result` devuelve el texto y el PDF buscable al monolito. Ese camino está cubierto por la suite Compose.
- El evento `OcrCompleted` no transporta el texto extraído; solo `job_id`, `artifact_ref`, `options`, `external_reference` y `correlation_id`: `src/jobs/domain/messages/ocr-completed.message.ts` y `src/jobs/application/mappers/job-message.mapper.ts`. El futuro servicio de Búsqueda deberá resolver `artifact_ref` o esperar un cambio de contrato.
- B2 no bloquea el camino feliz de Fase 1: la prueba valida texto y PDF buscable por HTTP y la publicación del evento en `ocr.events` con routing key `ocr.completed.v1`.

## 3. Límites del entorno

- `docker compose up -d --build --wait` construye la ACL y Paperless desde `../acl-service` y `../paperless-legacy`, y espera los healthchecks de los servicios de larga duración.
- Los jobs `ocr-migrate` y `minio-init` son de una sola ejecución; no tienen healthcheck propio y se verifican con `service_completed_successfully`.
- Kong se limita a un `kong.yml` mínimo de Fase 1: ruta raíz hacia Paperless, correlation-id, límite de tamaño y CORS. No se declaran rutas de Search ni claves JWT de prueba porque el Microservicio de Búsqueda es Fase 2.
- No se incluyen secretos reales. Los secretos de los clientes de Keycloak y las credenciales de MinIO son de desarrollo y están en el realm o en `.env.example`.

## 4. Suite E2E ejecutable

- Comando completo: `npm run test:e2e`. Ejecuta primero la suite de API (`test:e2e:api`) y después la suite Compose (`test:e2e:compose`).
- Arranque Compose: `test/e2e-compose/start-stack.sh` levanta `docker-compose.yml` y `docker-compose.local-build.yml` con `--wait` y `ocr-worker=1`. `E2E_COMPOSE_SKIP_UP=1`, `E2E_COMPOSE_BUILD=1` y `E2E_COMPOSE_BASE_ONLY=1` ajustan el arranque.
- Cobertura Compose: seguridad con Keycloak real (token inválido, token cruzado en API y ACL, token válido); rollback con `PAPERLESS_ACL_SCORE=0`; DLQ real con un artefacto ausente; camino feliz PDF -> texto + PDF buscable + `OcrCompleted` + correlación; documento cifrado -> `ENCRYPTED_PDF` + DLQ; apertura del circuit breaker de la ACL; y pool de dos réplicas del Worker.
- Evidencia de escalado: `npm run verify:scaling` escala a 2 réplicas, verifica `prefetch=1` y consumo en ambas, y vuelve a 1 salvo `KEEP_SCALE=1`. La suite Compose cubre el mismo escenario con `test/e2e-compose/worker-pool.compose-spec.ts`.

## 5. Pendiente fuera de Fase 1

1. Consumidor del Microservicio de Búsqueda y decisión sobre el contenido de `OcrCompleted` (B2).
2. Pruebas de caos no cubiertas: caída y recuperación del contenedor RabbitMQ con Worker y relay en ejecución, timeout de confirmación con un broker que deja de confirmar y crash del relay después de confirmar antes de marcar `PUBLISHED`.
