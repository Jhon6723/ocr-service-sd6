# Evaluación Tecnológica, PoC de Búsqueda Semántica y Análisis CAP (Database per Service)

Laboratorio E.6, Actividad 1 — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-11-08
- Equipo: Jhon Rivera Valenzuela, Fabiana Lopez Fernandez, Maria Hernandez Serrano, Leonardo Bermudez Forero
- Profesor Masterclass: Estiven Salinas Chiri
- Faculty Practitioner: Danny Rodriguez Montecinos
- Código fuente de la PoC: [`../pocs/search-poc/`](../pocs/search-poc/)
- Especificación OpenAPI 3.0 preliminar: [`openapi-search-v1.yaml`](openapi-search-v1.yaml)
- ADR derivado: [`adr/0010-elasticsearch-motor-busqueda.md`](adr/0010-elasticsearch-motor-busqueda.md)
- Insumos relacionados: [`orquestacion-coreografia-flujos.md`](orquestacion-coreografia-flujos.md), [`diagrams/vigentes/subida-modern-saga.puml`](diagrams/vigentes/subida-modern-saga.puml), [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md), [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md) y [`decisions.md`](decisions.md).

---

## 1. Evaluación tecnológica mínima

En la Fase 2 del proyecto Capstone extraemos el subsistema de Búsqueda de Paperless-ngx (que en el monolito legado reside acoplado al filesystem local mediante índices Whoosh/Tantivy) hacia un microservicio independiente aplicando el patrón Database per Service. A diferencia del servicio de OCR — cuyo agregado transaccional OcrJob se persiste en PostgreSQL ([ADR-0002](adr/0002-postgresql.md)) — el Microservicio de Búsqueda tiene un patrón de acceso dominado por lecturas intensivas: consultas de texto completo (full-text) en español sobre el texto extraído por Scribe.js, filtrado facetado por metadatos documentales (corresponsal, tipo documental, etiquetas, rango de fechas), resaltado de fragmentos relevantes (highlighting), autocompletado en tiempo real (/v1/suggest) y búsqueda semántica mediante vectores de embeddings.

Para cubrir estas capacidades sin compartir la base de datos del monolito ni la de OCR, seleccionamos y evaluamos dos tecnologías no relacionales con soporte documental: **Elasticsearch 8.x** (motor de búsqueda distribuido basado en Apache Lucene) y **MongoDB 7.x** (base de datos orientada a documentos BSON con índices de texto).

### 1.1 Requerimientos del Microservicio de Búsqueda en el Capstone

1. **Autonomía de datos (Database per Service):** el almacén de búsqueda debe pertenecer exclusivamente al Search Service, alimentándose de forma asíncrona mediante eventos OcrCompleted publicados en RabbitMQ ([ADR-0006](adr/0006-rabbitmq.md)).
2. **Búsqueda full-text avanzada en español:** tokenización, lematización (stemming), eliminación de palabras vacías (stopwords), tolerancia a errores tipográficos (fuzziness) y ranking de relevancia estadística (BM25).
3. **Búsqueda semántica e híbrida:** almacenamiento de vectores numéricos (embeddings del contenido OCR) y ejecución eficiente de búsqueda de vecinos más cercanos (kNN con similitud coseno) combinable con filtros de metadatos.
4. **Resaltado (highlighting) y sugerencias (/v1/suggest):** generación nativa de fragmentos con coincidencia marcada para mostrar en la interfaz de Paperless-ngx y autocompletado de baja latencia por prefijo.
5. **Escalabilidad y disponibilidad de lectura:** capacidad de responder consultas aun cuando el subsistema de ingesta u OCR experimente picos de carga o particiones parciales.

### 1.2 Análisis de Candidato A: Elasticsearch 8.x

Elasticsearch es un motor de búsqueda y analítica distribuido construido sobre Apache Lucene. Almacena documentos JSON inmutables en segmentos dentro de shards (primarios y réplicas) y construye de forma nativa tanto índices invertidos (para búsqueda léxica con algoritmo BM25) como grafos HNSW sobre campos dense_vector (para búsqueda semántica aproximada kNN).

- **Comportamiento frente al teorema CAP (prioridad AP en consultas y disponibilidad de lectura):**
  - En presencia de particiones de red o caída de nodos, Elasticsearch prioriza la **Disponibilidad (A)** y la **Tolerancia a particiones (P)** para las operaciones de búsqueda: cualquier nodo con una copia (primaria o réplica) del shard puede seguir sirviendo consultas de lectura de forma inmediata.
  - En la escritura e indexación opera bajo un modelo **Near Real-Time (NRT)** con consistencia eventual controlada por el intervalo de refresco (refresh_interval, por defecto 1 segundo): un documento escrito en el translog no es visible en las búsquedas hasta que el segmento de Lucene se refresca en memoria. Para un motor de búsqueda documental alimentado por cola asíncrona (RabbitMQ), esta ventana de milisegundos es imperceptible para el usuario y permite un alto throughput de indexación.
- **Ventajas para el Capstone:**
  - Analizador lingüístico español integrado (spanish analyzer con stemmer, elisión y stopwords) configurable por campo.
  - Algoritmo de relevancia BM25 nativo, soporte de operadores booleanos, frases exactas y tolerancia a errores (fuzziness: AUTO).
  - Búsqueda semántica nativa en la versión comunitaria/abierta mediante el tipo de dato dense_vector con índice HNSW (similitud cosine, dot_product o l2_norm) y consultas knn combinables en la misma petición con consultas léxicas (búsqueda híbrida).
  - Resaltado (highlight) nativo sobre el texto OCR y sugeridores especializados (completion suggester y phrase suggester) ideales para el endpoint /v1/suggest.
- **Desventajas para el Capstone:**
  - Mayor consumo base de memoria RAM por contenedor (máquina virtual Java, mínimo recomendable de 512 MB a 1 GB de heap en desarrollo).
  - No está diseñado como sistema de registro transaccional ACID: requiere que la fuente de verdad documental siga residiendo en PostgreSQL (OCR y Legacy) y exige un plan de reconciliación o reindexación desde eventos.

### 1.3 Análisis de Candidato B: MongoDB 7.x (Community Edition)

MongoDB es una base de datos NoSQL orientada a documentos BSON de propósito general. En su edición comunitaria autoalojada permite indexar documentos JSON/BSON flexibles, definir un índice de texto compuesto ($text) con soporte de idioma español y filtrar por campos indexados mediante árboles B-Tree.

- **Comportamiento frente al teorema CAP (prioridad CP por defecto):**
  - En su configuración estándar de conjunto de réplicas (Replica Set), MongoDB se comporta como un sistema **CP (Consistencia y Tolerancia a particiones)**: todas las escrituras y las lecturas por defecto van al nodo primario; si ocurre una partición de red y el primario pierde quórum, deja de aceptar escrituras hasta elegir un nuevo primario para evitar cerebros divididos (split-brain), aunque permite relajar la consistencia hacia lecturas secundarias (readPreference: secondaryPreferred) asumiendo consistencia eventual.
- **Ventajas para el Capstone:**
  - Huella de memoria en reposo significativamente menor que la JVM de Elasticsearch en contenedores locales.
  - Esquema flexible BSON y modelo operacional simple cuando ya se usa como almacén documental CRUD.
  - Soporte de transacciones multi-documento y escrituras con confirmación inmediata (writeConcern: majority) sin esperar un ciclo de refresh de segmentos.
- **Desventajas críticas para el Capstone:**
  - **Limitaciones severas del índice full-text ($text):** solo permite un único índice de texto por colección, no utiliza BM25 moderno con ajuste por campo tan rico como Lucene, carece de tolerancia a errores tipográficos (fuzzy search) nativa en $text y **no genera resaltado de fragmentos (snippets/highlights)** de forma nativa (obliga a descargar el texto OCR completo a la aplicación Node.js y recortar coincidencias con expresiones regulares en CPU).
  - **Sin búsqueda vectorial kNN nativa en MongoDB Community autoalojado:** la funcionalidad $vectorSearch con índices HNSW es exclusiva de MongoDB Atlas en la nube (o despliegues Atlas CLI específicos). En una instancia estándar de MongoDB Community en Docker Compose, hacer búsqueda semántica obliga a almacenar el arreglo de flotantes y calcular la similitud coseno mediante un pipeline de agregación o en la capa de aplicación (escaneo exacto O(N) sobre los documentos filtrados), lo cual degrada al crecer el volumen documental.
  - **Autocompletado limitado:** para implementar /v1/suggest en MongoDB Community se depende de expresiones regulares ($regex) sobre índices B-Tree o del índice $text por palabras completas, sin una estructura FST (Finite State Transducer) en memoria como el completion suggester de Elasticsearch.

---

## 2. Prueba de concepto básica con Elasticsearch 8 y MongoDB 7 

El código completo y ejecutable de la PoC se encuentra en [`../pocs/search-poc/`](../pocs/search-poc/):

- [`../pocs/search-poc/docker-compose.poc.yml`](../pocs/search-poc/docker-compose.poc.yml): levanta **Elasticsearch 8.15.0** (puerto 9200) y **MongoDB 7.0** (puerto 27018) con healthchecks.
- [`../pocs/search-poc/src/dataset.ts`](../pocs/search-poc/src/dataset.ts): genera **75 documentos en español** distribuidos en 5 categorías (facturas, contratos, informes técnicos, recibos académicos y pólizas de seguro) simulando eventos OcrCompleted emitidos por el Worker OCR, incluyendo vectores semánticos normalizados de 16 dimensiones.
- [`../pocs/search-poc/src/elastic.adapter.ts`](../pocs/search-poc/src/elastic.adapter.ts): adaptador para Elasticsearch con analizador español, índice vectorial HNSW (dense_vector), resaltado nativo y completion suggester.
- [`../pocs/search-poc/src/mongo.adapter.ts`](../pocs/search-poc/src/mongo.adapter.ts): adaptador para MongoDB con índice compuesto $text en español, índices B-Tree, resaltado manual por expresiones regulares y cálculo de similitud coseno en memoria.
- [`../pocs/search-poc/src/app.module.ts`](../pocs/search-poc/src/app.module.ts): aplicación NestJS que expone la API preliminar (GET /v1/search, GET /v1/suggest, POST /v1/events/ocr-completed y GET /v1/health) protegida por token Bearer JWT.
- [`../pocs/search-poc/test/search.e2e-spec.ts`](../pocs/search-poc/test/search.e2e-spec.ts): suite automatizada de 5 pruebas extremo a extremo sobre HTTP real contra ambos motores.

### 2.1 Hallazgo empírico durante la PoC en MongoDB ($text y código de idioma ISO 639-2)

Al indexar los 75 eventos OcrCompleted reales (donde el contrato de Paperless-ngx y Scribe.js utiliza el código ISO 639-2 language: "spa"), MongoDB rechazó inicialmente el lote completo con el error:

```text
MongoBulkWriteError: language override unsupported: spa (code 17262)
```

Causa: el índice $text de MongoDB inspecciona por defecto cualquier campo llamado language dentro del documento y exige nombres completos en inglés ("spanish") o códigos ISO 639-1 ("es"), fallando ante "spa". Para solucionarlo en [`../pocs/search-poc/src/mongo.adapter.ts`](../pocs/search-poc/src/mongo.adapter.ts) fue necesario declarar explícitamente language_override: "mongo_text_lang" al crear el índice de texto. En Elasticsearch el campo language se mapea limpiamente como keyword sin colisionar con el analizador del índice.

### 2.2 Resultados verificados de ejecución de la PoC y pruebas E2E

Salida real de npm run poc y npm test en [`../pocs/search-poc/`](../pocs/search-poc/):

```text
=== PoC Lab E.6: Database per Service (Elasticsearch 8 vs MongoDB 7) ===

Generated 75 OcrCompleted events across 5 Spanish document categories.

[1] Bulk Indexing (75 documents):
  - Elasticsearch: 75 indexed in 112.57 ms
  - MongoDB:       75 indexed in 34.76 ms

[2] Idempotency Check (re-delivering 5 duplicate OcrCompleted events):
  - Elasticsearch document count: 75 (expected 75)
  - MongoDB document count:       75 (expected 75)

[3] Query 1 — Full-text + Highlighting ("retención impuestos instancias almacenamiento"):
  - Elasticsearch (190.76 ms, hits=45): top="Factura electronica FE-202606 de DigitalOcean LLC por instancias EC2 y almacenamiento" (score=9.827)
    Highlight ES: Factura electronica FE-202606 de DigitalOcean LLC por <mark>instancias</mark> EC2 y <mark>almacenamiento</mark>
  - MongoDB       (7.2 ms, hits=15): top="Factura electronica FE-202641 de Cloudflare Inc por instancias EC2 y almacenamiento" (score=5.3846)
    Highlight Mongo (manual regex): Factura comercial emitida por Cloudflare Inc. Detalle del consumo mensual de <mark>instancias</mark> EC2, buckets de <mark>almacenamiento</mark> de objetos y transferencia de red d...

[4] Query 2 — Full-text + Filters (document_type="contrato", date_from="2026-04-01"):
  - Elasticsearch (92.15 ms): 7 matching documents
  - MongoDB       (5.23 ms): 7 matching documents

[5] Query 3 — Semantic Vector Search (kNN cosine: "gastos de servidores cloud y hosting en la nube"):
  - Elasticsearch native HNSW kNN (17.13 ms): top="Factura electronica FE-202631 de Amazon Web Services por instancias EC2 y almacenamiento" [type=factura, score=0.9275]
  - MongoDB in-memory cosine scan (10.4 ms): top="Factura electronica FE-202631 de Amazon Web Services por instancias EC2 y almacenamiento" [type=factura, score=0.8537]

[6] Query 4 — Autocomplete Suggest (prefix="Poliza colectiva"):
  - Elasticsearch Completion Suggester (19.7 ms): 1 suggestions -> "Poliza colectiva de seguro medico y cobertura hospitalaria POL-9030 (Allianz Colombia)"
  - MongoDB Regex Scan                 (2.42 ms): 3 suggestions -> "Poliza colectiva de seguro medico y cobertura hospitalaria POL-9005 (Sura Seguros Corporativos)"

PASS test/search.e2e-spec.ts
  Lab E.6 — Search Database per Service PoC (Elasticsearch vs MongoDB)
    ✓ indexes 75 documents in both Elasticsearch and MongoDB and preserves idempotency on duplicate OcrCompleted events (80 ms)
    ✓ rejects unauthenticated requests to /v1/search with 401 Unauthorized (3 ms)
    ✓ executes full-text search with Spanish stemming, filters, pagination and native highlights on Elasticsearch and MongoDB (102 ms)
    ✓ executes semantic vector search (kNN cosine similarity) and ranks cloud invoices at the top for conceptual cloud queries (16 ms)
    ✓ serves autocomplete suggestions on /v1/suggest for both engines (12 ms)

Test Suites: 1 passed, 1 total (5 passed)
```

---

## 3. Tabla comparativa y justificación de la decisión tecnológica

### 3.1 Tabla comparativa: Elasticsearch 8.15 vs. MongoDB 7.0 Community

| Criterio de evaluación | Elasticsearch 8.15 (Elegido) | MongoDB 7.0 Community | Impacto en el Capstone |
| --- | --- | --- | --- |
| **Clasificación CAP y modelo de consistencia** | Prioridad **AP en consultas** y modelo **Near Real-Time (NRT)** con consistencia eventual (refresh_interval: 1s). | Prioridad **CP por defecto** en Replica Set (lecturas/escrituras al primario); lecturas secundarias opcionales. | En el servicio de Búsqueda la prioridad de negocio es la disponibilidad de lectura y la absorción asíncrona de eventos desde RabbitMQ. |
| **Calidad de búsqueda full-text en español** | **Alta:** algoritmo BM25 nativo, analizador español configurable por campo, pesos (title^3, content) y tolerancia a errores tipográficos (fuzziness: AUTO). En la Consulta 1 recuperó 45 documentos relevantes (incluyendo coincidencias por raíz léxica). | **Media-Baja:** un único índice $text por colección, sin fuzziness nativo y colisión por defecto con el campo language="spa" (código 17262). En la Consulta 1 solo recuperó 15 documentos. | Los textos extraídos por OCR suelen contener ruido o variaciones ortográficas donde BM25 + fuzziness de Elasticsearch marca una diferencia directa. |
| **Búsqueda semántica (vectores kNN)** | **Nativa en versión abierta:** tipo dense_vector con índice HNSW y consulta knn ejecutada dentro de Lucene, combinable con filtros y con BM25 (búsqueda híbrida). | **No disponible en Community autoalojado:** $vectorSearch es exclusivo de MongoDB Atlas; obligó en la PoC a traer los candidatos a Node.js y calcular similitud coseno en memoria O(N). | Con miles de páginas OCR, escanear vectores en la memoria del microservicio Node.js es inviable; se requiere un índice vectorial HNSW en el motor. |
| **Resaltado de fragmentos (Highlighting)** | **Nativo:** devuelve fragmentos exactos con etiquetas <mark> tanto en título como en contenido sin transferir todo el documento. | **Inexistente:** la aplicación debe descargar el campo content completo y aplicar expresiones regulares en CPU. | El frontend de Paperless-ngx muestra fragmentos resaltados en cada resultado de búsqueda. |
| **Autocompletado (/v1/suggest)** | **Nativo (Completion Suggester):** estructura FST en memoria con soporte de prefijos, pesos y tolerancia a errores tipográficos (fuzzy: 1). | **Manual ($regex):** escaneo de prefijo/subcadena sobre B-Tree sin tolerancia a errores tipográficos ni ranking de sugerencias. | /v1/suggest debe responder en pocos milisegundos mientras el usuario escribe en la barra de búsqueda. |
| **Idempotencia ante eventos duplicados** | **Nativa por _id:** indexar con PUT /_doc/{document_id} sobrescribe la versión del documento sin duplicar (verificado: 75 docs tras 5 reentregas). | **Nativa por upsert:** updateOne con filtro { document_id } y upsert: true (verificado: 75 docs tras 5 reentregas). | Ambos motores cumplen la idempotencia requerida por la entrega at-least-once de RabbitMQ. |
| **Consumo de recursos en Docker local** | Medio-Alto (~512 MB de heap JVM asignado en `docker-compose.poc.yml`). | Bajo (~80–120 MB de RAM en reposo). | Es el principal trade-off asumido al elegir Elasticsearch; se mitiga fijando ES_JAVA_OPTS=-Xms512m -Xmx512m en desarrollo. |

### 3.2 Justificación de la elección: Elasticsearch

El equipo elige **Elasticsearch 8.x** como base de datos del Microservicio de Búsqueda (decisión registrada en [`adr/0010-elasticsearch-motor-busqueda.md`](adr/0010-elasticsearch-motor-busqueda.md)). Aunque MongoDB 7 tuvo menor latencia bruta en un lote pequeño de 75 registros en memoria y consume menos RAM en reposo, **no cumple de forma nativa en su edición comunitaria autoalojada tres requisitos centrales del servicio de búsqueda**: (1) carece de índices vectoriales HNSW ($vectorSearch solo existe en Atlas), lo que obliga a evaluar la similitud coseno en la memoria de Node.js con complejidad O(N); (2) no ofrece resaltado de fragmentos (highlighting), obligando a transferir y procesar por regex todo el texto OCR en la aplicación; y (3) su único índice $text carece de tolerancia a errores tipográficos (fuzziness) y de autocompletado basado en FST. Elasticsearch resuelve de forma nativa en una sola petición la búsqueda léxica BM25 en español, la búsqueda vectorial kNN sobre dense_vector, la búsqueda híbrida, los filtros facetados, el resaltado y el endpoint /v1/suggest.

---

## 4. API preliminar del Microservicio de Búsqueda — API-First

La especificación completa en formato OpenAPI 3.0.3 se encuentra en [`openapi-search-v1.yaml`](openapi-search-v1.yaml) y está implementada en el controlador NestJS de la PoC ([`../pocs/search-poc/src/app.module.ts`](../pocs/search-poc/src/app.module.ts)).

### 4.1 Resumen de endpoints definidos

| Método y Ruta | Propósito | Parámetros principales / Body | Respuesta exitosa | Seguridad |
| --- | --- | --- | --- | --- |
| GET /v1/search | Búsqueda documental paginada (full-text, semántica o híbrida) con filtros y resaltado | Query: q, mode (fulltext \| semantic \| hybrid), document_type, correspondent, tag, date_from, date_to, page (default 1), page_size (default 10, máx 50) | 200 OK — SearchResponse con total, page, page_size, took_ms e items[] (incluyendo score y highlights[]) | Bearer JWT (Keycloak / SearchJwtGuard) |
| GET /v1/suggest | Autocompletado rápido de títulos y términos documentales por prefijo | Query: prefix (mínimo 2 caracteres), limit (default 5, máx 20) | 200 OK — SuggestResponse con prefix, took_ms y suggestions[] (text, document_id, document_type, score) | Bearer JWT (Keycloak / SearchJwtGuard) |
| POST /v1/events/ocr-completed | Ingestión idempotente de un evento OcrCompleted (espejo HTTP del consumidor AMQP) | Body JSON: OcrCompletedEvent (event_id, correlation_id, payload con job_id, external_reference, title, text, metadatos y result_ref) | 202 Accepted — { status: "INDEXED", document_id, event_id } | Bearer JWT (scope de servicio) |
| GET /v1/health | Sonda de salud (liveness / readiness) y conteo de documentos indexados | Sin parámetros | 200 OK — HealthResponse | Público (uso interno de orquestador / Kong Gateway) |

### 4.2 Flujo de seguridad mínima con JWT en el Search Service

En línea con [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md) y [`api-gateway-fase2.md`](api-gateway-fase2.md):

1. Toda petición hacia GET /v1/search o GET /v1/suggest debe incluir la cabecera Authorization: Bearer <JWT>.
2. En el borde (Fase 2), **Kong Gateway** valida la estructura y firma del JWT contra el endpoint JWKS de **Keycloak** e inyecta la cabecera X-Correlation-ID.
3. Dentro del **Microservicio de Búsqueda**, el guard de autenticación (SearchJwtGuard en la PoC, que evoluciona a validación JWKS stateless en Fase 2) verifica la validez del token antes de ejecutar cualquier consulta sobre Elasticsearch; si el token falta o es inválido, responde inmediatamente con HTTP 401 Unauthorized (verificado en la prueba E2E de [`../pocs/search-poc/test/search.e2e-spec.ts`](../pocs/search-poc/test/search.e2e-spec.ts)).

---

## 5. Modelado preliminar: Ownership de datos, Mappings y Pipeline de Indexación

### 5.1 Propiedad de los datos (Data Ownership) entre servicios

Para evitar acoplamiento por base de datos compartida y disputas de escritura, cada servicio es propietario exclusivo de su modelo y almacén:

| Servicio | Base de datos propia | Entidad / Agregado raíz | Datos de los que es dueño (Fuente de verdad) | Qué consume de otros servicios |
| --- | --- | --- | --- | --- |
| **Monolito Paperless-ngx (Legacy)** | PostgreSQL Legacy + Filesystem (`media/`) | Document | Metadatos de negocio (título asignado, corresponsal, tipo documental, etiquetas), permisos por objeto (django-guardian), workflows y archivo original/archivado final. | Recibe de forma síncrona desde la ACL el texto extraído y el PDF buscable al finalizar parse(). |
| **Microservicio OCR (Fase 1)** | PostgreSQL OCR + MinIO/S3 (bucket ocr-artifacts) | OcrJob (tablas ocr_job, outbox_message, processed_message) | Estado del trabajo de reconocimiento (QUEUED, PROCESSING, SUCCEEDED, FAILED, DEAD_LETTERED), intentos, error_code, artefactos en S3 (artifact_ref, result_ref) y texto crudo extraído por Scribe.js. | Recibe de la ACL la solicitud de creación de trabajo con artifact_ref, opciones de OCR y external_reference. |
| **Microservicio de Búsqueda (Fase 2)** | Elasticsearch 8 (índice paperless_documents_v1) | SearchDocument | Índice invertido en español, vectores de embeddings (dense_vector), sugeridores FST (title_suggest) y proyección desnormalizada de lectura para consultas rápidas. | Consume de forma asíncrona el evento de dominio OcrCompleted desde el exchange Pub/Sub ocr.events de RabbitMQ. |

Regla de propiedad: ningún servicio escribe directamente en la base de datos de otro. El servicio de Búsqueda nunca modifica el texto extraído ni los permisos; construye una proyección de lectura optimizada a partir de los eventos que recibe.

### 5.2 Mapping preliminar del índice en Elasticsearch (paperless_documents_v1)

Definición utilizada en [`../pocs/search-poc/src/elastic.adapter.ts`](../pocs/search-poc/src/elastic.adapter.ts):

```json
{
  "settings": {
    "number_of_shards": 1,
    "number_of_replicas": 0,
    "refresh_interval": "1s",
    "analysis": {
      "analyzer": {
        "spanish_custom": { "type": "spanish" }
      }
    }
  },
  "mappings": {
    "properties": {
      "document_id":    { "type": "keyword" },
      "job_id":         { "type": "keyword" },
      "last_event_id":  { "type": "keyword" },
      "title": {
        "type": "text",
        "analyzer": "spanish_custom",
        "fields": { "raw": { "type": "keyword" } }
      },
      "title_suggest":  { "type": "completion", "analyzer": "simple" },
      "content":        { "type": "text", "analyzer": "spanish_custom" },
      "correspondent":  { "type": "keyword" },
      "document_type":  { "type": "keyword" },
      "tags":           { "type": "keyword" },
      "language":       { "type": "keyword" },
      "page_count":     { "type": "integer" },
      "result_ref":     { "type": "keyword", "index": false },
      "created_at":     { "type": "date" },
      "indexed_at":     { "type": "date" },
      "embedding": {
        "type": "dense_vector",
        "dims": 16,
        "index": true,
        "similarity": "cosine"
      }
    }
  }
}
```

Decisiones clave del mapping:

- **Campos text con analizador español (title y content):** aplican tokenización, minúsculas, eliminación de stopwords en español y lematización (stemming) para búsquedas full-text con BM25.
- **Campos keyword (document_id, correspondent, document_type, tags, language):** se indexan sin analizar para filtros exactos rápidos (cláusulas filter en caché de Lucene, que no recalculan score) y agregaciones facetadas.
- **Campo completion (title_suggest):** alimenta el FST en memoria para responder a GET /v1/suggest en milisegundos.
- **Campo dense_vector (embedding):** indexa el vector numérico en un grafo HNSW con métrica de similitud coseno para consultas semánticas (knn).

### 5.3 Pipeline de indexación por eventos e idempotencia

El flujo de ingestión sigue el patrón de coreografía documentado en [`diagrams/vigentes/subida-modern-saga.puml`](diagrams/vigentes/subida-modern-saga.puml):

```text
Worker OCR (Scribe.js)
  │  1. Transacción SQL en PostgreSQL OCR:
  │     UPDATE ocr_job SET status='SUCCEEDED' + INSERT outbox_message (OcrCompleted)
  ▼
OutboxRelay (OCR Service)
  │  2. Publica evento OcrCompleted (publisher confirms)
  ▼
RabbitMQ Exchange Pub/Sub (ocr.events) ──> Quorum Queue (search.indexing)
                                               │
                                               │ 3. Entrega at-least-once (prefetch acotado)
                                               ▼
                                      Search Indexing Consumer
                                               │ 4. Calcula embedding semántico del texto OCR
                                               │ 5. Upsert idempotente:
                                               │    PUT /paperless_documents_v1/_doc/{document_id}
                                               │ 6. Envía ACK manual a RabbitMQ
                                               ▼
                                      Elasticsearch (Search DB)
```

Por qué el pipeline es idempotente:

- RabbitMQ garantiza entrega **at-least-once**, por lo que un mismo evento OcrCompleted puede entregarse más de una vez si el consumidor cae antes de enviar el ACK.
- Al utilizar el identificador estable del documento (document_id / external_reference) como identificador _id del documento en Elasticsearch (PUT /paperless_documents_v1/_doc/{document_id}), cualquier reentrega realiza un reemplazo determinista del mismo registro sin crear duplicados (comprobado en el paso 2 de la PoC: 75 documentos antes y después de reenviar 5 eventos repetidos).

---

## 6. Trade-offs de consistencia (CAP), Saga y Plan de Reconciliación

### 6.1 Decisiones CAP por tramo del flujo documental

En un sistema distribuido con particiones de red inevitables (P), no todos los tramos del Capstone tienen la misma necesidad de negocio. Aplicamos una estrategia diferenciada por tramo:

| Tramo del flujo | Prioridad CAP / Modelo | Mecanismo aplicado | Justificación de negocio y técnica |
| --- | --- | --- | --- |
| **Tramo 1: Subida en Paperless-ngx -> ACL -> Recepción y Estado en Microservicio OCR** | **CP (Consistencia fuerte / ACID local)** | Transacción ACID en PostgreSQL OCR (INSERT ocr_job + INSERT outbox_message y actualización condicional de estado con tabla processed_message) y ACK manual en RabbitMQ solo tras persistir en S3 y PostgreSQL. | No es aceptable perder un documento subido ni reportar un trabajo OCR como SUCCEEDED si el PDF buscable o el texto extraído no quedaron guardados de forma durable. Se prioriza la consistencia sobre la disponibilidad de escritura si PostgreSQL OCR o S3 sufren una partición. |
| **Tramo 2: Finalización de OCR -> Indexación y Consultas en Microservicio de Búsqueda** | **AP / Modelo BASE (Basically Available, Soft state, Eventual consistency)** | Coreografía asíncrona mediante exchange Pub/Sub en RabbitMQ (ocr.events -> cola search.indexing) e indexación Near Real-Time en Elasticsearch (refresh_interval: 1s). | Para el usuario que consulta documentos, la **disponibilidad continua de búsqueda** es prioritaria frente a la consistencia inmediata: es completamente tolerable que un documento recién procesado por OCR tarde entre 1 y 2 segundos en aparecer en /v1/search, y que si el servicio de Búsqueda cae temporalmente, el flujo de subida y OCR en Paperless-ngx no se detenga. |

### 6.2 Manejo de fallas en cascada (Saga Coreografiada vs. Orquestación) y reconstrucción desde eventos

1. **Aislamiento ante fallas en cascada en el flujo de subida e indexación (Saga):**
   - En la ingesta hacia el servicio OCR (orquestada por la ACL), si la API OCR o el almacenamiento S3 fallan, el **Circuit Breaker** en la ACL ([ADR-0008](adr/0008-circuit-breaker-acl.md)) abre el circuito y devuelve inmediatamente ENGINE_UNAVAILABLE, liberando al worker de Celery del monolito en milisegundos y permitiendo activar el rollback por score (PAPERLESS_ACL_SCORE=0) hacia el parser local sin tumbar Paperless-ngx.
   - En el tramo asíncrono hacia el Microservicio de Búsqueda (coreografía), **no se requiere revertir ni compensar el OCR si la indexación falla**: dado que el OCR ya produjo un hecho de negocio válido (OcrCompleted), la compensación hacia adelante (forward recovery) consiste en reintentar la indexación desde la quorum queue search.indexing con backoff TTL y, si el fallo es permanente (por ejemplo un documento con formato inválido de metadatos), desviar el evento a la Dead Letter Queue (search.indexing.dlq) para inspección y reproceso sin afectar ni bloquear al servicio de OCR ni al monolito.
2. **Reconstrucción de estado a partir de eventos (proyección estilo Event Sourcing / Outbox Replay):**
   - Dado que el índice de Elasticsearch es una vista materializada de lectura (Soft state en BASE) y la tabla outbox_message + ocr_job en PostgreSQL OCR conserva el registro histórico de todos los trabajos completados y sus eventos OcrCompleted, es posible **reconstruir desde cero todo el índice de Elasticsearch** en cualquier momento (por ejemplo tras un cambio de mappings a paperless_documents_v2 o pérdida del volumen del índice) volviendo a reproducir los eventos OcrCompleted confirmados sobre el consumidor idempotente.

### 6.3 Plan conceptual de reconciliación y reindexación

Para corregir cualquier divergencia eventual entre los documentos procesados por OCR/Paperless-ngx y los documentos presentes en el índice de Elasticsearch (por ejemplo por mensajes retenidos en search.indexing.dlq o caídas prolongadas), se definen tres mecanismos complementarios:

1. **Reentrega automática ante caídas transitorias (RabbitMQ Quorum Queue):** mientras Elasticsearch esté en mantenimiento o reiniciando, los eventos OcrCompleted permanecen persistidos en search.indexing. Al recuperar su readiness, el consumidor procesa la cola acumulada con PUT /_doc/{document_id} hasta ponerse al día.
2. **Reproceso controlado de la Dead Letter Queue (search.indexing.dlq):** los eventos que agotaron sus reintentos pasan a search.indexing.dlq; un proceso administrativo one-off (12FA Factor XII) permite reencolarlos hacia search.indexing una vez corregida la causa raíz.
3. **Job periódico de reconciliación / reindexación por ventana temporal:** una tarea programada compara los identificadores (external_reference / job_id) en estado SUCCEEDED de las últimas 24 horas contra los existentes en Elasticsearch (_mget o consulta de IDs por rango de created_at) y vuelve a emitir el evento OcrCompleted para cualquier documento faltante o desactualizado, garantizando convergencia total del índice.
