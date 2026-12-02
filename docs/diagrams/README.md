# Diagramas de arquitectura

Índice maestro de los diagramas del capstone. La primera sección reúne los diagramas vigentes para la presentación final; la segunda agrupa los artefactos históricos de los laboratorios E.1–E.4, que ya no representan el sistema actual pero se conservan porque documentos y ADRs del repositorio los referencian como evidencia de entrega.

Todos los diagramas vigentes tienen fuente PlantUML versionada junto a la imagen renderizada. Para regenerar un PNG tras editar la fuente:

```bash
docker run --rm -u "$(id -u):$(id -g)" -e PLANTUML_LIMIT_SIZE=16384 -v "$PWD/docs/diagrams:/work" -w /work plantuml/plantuml:latest -tpng vigentes/<archivo>.puml
```

La variable PLANTUML_LIMIT_SIZE es necesaria: PlantUML recorta por defecto cualquier imagen a 4096 px por lado y los diagramas de contenedores y componentes superan ese alto, quedando con las filas inferiores cortadas sin ningún aviso de error.

Los archivos están organizados en dos subcarpetas: `vigentes/` reúne el kit actual — tanto los diagramas C4 (C1, C2, C3) como los de apoyo que no pertenecen al modelo C4 (observabilidad, fallback, CI/CD, secuencias y sagas) — e `historicos/` conserva los artefactos de los laboratorios E.1–E.4.

## Kit vigente para la presentación final (estado al 2026-12-01)

| Diagrama | Fuente | Imagen | Qué muestra |
| --- | --- | --- | --- |
| C1 — Contexto del sistema | `vigentes/c1-contexto-actual.puml` | `vigentes/c1-contexto-actual.png` | Actores (usuario, administrador, operador SRE), el sistema modernizado como caja negra y sus sistemas externos (Let's Encrypt, GitLab Registry, Hugging Face, SMTP). |
| C2 — Contenedores | `vigentes/c2-contenedores-actual.puml` | `vigentes/c2-contenedores-actual.png` | Los cinco repositorios desplegados en la VM de Azure con el detalle completo del código final: borde Caddy/Kong/Keycloak, subsistema legado con plugin y paperless-ocr-events, ACL, OCR (API, relay, worker, admin CLI, migraciones), Search (API, indexer, admin, caché de embeddings), Mini UI, backing services y pila de observabilidad. El color distingue lo implementado en repositorio de lo definido como prototipo, y las flechas separan flujo principal, camino legado de fallback y operación/observabilidad. |
| C3 — Componentes ACL | `vigentes/c3-acl.puml` | `vigentes/c3-acl.png` | AclController, AclScopeGuard, AclService y colaboradores de aplicación; Claim Check S3, circuit breakers opossum y OAuth2AccessTokenProvider (ADR-0007, ADR-0008, ADR-0009, ADR-0012). |
| C3 — Componentes OCR | `vigentes/c3-ocr.puml` | `vigentes/c3-ocr.png` | Las cuatro capas de arquitectura limpia del microservicio OCR: JobsController, consumer AMQP, transactional outbox + OutboxRelay, ProcessJobUseCase, ScribeOcrEngine en proceso hijo y adaptadores PostgreSQL/S3/AMQP. |
| C3 — Componentes Search | `vigentes/c3-search.puml` | `vigentes/c3-search.png` | SearchController y EventsController, casos de uso de búsqueda/indexación, PermissionFilter fail-closed (ADR-0015), ElasticsearchSearchAdapter y TransformersEmbeddingProvider ONNX local (ADR-0016). |
| CI/CD y despliegue por digest | `vigentes/cicd-azure-deployment.puml` | `vigentes/cicd-azure-deployment.png` | Cinco pipelines independientes, publicación inmutable por digest SHA-256 en GitLab Container Registry y deploy.sh en la VM; incluye la vista del borde en Azure (NSG 22/80/443, Caddy TLS y enrutamiento /auth* a Keycloak sin strip y resto a Kong, ADR-0018). |
| Observabilidad | `vigentes/observability-architecture.puml` | `vigentes/observability-architecture.png` | Stack LGTM: Promtail/Loki para logs, Prometheus con 13 targets UP, Tempo con propagación W3C traceparent extremo a extremo por HTTP y cabeceras AMQP, convergencia en Grafana. |
| Fallback del plugin legado | `vigentes/legacy-ocr-fallback.puml` | `vigentes/legacy-ocr-fallback.png` | Degradación en caliente al parser nativo Tesseract, marcador MD5, outbox de archivos post-commit y publicación diferida de OcrCompleted. |
| Flujo de subida moderna — secuencia | `vigentes/subida-modern-secuencia.puml` | `vigentes/subida-modern-secuencia.png` | Interacción temporal del pipeline moderno: útil para narrar orquestación síncrona (ACL) frente a coreografía por eventos. |
| Flujo de subida moderna — saga | `vigentes/subida-modern-saga.puml` | `vigentes/subida-modern-saga.png` | Vista estilo saga del mismo pipeline para discutir compensaciones y consistencia eventual. |

## Artefactos históricos (Labs E.1–E.4, no usar como arquitectura vigente)

Estos archivos representan el sistema en etapas anteriores del capstone. Se conservan porque `arquitectura-c3-fase1.md`, `analisis-arquitectura-ocr.md`, `poc-acl-registro-decisiones.md`, `api-gateway-fase2.md`, `evaluacion-tecnologias-pendientes.md` y varios ADRs los referencian como evidencia de entrega de esos laboratorios. No deben usarse en la presentación final como estado del sistema.

| Archivo(s) | Qué representaba | Por qué quedó atrás |
| --- | --- | --- |
| `historicos/c1-contexto.puml` / `historicos/c1-contexto.png` | Contexto del Lab E.1 | Marcaba OCR y Búsqueda como sistemas futuros; hoy ambos están en producción. Vigente: c1-contexto-actual. |
| `historicos/plantuml_export.puml` + `historicos/containers-diagram.png` | C2 de la PoC del Lab E.4 | OCR API como mock, sin Kong, Caddy, relay, Mini UI ni observabilidad. Vigente: c2-contenedores-actual. |
| `historicos/Containers.jpeg` | C2 intermedio sin fuente versionada | Sin origen editable y sin Caddy, observabilidad ni paperless-ocr-events. Vigente: c2-contenedores-actual. |
| `historicos/C3-1.png` | C3 de la ACL en el lab de Fase 1 | Sin Claim Check S3 ni circuit breakers; sin fuente versionada. Vigente: c3-acl. |
| `historicos/C3-2.png` / `historicos/C3-4.png` | C3 del OCR en el lab de Fase 1 | Publicación directa sin transactional outbox; enum de estados anterior al contrato. Vigente: c3-ocr. |
| `historicos/db-schema.png` | Esquema inicial de PostgreSQL OCR | Pre-outbox; referenciado por ADR-0009 y las brechas B4/B5/B9 del análisis de Fase 1. |
| `historicos/phase-1.png` / `historicos/phase-2.png` | Bocetos originales del PO | Visión inicial del proyecto; referenciada por ADR-0002, ADR-0006 y evaluaciones tempranas. |
| `historicos/team-organization.png` | Propuesta de organización del equipo | Material de arranque del proyecto, citado por el análisis inicial. |
| `historicos/subida-legacy-secuencia.puml` / `historicos/subida-legacy-secuencia.png` | Secuencia de la subida en la coexistencia de Fase 1 | Modelo de transición anterior al diseño final: la indexación se concebía con signal post_save y Tantivy local, reemplazados por los eventos OcrCompleted y Elasticsearch de la Fase 2. |
| `historicos/subida-legacy-saga.puml` / `historicos/subida-legacy-saga.png` | Vista saga de la misma subida de Fase 1 | Igual que la anterior: documenta la arquitectura pensada en la transición, no el sistema final. El flujo vigente está en subida-modern-secuencia y subida-modern-saga. |

## Convenciones de mantenimiento

- Toda imagen vigente debe tener su fuente .puml versionada en este mismo directorio (brecha B7 del análisis de Fase 1, ya cerrada en los diagramas nuevos).
- Al actualizar un diagrama, regenerar el PNG en el mismo commit y verificar que la fecha del título coincida con el estado del sistema desplegado.
- Los documentos históricos enlazan archivos por nombre; no renombrar ni eliminar artefactos históricos sin actualizar esas referencias.
