# Registro de decisiones, hallazgos y riesgos — PoC de la Capa Anticorrupción (ACL)

Laboratorio E.3, Actividad 2 (Tarea 3) — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-10-18
- Código fuente de la PoC: [`../pocs/acl-poc/`](../pocs/acl-poc/)
- Diagrama C4 Nivel 2 actualizado: [`diagrams/historicos/containers-diagram.png`](diagrams/historicos/containers-diagram.png) (fuente en [`diagrams/historicos/plantuml_export.puml`](diagrams/historicos/plantuml_export.puml))
- Insumos: [`analisis-arquitectura-ocr.md`](analisis-arquitectura-ocr.md), [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md) (sección 5 y spike 4 de la sección 7) y [`decisions.md`](decisions.md)

## 1. Decisiones técnicas adoptadas en la PoC

Actualización 2026-11-10: la opción B validada en la PoC queda aceptada para producción mediante [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md). La ACL se implementará en el repositorio independiente acl-service; el plugin pertenece a paperless-legacy y API/Worker a ocr-service. Las rutas e imports de esta PoC se conservan como evidencia histórica, no como organización del código definitivo.

| # | Decisión en la PoC | Qué se implementó | Justificación |
| --- | --- | --- | --- |
| D1 | Opción B de despliegue: servicio ACL separado en NestJS más plugin parser delgado en el monolito | Paquete Python en [`../pocs/acl-poc/paperless-plugin/`](../pocs/acl-poc/paperless-plugin/) registrado en el entry point paperless_ngx.parsers y servicio NestJS en [`../pocs/acl-poc/acl-service/`](../pocs/acl-poc/acl-service/) | Coincide con los diagramas de las fases 1 y 2 del PO, mantiene la lógica de traducción fuera del código del legado y escribe la traducción en TypeScript sobre el stack aceptado ([ADR-0001](adr/0001-nestjs-node-typescript.md)). |
| D2 | Dos superficies HTTP con contratos disjuntos | Superficie orientada al legado (POST /acl/v1/parse, síncrona) en `src/acl/` y superficie del modelo nuevo (POST /v1/ocr/jobs, GET /v1/ocr/jobs/:id, GET /v1/ocr/jobs/:id/result) en `src/ocr/` | El plugin del monolito desconoce por completo los conceptos del servicio nuevo (jobs, estados, artefactos); el servicio OCR desconoce ParserProtocol y las opciones de Django. |
| D3 | Comunicación entre ACL y API OCR por HTTP real aunque compartan proceso en la PoC | OcrClient (`src/acl/ocr-client.ts`) invoca OCR_API_URL mediante fetch con serialización JSON y cabeceras de autorización | Si la ACL importara el almacén en memoria directamente, la PoC probaría una llamada a función y no el contrato de red ni la separación de tokens. |
| D4 | Separación de credenciales por alcance (acl vs ocr) | Guard ScopeGuard (`src/auth/scope.guard.ts`) con decorador RequireScope que exige ACL_BEARER_TOKEN en /acl/v1/* y OCR_BEARER_TOKEN en /v1/ocr/* | Simula tokens client credentials con audiencias o scopes distintos: una credencial válida para que el monolito llame a la ACL no autoriza llamadas directas al servicio OCR. |
| D5 | Polling acotado encapsulado en la ACL | AclService (`src/acl/acl.service.ts`) crea el job, consulta estado cada ACL_POLL_INTERVAL_MS hasta ACL_TIMEOUT_MS y devuelve 504 con código OCR_TIMEOUT si vence | ParserProtocol exige que parse() termine con el texto y el PDF listos. Concentrar el polling en la ACL mantiene el plugin del monolito como un único POST HTTP sin bucles de espera propios. |
| D6 | Taxonomía estable de códigos de error | Enumeración OcrErrorCode (UNSUPPORTED_MEDIA_TYPE, FILE_TOO_LARGE, ENCRYPTED_PDF, OCR_TIMEOUT, ENGINE_UNAVAILABLE, INTERNAL, INVALID_REQUEST) traducida por el plugin a ParseError | Cumple el contrato de errores de `docs/evaluacion-tecnologias-pendientes.md` (sección 4.2, punto 13) y evita fallos silenciosos en el consumidor de Paperless-ngx. |
| D7 | Rollback en caliente mediante el score del parser (Strangler Fig) | AclOcrParser.score() devuelve 20 cuando PAPERLESS_ACL_URL está definido y PAPERLESS_ACL_SCORE > 0; devuelve None cuando el score es 0, off, none o falta la URL | El registro de Paperless-ngx elige el parser con mayor score (los internos devuelven 10) e ignora los que devuelven None. Permite conmutar entre el servicio nuevo y Tesseract local por configuración, sin tocar código ni desinstalar el paquete. |

## 2. Hallazgos y resultados de la PoC

### 2.1 Resultados verificados

1. Suite de pruebas extremo a extremo en [`../pocs/acl-poc/acl-service/test/acl.e2e-spec.ts`](../pocs/acl-poc/acl-service/test/acl.e2e-spec.ts) — 9 de 9 pruebas en verde sobre HTTP real:

```text
PASS test/acl.e2e-spec.ts
  POST /acl/v1/parse (legacy-facing contract)
    ✓ returns text + archive in the legacy shape for a valid document
    ✓ rejects requests without a bearer token
    ✓ rejects the OCR-scope token on the ACL surface
    ✓ maps a failed job to a stable error_code
    ✓ times out when the job exceeds ACL_TIMEOUT_MS
    ✓ rejects malformed requests with INVALID_REQUEST
  /v1/ocr/* (new-model surface, consumed by the ACL over HTTP)
    ✓ rejects an unsupported media type with UNSUPPORTED_MEDIA_TYPE
    ✓ serves job status and result with the OCR token
    ✓ rejects the ACL-scope token on the OCR surface
Test Suites: 1 passed, 1 total (9 passed)
```

2. Descubrimiento por entry point y camino feliz desde el plugin Python ([`../pocs/acl-poc/paperless-plugin/demo/run_poc.py`](../pocs/acl-poc/paperless-plugin/demo/run_poc.py)):

```text
== Entry-point discovery (paperless_ngx.parsers) ==
  [ok] 'acl_ocr' -> ACL OCR Parser (PoC) v0.1.0 by Capstone team - group-01

== Parser selection (highest score wins, built-ins score 10) ==
  ACL OCR Parser (PoC): score=20
Winner: ACL OCR Parser (PoC) (score 20)

== parse() -> ACL ==
ACL warning for samples/multi-page-digital.pdf: mock result
job text:
[MOCK OCR] Extracted text for "multi-page-digital.pdf".
Simulated engine output — no real OCR was performed.
mime_type=application/pdf mode=auto language=spa

archive_path: /tmp/paperless-acl-ovxrxq44/archive.pdf
page_count:   2
thumbnail:    /tmp/paperless-acl-ovxrxq44/thumb.webp
PoC OK: content returned by the ACL mock reached the parser contract.
```

3. Demostración de rollback (Strangler Fig) con PAPERLESS_ACL_SCORE=0:

```text
== Entry-point discovery (paperless_ngx.parsers) ==
  [ok] 'acl_ocr' -> ACL OCR Parser (PoC) v0.1.0 by Capstone team - group-01

== Parser selection (highest score wins, built-ins score 10) ==
  ACL OCR Parser (PoC): score=None

All plugin scores are None or <= 10 -> the built-in RasterisedDocumentParser
(Tesseract) wins. This is the rollback path: unset URL or PAPERLESS_ACL_SCORE=0
disables the plugin without touching the monolith.
```

4. Demostración de propagación de errores hacia ParseError:

```text
paperless_acl_parser.parser.ParseError: [ENCRYPTED_PDF] Document is encrypted and no password was provided
```

### 2.2 Hallazgos técnicos sobre el monolito

- Doble condición para parsers remotos: al inspeccionar `src/documents/consumer.py` (líneas 458-470) y `src/paperless/parsers/registry.py` (líneas 384-389) en la copia local de Paperless-ngx, se comprobó que declarar uses_remote_service = True hace que el registro excluya el parser salvo que allow_remote sea verdadero. En el monolito, allow_remote depende de PAPERLESS_REMOTE_OCR_MODE=always o de una acción de workflow REMOTE_OCR. Esto aporta una segunda palanca de control en producción: además del score del plugin, es posible habilitar la migración globalmente (always) o solo para documentos seleccionados por un workflow (workflow_only).
- Inicialización de workers de Celery: `src/paperless/parsers/registry.py` distingue init_builtin_parsers() (sin entry points) de get_parser_registry() (que ejecuta discover()). El consumidor invoca get_parser_registry(), por lo que el plugin instalado con pip dentro de la imagen es descubierto sin modificar el código del monolito.
- Generación de miniaturas: el consumidor invoca get_thumbnail() después de parse() en todos los casos. En Fase 1 el plugin reutiliza make_thumbnail_from_pdf del monolito sobre el PDF de archivo devuelto por la ACL (o sobre el original), evitando trasladar la generación de miniaturas al servicio de OCR.

## 3. Limitaciones de la PoC y pasos siguientes

Limitaciones deliberadas de la PoC:

- Almacén de trabajos en memoria (`src/ocr/ocr.store.ts`) y temporizador en lugar de PostgreSQL ([ADR-0002](adr/0002-postgresql.md)) y RabbitMQ ([ADR-0006](adr/0006-rabbitmq.md)).
- Transporte del documento codificado en base64 dentro del JSON en lugar de subir el binario a object storage S3-compatible y pasar únicamente la referencia.
- Tokens bearer estáticos por alcance en lugar de validación JWT/JWKS contra el IdP candidato (Keycloak).
- Motor OCR simulado: no ejecuta Scribe.js ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) ni genera un PDF buscable real a partir del documento de entrada.
- El worker de Celery permanece bloqueado esperando la respuesta HTTP de la ACL mientras dura el polling acotado.

Pasos siguientes para pasar de la PoC al servicio de Fase 1:

1. Ejecutar los spikes 1 y 3 de `docs/evaluacion-tecnologias-pendientes.md` (worker con Scribe.js fuera del event loop y cola RabbitMQ con quorum queues, TTL de reintento y DLX).
2. Sustituir el transporte base64 por carga a object storage (MinIO/S3) desde la ACL y paso de referencias en el contrato de jobs.
3. Persistir el agregado OcrJob en PostgreSQL con máquina de estados e idempotencia por checksum + opciones.
4. Implementar la separación aceptada en [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md): ACL NestJS en acl-service, plugin delgado en paperless-legacy y API/Worker en ocr-service. La decisión se registró el 2026-11-10; no está pendiente de aceptación ni implica que la implementación ya esté terminada.

## 4. Adecuaciones realizadas a la arquitectura después de la PoC

Se actualizó el diagrama C4 Nivel 2 en [`diagrams/historicos/plantuml_export.puml`](diagrams/historicos/plantuml_export.puml) y [`diagrams/historicos/containers-diagram.png`](diagrams/historicos/containers-diagram.png) para reflejar los hallazgos de las Actividades 1 y 2 y las decisiones ya aceptadas:

- Inclusión explícita de la Capa Anticorrupción (ACL) como contenedor NestJS independiente entre el subsistema legado y el microservicio OCR, eliminando la flecha directa que antes iba del worker de Celery a la API de OCR.
- Representación del Plugin Parser Delgado dentro del contenedor del worker de Celery (entry point paperless_ngx.parsers) junto con el mecanismo de rollback por score hacia Tesseract local.
- Separación visual entre los componentes y flujos ya validados en la PoC (etiqueta verde) y los componentes planeados para completar la Fase 1 y la Fase 2 (etiqueta amarilla).
- Actualización de las tecnologías que habían quedado como pendientes en la versión anterior del diagrama: Scribe.js detrás del puerto OcrEngine ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) y RabbitMQ con quorum queues y DLX ([ADR-0006](adr/0006-rabbitmq.md)).
- Explicitación de los flujos de autenticación client credentials diferenciados por alcance (monolito -> ACL con alcance acl; ACL -> API OCR con alcance ocr) y su relación con el proveedor de identidad (IAM).

## 5. Riesgos identificados y estrategias de mitigación

| Id | Riesgo | Impacto | Probabilidad | Estrategia de mitigación |
| --- | --- | --- | --- | --- |
| R1 | Saturación de workers de Celery durante el polling síncrono en la ACL cuando hay documentos largos o picos de carga | Alto | Media | Acotar estrictamente ACL_TIMEOUT_MS y PAPERLESS_ACL_TIMEOUT; limitar el tamaño y número de páginas aceptados; escalar réplicas del worker OCR para reducir el tiempo de espera; si falla o vence el timeout, degradar o activar rollback por score. |
| R2 | Sobrecarga de memoria y red por enviar documentos en base64 dentro del cuerpo JSON (implementación de la PoC) | Medio | Alta si se mantiene en producción | Limitar el tamaño máximo en la PoC (OCR_MAX_FILE_BYTES, 413 FILE_TOO_LARGE) y sustituir en la Fase 1 por subida a object storage S3-compatible pasando solo referencias. |
| R3 | El plugin queda instalado pero inactivo porque PAPERLESS_REMOTE_OCR_MODE no está en always ni existe un workflow que active remote_ocr | Medio | Media | Documentar explícitamente la variable en el despliegue (`docker/docker-compose.poc.yml`), verificar en los logs de arranque la línea de descubrimiento del registry y usar el modo workflow_only cuando se quiera un rollout canario por tipo de documento. |
| R4 | Fallo o indisponibilidad de la ACL o del servicio de OCR interrumpe la ingesta documental | Alto | Media | El plugin traduce cualquier error de red o HTTP 5xx a ParseError con código ENGINE_UNAVAILABLE u OCR_TIMEOUT para que nunca se creen documentos vacíos silenciosos; ante caída sostenida, cambiar PAPERLESS_ACL_SCORE=0 revierte inmediatamente al parser local de Tesseract. |
| R5 | Acoplamiento accidental del servicio OCR a conceptos de Paperless-ngx a medida que evolucione el contrato | Medio | Baja | Mantener los DTOs del legado confinados en `src/acl/legacy.types.ts` y prohibir que `src/ocr/` importe tipos del módulo `src/acl/`; validar los contratos con pruebas e2e independientes por superficie. |
