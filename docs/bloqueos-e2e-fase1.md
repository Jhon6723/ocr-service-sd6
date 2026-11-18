# Bloqueos de la suite E2E de la Fase 1

- Fecha: 2026-11-18
- Alcance: entorno Docker Compose de la Fase 1 descrito en la issue de integración.
- Estado: suite E2E de Compose implementada. Los casos bloqueados por B1/B2 se mantienen con `it.skip` y justificación; este documento registra los límites que impiden cerrarlos.

## 1. Lo que ya existe

### Autenticacion JWT/Keycloak

- La API OCR valida JWT RS256 con JWKS remoto o local, issuer, audience, expiracion y scope `ocr`: `src/jobs/presentation/auth/jwt-scope.guard.ts:26-113`, aplicado en `src/jobs/presentation/jobs.controller.ts:30-33`. La configuracion vive en `src/shared/config/auth.config.ts:27-73` y la dependencia `jose` esta en `package.json:34`.
- La ACL valida JWT de entrada con scope `acl`, audience `acl-api`, issuer, expiracion y firma: `../acl-service/src/acl/presentation/acl.guard.ts:18-107`, aplicado en `../acl-service/src/acl/presentation/acl.controller.ts:25-26`.
- La ACL obtiene tokens de salida con OAuth2 Client Credentials y los cachea: `../acl-service/src/adapters/tokens/oauth2-access-token.provider.ts:13-103`; su configuracion esta en `../acl-service/src/config/acl-config.ts:182-285`.
- El plugin de Paperless obtiene el token de la ACL por OAuth2 Client Credentials: `../paperless-legacy/src/paperless_acl_parser/token_provider.py:32-132` y `../paperless-legacy/src/paperless_acl_parser/config.py:60-69`.
- El MR !9 dejo el contenedor de Keycloak y el realm en `docker-compose.yml:52-81` y `keycloak/realm-export.json`. El realm incluye los clientes `acl-service` y `paperless-plugin` con secretos de desarrollo (`keycloak/realm-export.json:256-266` y `419-429`) y los scopes `acl` y `ocr` (`keycloak/realm-export.json:1062` y `1224`).
- El MR !9 no dejo `docker/` ni `.env.example` en la raiz de `ocr-service`; este trabajo agrega ambos, el Compose completo, el override local y los healthchecks.

## 2. Bloqueos

### B1. Adaptador S3/MinIO: OCR implementado, ACL pendiente (#45)

- En OCR el puerto `ArtifactStorage` tiene dos implementaciones: `InMemoryArtifactStorage` (`src/jobs/infrastructure/in-memory/in-memory-artifact-storage.ts:8-36`) y `S3ArtifactStorage` (`src/jobs/infrastructure/storage/s3-artifact-storage.ts:16-76`). El binding elige S3 cuando `S3_ENDPOINT` esta definido y cae a memoria en caso contrario: `src/jobs/jobs.module.ts:47-53`. La configuracion se valida en `src/shared/config/storage.config.ts:25-57` y el cliente `@aws-sdk/client-s3` esta en `package.json:29`.
- El MR !10 dejo MinIO en Compose, el job `minio-init` que crea el bucket y el adaptador S3 con `put`/`get`/`ping`. El ADR-0009 quedo Aceptado: `docs/adr/0009-object-storage-s3.md:3`.
- En la ACL la interfaz existe (`../acl-service/src/adapters/storage/artifact-storage.ts:1-14`), pero el binding sigue usando `UnconfiguredArtifactStorage`, que falla con 503: `../acl-service/src/acl/acl.module.ts:65-74` y `../acl-service/src/adapters/storage/unconfigured-artifact-storage.ts:13-28`.
- Consecuencia: el Worker puede subir el PDF resultante y la API puede leerlo desde MinIO, pero la ACL todavia no puede subir el documento de entrada. El claim check completo y el E2E real siguen bloqueados por el adaptador S3 de la ACL.
- No se simula el adaptador S3 de la ACL ni se presenta el almacenamiento en memoria como almacenamiento compartido.

### B2. El evento OcrCompleted no transporta el texto OCR

- El esquema ya persiste el resultado: `result_text`, `result_page_count`, `result_warnings` y `error_message` en `migrations/1794960000000-add-ocr-job-result-fields.ts:11-17` y `src/jobs/infrastructure/persistence/postgres/entities/ocr-job.entity.ts:14-24`.
- El mapper guarda esos campos al escribir (`src/jobs/infrastructure/persistence/postgres/mappers/ocr-job.mapper.ts:15-20`) y reconstruye `result` al leer (`src/jobs/infrastructure/persistence/postgres/mappers/ocr-job.mapper.ts:33-47`), por lo que `GET /v1/ocr/jobs/{id}/result` ya devuelve texto con PostgreSQL.
- Lo que sigue pendiente: el evento `OcrCompleted` no lleva el texto extraido; solo `job_id`, `artifact_ref`, `options`, `external_reference` y `correlation_id`: `src/jobs/domain/messages/ocr-completed.message.ts:1-7` y `src/jobs/application/mappers/job-message.mapper.ts:23-34`.
- Consecuencia: el criterio E2E de recuperar el texto OCR a traves de la API ya no esta bloqueado por la persistencia; el futuro servicio de Busqueda no puede alimentarse solo con el evento y necesitara resolver `artifact_ref` o un cambio de contrato.

## 3. Limites del entorno que se puede levantar

- `docker compose up -d --wait` termina con codigo 0 y los servicios en estado healthy, aunque el flujo OCR completo no produzca texto, porque la ACL no puede subir el documento de entrada al almacenamiento de artefactos.
- La API y el Worker comparten el bucket `ocr-artifacts` de MinIO, y el resultado del OCR se persiste en PostgreSQL, pero el claim check de entrada sigue pendiente en la ACL.
- MinIO usa `ghcr.io/coollabsio/minio:RELEASE.2025-10-15T17-29-55Z` (ADR-0009), publica sus puertos solo en `127.0.0.1` y comparte credenciales y bucket con `minio-init`.
- El job `minio-init` se declara como dependencia completada de `ocr-api` y `ocr-worker`; asi Compose lo ejecuta antes de arrancar esos servicios y `--wait` no falla por el contenedor one-shot.
- Kong se limita a un `kong.yml` minimo de Fase 1: ruta raiz hacia Paperless, correlation-id, limite de tamano y CORS. No se declaran rutas de Search ni claves JWT de prueba porque el Microservicio de Busqueda es Fase 2.
- Los jobs de migraciones y de creacion del bucket son de una sola ejecucion; no tienen healthcheck propio. Su exito se verifica con `service_completed_successfully`.
- La API, el relay y el Worker emiten logs JSON de una linea por evento mediante `src/shared/logging/json.logger.ts`.
- No se incluyen secretos reales. Los secretos de los clientes de Keycloak y las credenciales de MinIO son de desarrollo y estan en el realm o en `.env.example`.

## 4. Suite E2E ejecutable

- Comando: `npm run test:e2e:compose`.
- Arranque: `test/e2e-compose/start-stack.sh` levanta `docker-compose.yml` y `docker-compose.local-build.yml` con `--wait` y `ocr-worker=1`. `E2E_COMPOSE_SKIP_UP=1`, `E2E_COMPOSE_BUILD=1` y `E2E_COMPOSE_BASE_ONLY=1` ajustan el arranque.
- Cobertura activa: seguridad con Keycloak real (token inválido, token cruzado en API y ACL, token válido con 202); rollback con `PAPERLESS_ACL_SCORE=0` (el registry real elige `RasterisedDocumentParser`); DLQ real con un artefacto ausente; fallo rápido de la ACL con `ENGINE_UNAVAILABLE` al detener `ocr-api`.
- Cobertura omitida: documento cifrado -> `ENCRYPTED_PDF` + DLQ (B1) y camino feliz PDF -> texto + PDF buscable + `OcrCompleted` (B1/B2). Ambos conservan el cuerpo real del test, sin mocks.
- Evidencia de escalado: `npm run verify:scaling` escala a 2 réplicas, verifica `prefetch=1` y consumo en ambas, y vuelve a 1 salvo `KEEP_SCALE=1`.

## 5. Que falta para cerrar el E2E real

1. Implementar el adaptador S3 en la ACL y enlazarlo en su modulo; el `S3ArtifactStorage` de OCR ya esta implementado.
2. Decidir si el evento `OcrCompleted` transporta el texto OCR o si los consumidores resuelven `artifact_ref`; la persistencia en PostgreSQL ya esta implementada.
3. Ejecutar una prueba de extremo a extremo con un documento real y comprobar el texto devuelto por la ACL.
