# ADR-0010: Elasticsearch como motor de base de datos del Microservicio de Búsqueda

- Estado: Aceptado (derivado de la PoC del Laboratorio E.6; no implica aprobación del PO)
- Fecha de registro: 2026-11-08
- Decisores: Equipo del capstone
- Alcance: almacén e índice propio del Microservicio de Búsqueda (Fase 2) bajo el patrón Database per Service

## Contexto

En la Fase 2 del proyecto se extrae el subsistema de Búsqueda de Paperless-ngx (actualmente acoplado al filesystem del monolito mediante Whoosh/Tantivy) hacia un microservicio independiente que recibe eventos OcrCompleted desde RabbitMQ ([ADR-0006](0006-rabbitmq.md)). Aplicando el patrón Database per Service, el servicio de Búsqueda requiere una base de datos especializada que soporte:

1. Búsqueda de texto completo (full-text) en español con lematización (stemming), ranking de relevancia BM25 y tolerancia a errores tipográficos (fuzziness).
2. Búsqueda semántica mediante vectores (embeddings) con índice de vecinos más cercanos (kNN) y búsqueda híbrida combinada con filtros por metadatos.
3. Generación nativa de fragmentos resaltados (highlights) y autocompletado rápido para el endpoint /v1/suggest.
4. Alta disponibilidad de lectura y consistencia eventual alineada con la ingesta asíncrona por eventos.

En el Laboratorio E.6 ([`../poc-busqueda-cap-evaluacion.md`](../poc-busqueda-cap-evaluacion.md)) se implementó una prueba de concepto en [`../../pocs/search-poc/`](../../pocs/search-poc/) indexando 75 documentos en español tanto en **Elasticsearch 8.15** como en **MongoDB 7.0 (Community Edition)**.

## Decisión

Se elige **Elasticsearch 8.x** como motor de base de datos e indexación propio del Microservicio de Búsqueda.

Esta decisión implica:

- El Microservicio de Búsqueda es el único propietario de su índice en Elasticsearch (Database per Service); ni el monolito Paperless-ngx ni el servicio de OCR leen o escriben directamente en Elasticsearch.
- La indexación se realiza de forma asíncrona e idempotente consumiendo el evento OcrCompleted desde RabbitMQ y utilizando el identificador documental (document_id / external_reference) como clave primaria del documento en el índice.
- Se asume consistencia eventual (Near Real-Time con refresh_interval de 1s y modelo BASE) entre la finalización del OCR y la visibilidad del documento en los resultados de búsqueda.

## Justificación

- **Soporte nativo completo de búsqueda léxica y semántica en versión abierta:** Elasticsearch incluye en su distribución autoalojada tanto el analizador español con ranking BM25 como campos dense_vector con índices HNSW y consultas knn nativas. En cambio, en MongoDB Community Edition el operador $vectorSearch no está disponible fuera de MongoDB Atlas, obligando en la PoC a realizar un escaneo O(N) en memoria para calcular similitud coseno.
- **Resaltado (highlighting) y autocompletado (/v1/suggest) integrados en el motor:** Elasticsearch devuelve fragmentos marcados con etiquetas <mark> directamente desde el índice invertido y resuelve sugerencias por prefijo mediante su estructura FST (completion suggester) con tolerancia a errores tipográficos; en MongoDB fue necesario construir el resaltado manualmente con expresiones regulares en Node.js y ejecutar escaneos por expresión regular para las sugerencias.
- **Alineación con el teorema CAP para cargas de búsqueda:** ante particiones o picos de carga, Elasticsearch prioriza la disponibilidad de lectura y escala horizontalmente mediante shards y réplicas.

## Alternativas consideradas

- **MongoDB 7.0 Community Edition:** evaluado en la PoC ([`../../pocs/search-poc/`](../../pocs/search-poc/)). Presenta menor consumo de memoria RAM en reposo y buena simplicidad para operaciones CRUD por documento, pero se descarta como motor principal de búsqueda por la ausencia de búsqueda vectorial HNSW local en la versión comunitaria, la falta de resaltado nativo de fragmentos y las limitaciones de su único índice $text por colección.
- **Compartir la base de datos PostgreSQL del legado o de OCR:** descartado porque rompe el patrón Database per Service, acopla los esquemas y convierte la base transaccional en un cuello de botella compartido.

## Consecuencias

Positivas:

- Capacidades de búsqueda full-text, semántica (kNN), híbrida, filtros facetados, resaltado y autocompletado resueltas de forma nativa en una sola consulta al motor.
- Desacoplamiento total respecto a PostgreSQL de OCR y del monolito: si Elasticsearch se reinicia o reindexa, RabbitMQ retiene los eventos OcrCompleted en la cola del servicio de Búsqueda sin afectar la ingesta ni el reconocimiento óptico.

Compromisos:

- Mayor huella de memoria RAM en el entorno de contenedores (se acota el heap de la JVM a 512 MB en desarrollo local mediante ES_JAVA_OPTS).
- Consistencia eventual (ventana de ~1 segundo por refresh_interval más latencia de la cola AMQP) y necesidad de un mecanismo de reconciliación/reindexación ante desincronizaciones.

## Referencias

- [Evaluación tecnológica, PoC de búsqueda y análisis CAP](../poc-busqueda-cap-evaluacion.md).
- [Código fuente de la PoC comparativa](../../pocs/search-poc/).
- [Contrato OpenAPI 3.0 preliminar del servicio de Búsqueda](../openapi-search-v1.yaml).
- [ADR-0006: RabbitMQ como broker de mensajería del servicio de OCR](0006-rabbitmq.md).
