# Registro de decisiones del capstone

Este documento indexa las decisiones de arquitectura y de forma de trabajo aceptadas por el equipo del capstone. Cada decisión se registra en un ADR (Architecture Decision Record) dentro de la carpeta `adr/`.

Nota: una decisión aceptada no significa implementada ni verificada; indica únicamente el acuerdo del equipo en la fecha de registro. Ninguna decisión implica aprobación del PO.

## Decisiones registradas

| ADR | Decisión | Estado | Fecha de registro |
| --- | --- | --- | --- |
| [ADR-0001](adr/0001-nestjs-node-typescript.md) | Node.js + TypeScript + NestJS para el servicio de OCR | Aceptado | 2026-10-02 |
| [ADR-0002](adr/0002-postgresql.md) | PostgreSQL como base de datos del servicio de OCR | Aceptado | 2026-10-02 |
| [ADR-0003](adr/0003-scrumban.md) | Scrumban como marco de trabajo del equipo | Aceptado | 2026-10-02 |
| [ADR-0004](adr/0004-git-flow.md) | Git Flow como estrategia de ramas | Aceptado | 2026-10-02 |
| [ADR-0005](adr/0005-scribe-js-motor-ocr.md) | Scribe.js como motor de OCR del servicio | Aceptado | 2026-10-13 |
| [ADR-0006](adr/0006-rabbitmq.md) | RabbitMQ como broker de mensajería del servicio de OCR | Aceptado | 2026-10-13 |
| [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md) | ACL NestJS en repositorio independiente y plugin delgado en Paperless-ngx | Aceptado | 2026-11-10 |
| [ADR-0008](adr/0008-circuit-breaker-acl.md) | Circuit breaker en las llamadas remotas salientes de la ACL | Aceptado | 2026-11-18 |
| [ADR-0009](adr/0009-object-storage-s3.md) | Object storage S3-compatible para binarios y artefactos del servicio de OCR | Aceptado | 2026-11-18 |
| [ADR-0010](adr/0010-elasticsearch-motor-busqueda.md) | Elasticsearch como motor de base de datos del Microservicio de Búsqueda | Aceptado | 2026-11-08 |
| [ADR-0011](adr/0011-kong-gateway.md) | Kong Gateway en modo declarativo DB-less como gateway de borde de la Fase 2 | Propuesto | 2026-11-13 |
| [ADR-0012](adr/0012-keycloak-idp-autenticacion-servicios.md) | Keycloak como IdP para la autenticación entre Paperless-ngx, ACL y OCR | Aceptado | 2026-11-18 |
| [ADR-0013](adr/0013-emc-migracion-ocr.md) | Expand–Migrate–Contract con backfill selectivo para la transición OCR | Aceptado para diseño y ensayo; ejecución pendiente | 2026-11-15 |
| [ADR-0014](adr/0014-orm-y-migraciones.md) | ORM y herramienta de migraciones para el servicio de OCR | Propuesto | 2026-11-17 |

## Contexto

- El análisis de arquitectura recomendaba inicialmente la opción A (Python con FastAPI y Celery) por menor riesgo de portado. El equipo confirmó la opción C (Node.js + TypeScript + NestJS); se trata de una decisión del equipo, no de una superioridad medida de rendimiento. El análisis queda como insumo histórico en [`analisis-arquitectura-ocr.md`](./analisis-arquitectura-ocr.md).
- PostgreSQL, ya común a las tres opciones del análisis, queda ahora registrado como decisión aceptada para el servicio nuevo.
- Actualización 2026-10-13: el PO indicó que el OCR no puede ser el OCR nativo en Python. El equipo lo interpreta como exclusión de OCRmyPDF y de cualquier motor de OCR en Python (interpretación pendiente de confirmar con el PO), por lo que la recomendación previa de conservar OCRmyPDF + Tesseract deja de ser viable. La evaluación de alternativas, cola, mitigación de errores y capa anticorrupción está en [`evaluacion-tecnologias-pendientes.md`](./evaluacion-tecnologias-pendientes.md).
- Actualización 2026-10-13 (reunión con el PO): el servicio de OCR no puede usar las mismas tecnologías que el legado, porque la extracción busca mejorar y optimizar el servicio. Quedan excluidos OCRmyPDF, Tesseract, Ghostscript, poppler-utils, unpaper, qpdf y Azure Document Intelligence. La recomendación candidata anterior (Tesseract CLI + poppler + Ghostscript) se retira por reutilizar el pipeline del legado.
- Actualización 2026-10-13: el equipo eligió Scribe.js como motor de OCR ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) y RabbitMQ como broker de mensajería ([ADR-0006](adr/0006-rabbitmq.md)). Scribe.js queda pendiente de confirmación del PO por basar su reconocimiento en Tesseract compilado a WebAssembly; si el PO lo rechaza, se sustituirá mediante un ADR nuevo, previsiblemente por PaddleOCR en ONNX (ppu-paddle-ocr) + pdfjs-dist + pdf-lib.
- Actualización 2026-11-08: se descarta la construcción de una interfaz de usuario nueva (SPA Fancy UI/UX); el sistema conserva la SPA Angular existente de Paperless-ngx en las Fases 1 y 2. En consecuencia, toda subida de documentos entra siempre por Paperless-ngx (plugin delgado -> ACL -> Microservicio OCR) y, al finalizar el reconocimiento, el Worker OCR publica el evento OcrCompleted en RabbitMQ para que el Microservicio de Búsqueda indexe por coreografía de eventos. Se actualizaron [`diagrams/subida-modern-saga.puml`](diagrams/subida-modern-saga.puml), [`diagrams/subida-modern-secuencia.puml`](diagrams/subida-modern-secuencia.puml), [`orquestacion-coreografia-flujos.md`](./orquestacion-coreografia-flujos.md) y [`api-gateway-fase2.md`](./api-gateway-fase2.md). Asimismo, el equipo eligió Kong Gateway como herramienta de API Gateway (pendiente de spike en modo declarativo DB-less y registro de su ADR) y acordó separar la imagen Docker de Paperless-ngx (`pocs/acl-poc/docker/paperless.Dockerfile`) junto con el plugin parser delgado (`pocs/acl-poc/paperless-plugin/`) en un repositorio propio de GitLab, manteniendo el repositorio `ocr-service/` exclusivamente con código Node.js / TypeScript / NestJS (12FA Factor I).
- Actualización 2026-11-11: se eligió `amqplib` con `amqp-connection-manager` para integrar RabbitMQ con NestJS. El spike en RabbitMQ 4.4.0 validó quorum queues, ACK/NACK manual, reintentos con TTL, DLX/DLQ y el enrutamiento de `OcrCompleted` a una cola de prueba de Search. La topología y los contratos JSON v1 están en el [ADR-0006](adr/0006-rabbitmq.md).
- Actualización 2026-11-18: la integración inicial del publicador y el consumidor usa `amqplib` directo (`2.4.0`, tipos incluidos) y no incorpora `amqp-connection-manager`. La topología, los nombres canónicos y los contratos se alinearon con el [ADR-0006](adr/0006-rabbitmq.md), que no se modifica. La reconexión automática no está implementada ni verificada: si se cae el broker o la conexión, el proceso debe reiniciarse bajo supervisión. La evidencia de ejecución está en el README del servicio.
- Actualización 2026-11-13: se ejecutó el spike de Kong Gateway OSS 3.9.4 en modo DB-less con configuración declarativa versionada y se registró el [ADR-0011](adr/0011-kong-gateway.md) en estado Propuesto. El spike validó ruteo por path hacia Paperless-ngx y el servicio de Búsqueda, health checks activos y pasivos, correlation-id, request-size-limiting con 10 MiB, rate-limiting local, cors y validación JWT RS256 con clave pública embebida. Quedaron pendientes la integración con un Keycloak real, la rotación de claves, la validación de audience en el borde y el comportamiento con varias réplicas. La evidencia ejecutable está en [`../pocs/kong-poc/`](../pocs/kong-poc/README.md).

- Actualización 2026-11-10: se acepta la opción B de despliegue de la ACL y se hace explícita la frontera de repositorios en [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md). La ACL vive en el proyecto independiente acl-service, con dependencias, imagen y pipeline propios; paperless-legacy contiene el plugin delgado y ocr-service conserva API y Worker OCR. No se permiten imports de internals entre ACL y OCR; la compatibilidad se comprueba sobre el contrato HTTP v1. Se corrige la ambigüedad del backlog #38 y del contexto del workspace. Tener el mismo lenguaje no es una razón para compartir codebase. La decisión está aceptada; la implementación definitiva sigue pendiente.

- Actualización 2026-11-15: el spike validó Keycloak 26.8.2 como IdP para la autenticación entre servicios mediante OAuth 2.0 Client Credentials. El plugin de Paperless-ngx usa el scope `acl` y la audience `acl-api`. La ACL usa el scope `ocr` y la audience `ocr-api`. El identificador del legado viaja en `external_reference` para trazabilidad. La propuesta de adopción se registra en el [ADR-0011](adr/0012-keycloak-idp-autenticacion-servicios.md).

## Temas aún pendientes (candidatos, no decididos)

- La estrategia EMC de #53 queda registrada en [ADR-0013](adr/0013-emc-migracion-ocr.md) por solicitud de Jhon Rivera. No se adopta escritura dual por defecto ni se migra toda la DB de Paperless. Siguen pendientes el ensayo integral, el contrato de artefactos, la recuperación de creaciones HTTP ambiguas, los umbrales calibrados y la autorización de corte. La decisión no acepta ADR-0009 ni acredita una migración ejecutada.

- Licencia del repositorio del servicio de OCR: Scribe.js es AGPL-3.0, por lo que el servicio debe publicarse bajo AGPL-3.0 o una licencia compatible. Debe decidirse antes de publicar o desplegar el servicio.
- Confirmación del PO sobre Scribe.js frente a la restricción de no reutilizar tecnologías del legado.
- ORM y framework de migraciones.
- Adaptador cloud secundario de OCR (Google Cloud Vision) y política de fallback.
- Estrategia de mitigación de errores (reintentos, DLQ, idempotencia, outbox, circuit breaker). El circuit breaker en la ACL quedó aceptado en [ADR-0008](adr/0008-circuit-breaker-acl.md) e implementado en acl-service con opossum; el resto de la estrategia sigue abierto.
- Revisión del ADR-0011 e integración de Keycloak en el plugin, la ACL y la API OCR. Queda por definir la autorización por job sobre los resultados.
- Proveedor de object storage para binarios y artefactos. Aceptado en [ADR-0009](adr/0009-object-storage-s3.md): S3-compatible accedido por el puerto ArtifactStorage, claim check con la ACL subiendo el binario de entrada (resolución de la brecha B6), claves inbox/{uuid}-{filename} para entradas y outputs/{job_id}/archive.pdf para salidas, servicio S3 gestionado en producción. Como MinIO dejó de distribuir imágenes públicas, el compose local usa ghcr.io/coollabsio/minio fijado a RELEASE.2025-10-15T17-29-55Z.
- Configuración declarativa y ADR de Kong Gateway para la fase 2. El equipo eligió Kong Gateway sobre NGINX y Traefik (ver [`api-gateway-fase2.md`](./api-gateway-fase2.md)). El spike DB-less y la validación de plugins están en el [ADR-0011](adr/0011-kong-gateway.md) y en [`../pocs/kong-poc/`](../pocs/kong-poc/README.md); la decisión sigue Propuesta y pendiente de aceptación, integración con Keycloak real, rotación de claves, validación de audience en el borde y política de rate limiting multi-réplica.
- Contratos exactos de la API y esquema de persistencia del servicio. El diseño C3 de la Fase 1 está en [`arquitectura-c3-fase1.md`](./arquitectura-c3-fase1.md); las brechas de esquema y contratos siguen pendientes de conciliación. La separación de la ACL en su propio repositorio y la prohibición de importar internals del OCR ya están aceptadas en ADR-0007.
- Patrones de comunicación entre el subsistema legado y el modernizado (análisis de orquestación vs. coreografía y diagramas de interacción para subida al Legacy y subida al Modern, Laboratorio E.5) documentados en [`orquestacion-coreografia-flujos.md`](./orquestacion-coreografia-flujos.md).
- Frecuencia de las ceremonias Scrumban, límites de WIP y herramienta del tablero.
- Detalles operativos de Git Flow: estrategia de merge, protección de ramas, sintaxis de tags, hosting y cadencia de releases.

## Ciclo de vida de un ADR

- Una decisión aceptada se sustituye mediante un ADR nuevo enlazado al anterior; las aclaraciones o correcciones editoriales pueden actualizar el ADR original de forma transparente sin alterar la decisión ni su justificación aceptadas.
- Los ADR se numeran de forma incremental y se enlazan desde esta tabla.
