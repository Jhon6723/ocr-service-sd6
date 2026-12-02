# Integración Legacy–Modern y patrones de comunicación: Orquestación vs. Coreografía

Laboratorio E.5, Actividad 1 — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-11-01
- Equipo: Jhon Rivera Valenzuela, Fabiana Lopez Fernandez, Maria Hernandez Serrano, Leonardo Bermudez Forero
- Profesor Masterclass: Estiven Salinas Chiri
- Faculty Practitioner: Danny Rodriguez Montecinos
- Fuentes de los diagramas en `diagrams/`:
  - Subida al Legacy (estilo Saga): [`diagrams/historicos/subida-legacy-saga.puml`](diagrams/historicos/subida-legacy-saga.puml) -> [`diagrams/historicos/subida-legacy-saga.png`](diagrams/historicos/subida-legacy-saga.png)
  - Subida al Legacy (secuencia): [`diagrams/historicos/subida-legacy-secuencia.puml`](diagrams/historicos/subida-legacy-secuencia.puml) -> [`diagrams/historicos/subida-legacy-secuencia.png`](diagrams/historicos/subida-legacy-secuencia.png)
  - Subida al Modern (estilo Saga): [`diagrams/vigentes/subida-modern-saga.puml`](diagrams/vigentes/subida-modern-saga.puml) -> [`diagrams/vigentes/subida-modern-saga.png`](diagrams/vigentes/subida-modern-saga.png)
  - Subida al Modern (secuencia): [`diagrams/vigentes/subida-modern-secuencia.puml`](diagrams/vigentes/subida-modern-secuencia.puml) -> [`diagrams/vigentes/subida-modern-secuencia.png`](diagrams/vigentes/subida-modern-secuencia.png)
- Insumos relacionados: [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md), [`poc-acl-registro-decisiones.md`](poc-acl-registro-decisiones.md), [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md), [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md), [`decisions.md`](decisions.md) y ADRs [0001](adr/0001-nestjs-node-typescript.md), [0002](adr/0002-postgresql.md), [0005](adr/0005-scribe-js-motor-ocr.md), [0006](adr/0006-rabbitmq.md) y [0008](adr/0008-circuit-breaker-acl.md).

---

## 1. Análisis de Orquestación vs. Coreografía en el Capstone

En la modernización incremental de Paperless-ngx convivimos con dos contextos: el subsistema monolítico legado (donde el procesamiento de documentos nació como un flujo secuencial e imperativo) y los nuevos microservicios de OCR (Fase 1) y Búsqueda (Fase 2), que requieren autonomía de despliegue, escalado independiente y aislamiento de fallos. Por esa razón, la arquitectura no aplica un único patrón en todo el sistema, sino una combinación deliberada de **orquestación** (allí donde existe una dependencia secuencial estricta o un contrato síncrono heredado) y **coreografía** (allí donde varios servicios o consumidores deben reaccionar de forma desacoplada a hechos del dominio sin bloquear al emisor).

### 1.1 Partes del sistema que utilizan Orquestación y sus razones

1. **Pipeline de ingesta documental en el Worker Celery del legado (consume_file y ConsumerPlugin)**
   - **Dónde ocurre:** Dentro del worker de Celery de Paperless-ngx al procesar la tarea consume_file (en `src/documents/consumer.py`).
   - **Cómo funciona:** La tarea consume_file actúa como un coordinador central que ejecuta en orden estricto las validaciones preflight, detección de duplicados por checksum, lectura de códigos de barras, consulta al registro de parsers (ParserRegistry), invocación de parse() sobre el parser ganador (AclOcrParser cuando el score es 20 o RasterisedDocumentParser como fallback), lectura de resultados mediante getters (get_text, get_archive_path, get_thumbnail, get_date), persistencia del modelo Document en la base de datos del legado y aplicación de permisos y workflows.
   - **Por qué se usa orquestación:** Es un flujo lineal dentro del contexto acotado de gestión documental donde cada paso necesita el resultado inmediato del anterior: no se puede guardar la entidad Document ni generar la miniatura si parse() aún no ha devuelto el texto extraído y el PDF archivado. Además, el contrato interno ParserProtocol de Paperless-ngx es síncrono y bloqueante por diseño; mantener esa orquestación intacta nos permite interceptar el OCR mediante el patrón Strangler Fig sin reescribir el núcleo del monolito.

2. **Traducción síncrona-asíncrona en la Capa Anticorrupción (ACL en Fase 1)**
   - **Dónde ocurre:** En el contenedor NestJS de la ACL (AclController, OptionsTranslator, OcrApiClient, ResultPoller y ResultTranslator; ver C3-1 en [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md)).
   - **Cómo funciona:** Cuando el plugin delgado invoca POST /acl/v1/parse, la ACL coordina una secuencia de pasos hacia el lado moderno: valida el alcance del token entrante (scope acl), obtiene un token client credentials (scope ocr) ante el IdP, sube el documento original a Object Storage (patrón Claim Check), crea el trabajo en la API OCR mediante POST /v1/ocr/jobs, ejecuta un bucle de polling acotado (GET /v1/ocr/jobs/{id} cada ACL_POLL_INTERVAL_MS hasta ACL_TIMEOUT_MS), descarga el resultado cuando el estado pasa a SUCCEEDED y traduce el payload (o cualquier código de error estable) a la estructura que espera el plugin.
   - **Por qué se usa orquestación:** Existe una incompatibilidad temporal entre el cliente (el plugin legado necesita que parse() bloquee hasta tener el texto) y el servidor (el microservicio OCR procesa trabajos de forma asíncrona para poder escalar sus workers). Alguien debe mantener el estado de esa espera y coordinar los pasos intermedios. Centralizar esa orquestación dentro de la ACL cumple la decisión D1 y D5 de la PoC ([`poc-acl-registro-decisiones.md`](poc-acl-registro-decisiones.md)): deja al plugin Python como un adaptador mínimo sin lógica de negocio ni conocimiento de colas, jobs o S3.

3. **Ciclo de vida interno de cada trabajo en el Microservicio OCR (CreateJobUseCase y ProcessJobUseCase)**
   - **Dónde ocurre:** Dentro de la capa de aplicación de la API OCR y del Worker OCR (ver C3-2 y C3-4 en [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md)).
   - **Cómo funciona:** En la recepción, CreateJobUseCase coordina el almacenamiento de la referencia del binario y la escritura atómica de ocr_job más outbox_message en PostgreSQL. En el procesamiento, ProcessJobUseCase coordina la verificación de idempotencia en processed_message, el paso a estado PROCESSING, la descarga del archivo desde Object Storage, la ejecución del motor Scribe.js detrás del puerto OcrEngine ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)), la subida del PDF buscable resultante, la actualización del estado a SUCCEEDED (o FAILED) y el envío del ACK manual al broker.
   - **Por qué se usa orquestación:** Dentro de los límites de un único microservicio y sobre un único agregado (OcrJob), el orden de las operaciones determina la consistencia: confirmar el mensaje en RabbitMQ antes de persistir en S3 y PostgreSQL perdería el trabajo si el contenedor muere a mitad del reconocimiento. La orquestación local dentro del caso de uso garantiza la invariante de "ack solo después de persistir".

---

### 1.2 Partes del sistema que utilizan Coreografía y sus razones

1. **Despacho asíncrono de trabajos entre la API OCR y el Pool de Workers OCR (Outbox + RabbitMQ)**
   - **Dónde ocurre:** En la frontera asíncrona entre la API OCR y las N réplicas del Worker OCR a través de RabbitMQ ([ADR-0006](adr/0006-rabbitmq.md)).
   - **Cómo funciona:** Una vez que la API OCR persiste el trabajo y el registro en outbox_message, el publicador emite el mensaje en el canal de RabbitMQ y se desentiende de quién lo ejecutará. Las réplicas del Worker OCR están suscritas a la quorum queue con prefetch 1 y toman mensajes a medida que quedan libres; si un mensaje falla de forma transitoria o el worker cae sin enviar ACK, el propio broker (mediante TTL y Dead Letter Exchange, DLX) gestiona su reentrega o su desvío a la DLQ sin intervención de la API.
   - **Por qué se usa este modelo desacoplado:** El reconocimiento óptico con Scribe.js es intensivo en CPU y variable en duración según el número de páginas. Si la API OCR invocara directamente a un worker y esperara su respuesta en memoria, el escalado de la recepción HTTP quedaría atado al escalado del motor OCR. Al comunicarse mediante eventos/mensajes en cola, el productor no conoce a las instancias consumidoras y el pool de workers puede escalar de 1 a N réplicas de forma transparente.

2. **Indexación reactiva en el Microservicio de Búsqueda tras finalizar el OCR (Fase 2)**
   - **Dónde ocurre:** Entre el Microservicio OCR y el Microservicio de Búsqueda a través del bus de eventos RabbitMQ (ver [`diagrams/historicos/phase-2.png`](diagrams/historicos/phase-2.png) y alcance de Fase 2 en [ADR-0006](adr/0006-rabbitmq.md)).
   - **Cómo funciona:** Cuando el Worker OCR termina de procesar un documento y persiste su resultado, publica un evento de dominio OcrCompleted (con job_id, external_reference, el texto extraído, metadatos y la referencia result_ref) en el exchange Pub/Sub de RabbitMQ. El Microservicio de Búsqueda (Search Pool), suscrito a ese canal mediante su propia cola, reacciona al evento de forma autónoma: transforma el contenido y actualiza su propio almacén e índice de búsqueda sin que el servicio OCR ni el monolito lo llamen por REST para indexar ni bloqueen el flujo de ingesta.
   - **Por qué se usa coreografía:**
     - **Desacoplamiento de dominios:** Al contexto de OCR solo le compete extraer texto y producir el PDF buscable; no es su responsabilidad saber cómo ni cuándo se indexa ese texto para consultas.
     - **Aislamiento de fallos y resiliencia:** Si el servicio de Búsqueda está caído, en mantenimiento o reconstruyendo su índice, el servicio de OCR y la ingesta en Paperless-ngx siguen procesando documentos con normalidad. Los eventos quedan retenidos de forma durable en la quorum queue de Búsqueda y se indexan en cuanto el servicio se recupera, asumiendo consistencia eventual.
     - **Extensibilidad sin modificar al productor:** Si más adelante el sistema necesita ejecutar clasificación automática, enviar notificaciones o registrar auditoría cuando un documento termina su OCR, basta con suscribir un nuevo consumidor al evento OcrCompleted sin tocar una sola línea del servicio OCR.

---

### 1.3 Cuadro comparativo resumido

#### Tabla A — Mapa de patrones de comunicación por tramo en el Capstone

| Tramo / Interacción | Contexto (Fase) | Patrón principal | Coordinador o Canal | Actores / Servicios involucrados | Protocolo / Mecanismo | Razón principal de la elección | Trade-off asumido |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ingesta documental en el monolito (consume_file) | Subida por Paperless-ngx (Fases 1 y 2) | Orquestación | Worker Celery (consume_file / ConsumerPlugin) | SPA Paperless-ngx, Redis, Worker Celery, ParserRegistry, AclOcrParser, DB y Filesystem Legacy | Llamadas internas Python + SQL + Filesystem | No se construye una UI nueva: toda subida entra por Paperless-ngx, donde cada etapa del pipeline (duplicados, parse, archivo, permisos, workflows) depende secuencialmente de la anterior y el contrato ParserProtocol es síncrono. | El worker de Celery queda ocupado mientras dura toda la secuencia de ingesta (riesgo R1). |
| Traducción del contrato de parser a job asíncrono | Subida por Paperless-ngx (Fases 1 y 2) | Orquestación | Capa Anticorrupción (ACL: AclService + ResultPoller) | Plugin delgado, ACL, IAM/IdP, Object Storage (S3/MinIO), API OCR | HTTP REST (POST /acl/v1/parse, POST y GET /v1/ocr/jobs*) + API S3 | El plugin legado exige una llamada bloqueante única; la ACL encapsula la creación del job, el polling acotado y el mapeo de errores fuera del monolito. | Latencia acumulada por polling y necesidad de timeouts estrictos y circuit breaker ([ADR-0008](adr/0008-circuit-breaker-acl.md)). |
| Ciclo interno de procesamiento de un OcrJob | Ambos flujos (Fases 1 y 2) | Orquestación local al servicio | CreateJobUseCase y ProcessJobUseCase | API OCR, Worker OCR, PostgreSQL OCR, Object Storage, Scribe.js | SQL transaccional, llamadas a puerto OcrEngine y API S3 | Garantizar invariantes del agregado OcrJob: escribir job + outbox en una transacción y enviar ACK solo después de persistir en S3 y PostgreSQL. | Mayor cuidado en el manejo de estados e idempotencia local (processed_message). |
| Despacho de trabajos OCR hacia el pool de ejecución | Ambos flujos (Fases 1 y 2) | Coreografía / Cola asíncrona | RabbitMQ (quorum queue + DLX) | API OCR (OutboxRelay), RabbitMQ, Pool de Workers OCR (N réplicas) | AMQP 0-9-1 con prefetch 1, ACK manual y reintentos con TTL | Desacoplar la recepción HTTP del procesamiento pesado en CPU (Scribe.js) para escalar réplicas del worker según el largo de la cola. | Consistencia eventual del estado del trabajo y necesidad de tabla outbox + consumidor idempotente. |
| Indexación del documento procesado en Búsqueda | Subida al sistema Modernizado (Fase 2) | Coreografía por eventos | RabbitMQ (exchange Pub/Sub de eventos: ocr.events) | Worker OCR (emisor), RabbitMQ, Microservicio de Búsqueda (suscriptor), Search DB | AMQP Pub/Sub (evento OcrCompleted) | El OCR y el monolito no deben esperar al indexador externo; al finalizar el OCR se emite OcrCompleted y Search actualiza su índice propio de forma autónoma. | La búsqueda tiene consistencia eventual (breve ventana entre fin del OCR y aparición en resultados). |

#### Tabla B — Comparación general: Orquestación vs. Coreografía en el Capstone

| Criterio | Orquestación (ej. Worker Celery, ACL en Fase 1) | Coreografía (ej. OCR -> Search y OCR -> ACL en Fase 2 vía RabbitMQ) |
| --- | --- | --- |
| **Control del flujo** | Centralizado en un componente coordinador que conoce los pasos y decide qué invocar después. | Distribuido: el emisor publica un evento de dominio y cada servicio suscrito decide cómo reaccionar. |
| **Acoplamiento entre servicios** | Mayor acoplamiento temporal y de contrato: el orquestador conoce los endpoints de los participantes y espera sus respuestas. | Bajo acoplamiento: el servicio OCR no importa contratos de Search ni de Paperless; solo publica hechos sobre su propio dominio. |
| **Resiliencia ante caídas** | Si un servicio invocado falla en la cadena síncrona, el orquestador se bloquea o aborta el flujo completo (mitigado con circuit breaker y rollback por score). | Alta tolerancia a fallos temporales: si Search o la sincronización al legado caen, RabbitMQ retiene los eventos en quorum queues hasta que se recuperen. |
| **Escalabilidad** | Limitada por el eslabón más lento de la llamada bloqueante (por ejemplo, workers de Celery esperando el polling de la ACL). | Escalado horizontal independiente por servicio y por cola según la tasa de consumo de cada suscriptor. |
| **Observabilidad y depuración** | Más simple de seguir porque el estado del proceso vive en el coordinador (logs secuenciales y respuesta directa). | Más difícil de rastrear de extremo a extremo; exige propagar correlation_id en todos los mensajes y logs JSON estructurados. |
| **Cuándo se justifica en nuestro proyecto** | Cuando el contrato heredado impone respuesta síncrona (ParserProtocol) o cuando los pasos alteran un mismo agregado transaccional. | Cuando el resultado de un contexto (OCR completado) dispara efectos en otros contextos autónomos (indexación en Search, sincronización al legado). |

---

## 2. Diagrama de interacción — Subida de un documento al sistema Legacy

Este escenario corresponde a la **Fase 1 de migración (coexistencia mediante Strangler Fig)**: el usuario sube el documento por la interfaz actual del monolito Paperless-ngx, pero el reconocimiento óptico ya no lo ejecuta Tesseract dentro del contenedor de Python, sino el microservicio OCR modernizado a través del plugin delgado y la Capa Anticorrupción (ACL).

### 2.1 Vista de componentes y canales con pasos numerados (estilo Saga)

![Subida de documento al sistema Legacy — Vista estilo Saga](diagrams/historicos/subida-legacy-saga.png)

- Fuente PlantUML: [`diagrams/historicos/subida-legacy-saga.puml`](diagrams/historicos/subida-legacy-saga.puml)
- Imagen renderizada: [`diagrams/historicos/subida-legacy-saga.png`](diagrams/historicos/subida-legacy-saga.png)

### 2.2 Diagrama de secuencia completo (Subida al Legacy)

![Subida de documento al sistema Legacy — Diagrama de secuencia](diagrams/historicos/subida-legacy-secuencia.png)

- Fuente PlantUML: [`diagrams/historicos/subida-legacy-secuencia.puml`](diagrams/historicos/subida-legacy-secuencia.puml)
- Imagen renderizada: [`diagrams/historicos/subida-legacy-secuencia.png`](diagrams/historicos/subida-legacy-secuencia.png)

### 2.3 Explicación del flujo y de los actores involucrados

1. **Entrada y encolado en el monolito (pasos 1 a 3 en vista Saga / sección 1 de secuencia):**
   - El **Usuario final** sube el archivo desde la SPA de Paperless-ngx hacia el endpoint POST /api/documents/post_document/ de la **API del Monolito**.
   - El monolito valida permisos del usuario, guarda el archivo en el directorio temporal scratch/ del **Filesystem Legacy** y encola la tarea asíncrona consume_file en el **Broker Legacy (Redis / Valkey)**, devolviendo de inmediato el identificador de tarea al navegador.
2. **Orquestación del pipeline de ingesta en el Worker Celery (pasos 4 y 5):**
   - El **Worker Celery** toma la tarea consume_file y actúa como **orquestador del pipeline documental**: ejecuta validaciones preflight, verifica que el documento no esté duplicado y consulta el **ParserRegistry**.
   - Gracias al mecanismo del patrón Strangler Fig (decisión D7 de la PoC), cuando PAPERLESS_ACL_SCORE es mayor a cero y PAPERLESS_REMOTE_OCR_MODE lo habilita, el plugin **AclOcrParser** gana la selección con score 20 frente al score 10 del parser interno de Tesseract. El consumidor invoca de forma síncrona parse() sobre el plugin.
3. **Orquestación de traducción en la Capa Anticorrupción (pasos 5 a 8 y 14 a 15):**
   - El plugin delgado no contiene lógica de negocio: hace un único POST /acl/v1/parse a la **ACL (NestJS)** enviando el token de alcance acl.
   - La **ACL** actúa como **orquestadora de la frontera**: valida el token entrante, solicita al **Proveedor de Identidad (IAM / Keycloak)** un token client credentials con alcance ocr, sube el binario original a **Object Storage (MinIO / S3)** aplicando el patrón Claim Check para obtener artifact_ref, traduce las opciones de Django al DTO moderno y crea el trabajo mediante POST /v1/ocr/jobs en la **API OCR**.
4. **Recepción transaccional y despacho asíncrono por cola (pasos 9 a 13):**
   - La **API OCR** guarda en una sola transacción en **PostgreSQL OCR** el registro en ocr_job (estado QUEUED) y el mensaje en outbox_message ([ADR-0006](adr/0006-rabbitmq.md)), y responde 202 Accepted con el job_id.
   - El relay del outbox publica el evento JobQueued en la quorum queue de **RabbitMQ**. Una réplica libre del **Pool de Workers OCR** (con prefetch 1) consume el mensaje, comprueba idempotencia en la tabla processed_message, descarga el binario desde Object Storage, ejecuta el reconocimiento con **Scribe.js** detrás del puerto OcrEngine ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)), sube el PDF buscable resultante (result_ref), actualiza el trabajo a SUCCEEDED en PostgreSQL OCR y confirma el mensaje con ACK manual.
5. **Espera acotada, retorno al legado e indexación (pasos 14 a 19):**
   - Mientras el worker procesa, el componente **ResultPoller** de la ACL consulta periódicamente GET /v1/ocr/jobs/{id} hasta detectar el estado SUCCEEDED (o hasta que venza ACL_TIMEOUT_MS), recupera el texto y el PDF desde GET /v1/ocr/jobs/{id}/result + Object Storage y los devuelve traducidos al plugin.
   - El **Worker Celery** retoma el control: extrae la miniatura, persiste la entidad Document en la **Base de datos Legacy** junto con los archivos finales en media/, ejecuta los workflows y emite la señal de documento guardado (signal post_save en Fase 1, que evoluciona a evento en el bus en Fase 2) para que el subsistema de **Búsqueda** actualice su índice de forma desacoplada.

---

## 3. Diagrama de interacción — Subida de un documento al sistema Modernizado (Fase 2 — Sin UI nueva)

Este escenario corresponde a la **Fase 2 de la arquitectura objetivo** tras descartar la construcción de una interfaz de usuario nueva: se conserva la **SPA de Paperless-ngx existente** como única interfaz gráfica y toda subida de documentos sigue entrando por el monolito Paperless-ngx (que es dueño de la ingesta documental, permisos y workflows). El reconocimiento óptico se delega al **Microservicio OCR** mediante el plugin delgado y la **ACL**, y al finalizar el procesamiento el Worker OCR publica el evento de dominio **OcrCompleted** en **RabbitMQ** para que el **Microservicio de Búsqueda** indexe de forma autónoma por coreografía de eventos.

### 3.1 Vista de componentes y canales con pasos numerados (estilo Saga)

![Subida de documento al sistema Modernizado — Vista estilo Saga](diagrams/vigentes/subida-modern-saga.png)

- Fuente PlantUML: [`diagrams/vigentes/subida-modern-saga.puml`](diagrams/vigentes/subida-modern-saga.puml)
- Imagen renderizada: [`diagrams/vigentes/subida-modern-saga.png`](diagrams/vigentes/subida-modern-saga.png)

### 3.2 Diagrama de secuencia completo (Subida al Modern)

![Subida de documento al sistema Modernizado — Diagrama de secuencia](diagrams/vigentes/subida-modern-secuencia.png)

- Fuente PlantUML: [`diagrams/vigentes/subida-modern-secuencia.puml`](diagrams/vigentes/subida-modern-secuencia.puml)
- Imagen renderizada: [`diagrams/vigentes/subida-modern-secuencia.png`](diagrams/vigentes/subida-modern-secuencia.png)

### 3.3 Explicación del flujo y de los actores involucrados

1. **Entrada por la SPA actual de Paperless-ngx y Orquestación en Celery (pasos 1 a 5 en vista Saga / sección 1 de secuencia):**
   - No se construye una SPA nueva: el **Usuario final** sube el archivo desde la **SPA existente de Paperless-ngx** hacia POST /api/documents/post_document/ de la **API del Monolito**.
   - El monolito valida permisos, guarda el temporal en `scratch/` y encola consume_file en **Redis / Valkey**. El **Worker Celery** ejecuta validaciones preflight, detección de duplicados y selecciona del **ParserRegistry** el plugin **AclOcrParser** (score=20 > 10), invocando parse() de forma síncrona.
2. **Orquestación síncrono-asíncrono en la Capa Anticorrupción (pasos 5 a 8 / sección 2 de secuencia):**
   - El plugin delgado realiza un único POST /acl/v1/parse a la **ACL (NestJS)** con el token de alcance acl.
   - La **ACL** valida el alcance entrante, solicita un token client credentials (alcance ocr) al **Proveedor de Identidad (IAM / Keycloak)**, sube el binario original a **Object Storage (MinIO / S3)** aplicando el patrón Claim Check (artifact_ref) e invoca POST /v1/ocr/jobs en la **API del Microservicio OCR** adjuntando opciones y external_reference.
3. **Orquestación local y procesamiento en el Microservicio OCR (pasos 9 a 13 / sección 3 de secuencia):**
   - La **API OCR** inserta de forma transaccional el agregado OcrJob (estado QUEUED) y el mensaje en outbox_message dentro de **PostgreSQL OCR**, devolviendo 202 Accepted (job_id) a la ACL.
   - El relay publica el comando JobQueued en la cola ocr.jobs.queue de **RabbitMQ**. Una réplica del **Pool de Workers OCR** lo consume con prefetch 1, registra processed_message para garantizar idempotencia, descarga el documento desde Object Storage, ejecuta **Scribe.js** detrás del puerto OcrEngine y sube el PDF buscable (result_ref) a Object Storage.
   - En una transacción atómica en **PostgreSQL OCR**, el Worker OCR marca el trabajo como SUCCEEDED, inserta en outbox_message el evento de dominio **OcrCompleted** (con job_id, external_reference, texto extraído y result_ref) y envía ACK manual a RabbitMQ.
4. **Retorno orquestado al Legacy y Coreografía paralela hacia el Microservicio de Búsqueda (pasos 14a-17a y 14b-16b / sección 4 de secuencia):**
   - **Rama A — Cierre de orquestación en ACL y persistencia en Paperless-ngx (pasos 14a a 17a):** El componente **ResultPoller** de la ACL detecta el estado SUCCEEDED mediante polling acotado (GET /v1/ocr/jobs/{id}), recupera el texto y el PDF desde GET /v1/ocr/jobs/{id}/result + Object Storage y los devuelve traducidos al plugin. El **Worker Celery** genera la miniatura, persiste la entidad Document en la **Base de datos Legacy** y `media/`, y aplica permisos y workflows.
   - **Rama B — Coreografía pura hacia el Microservicio de Búsqueda (pasos 14b a 16b):** En paralelo, el OutboxRelay de OCR publica el evento **OcrCompleted** en el **Canal de eventos de dominio (exchange Pub/Sub ocr.events de RabbitMQ)**. El **Pool del Microservicio de Búsqueda (Search Service)** consume el evento desde su cola search.indexing, verifica idempotencia, construye su agregado SearchDocument e indexa el texto y los metadatos en su propio **Almacén e Índice Search** con consistencia eventual, sin que el servicio OCR ni el monolito conozcan ni esperen al indexador.

---

## 4. Comparación entre ambos flujos (Fase 1 vs. Fase 2 sin UI nueva)

| Aspecto | Subida en Fase 1 (Solo OCR extraído) | Subida en Fase 2 (OCR + Búsqueda extraídos, sin UI nueva) |
| --- | --- | --- |
| **Interfaz y punto de entrada** | SPA existente de Paperless-ngx -> API del monolito (PostDocumentView). | Se mantiene la misma SPA existente de Paperless-ngx -> API del monolito (PostDocumentView); no se construye una UI nueva. |
| **Orquestación de ingesta y ACL** | Worker Celery invoca al plugin delgado (score=20), que delega en la ACL (POST /acl/v1/parse) con polling acotado hacia la API OCR. | Idéntica: toda subida entra por Paperless-ngx y la ACL mantiene el puente síncrono-asíncrono hacia la API OCR sin duplicar documentos ni OCR. |
| **Emisión de eventos en el Worker OCR** | El Worker OCR procesa el comando de la cola ocr.jobs.queue y actualiza el estado en PostgreSQL OCR para que la ACL lo consulte. | Además de actualizar el estado para la ACL, el Worker OCR registra en el outbox y publica el evento de dominio OcrCompleted en el exchange Pub/Sub ocr.events de RabbitMQ. |
| **Cómo se actualiza la Búsqueda** | Al final del pipeline de Celery dentro del monolito (índice local Whoosh/Tantivy disparado por signal post_save). | Por coreografía de eventos: el Microservicio de Búsqueda se suscribe al evento OcrCompleted en RabbitMQ e indexa en su propia base de datos (Database per Service) con consistencia eventual. |
| **Aislamiento ante fallos de Búsqueda** | El indexado ocurre dentro del proceso del monolito. | Si el Microservicio de Búsqueda cae o está lento, la subida y el OCR en Paperless-ngx completan sin bloquearse; RabbitMQ retiene OcrCompleted hasta que Search se recupere. |

---

## 5. Reflexión personal

Al armar los dos flujos y compararlos uno al lado del otro me quedó mucho más clara la diferencia práctica entre orquestación y coreografía, porque antes los veía solo como definiciones teóricas de maneras de conectar servicios. En lo personal me llamó mucho la atención ver cómo cambia el papel de la ACL entre la Fase 1 y la Fase 2: cuando el documento entra por el sistema legacy, estamos obligados a orquestar desde Celery y hacer polling en la ACL porque el contrato ParserProtocol de Paperless-ngx espera que la función le devuelva el texto ahí mismo; en cambio, cuando la subida entra por el sistema modernizado, el servicio de OCR solo publica el evento de que terminó y tanto Búsqueda como la ACL reaccionan por su cuenta desde RabbitMQ sin que el OCR tenga que conocerlos. Confieso que al principio me costó decidir qué partes seguían siendo orquestación dentro del flujo moderno — sobre todo distinguir entre la cola de comandos interna del worker OCR y el canal de eventos hacia otros servicios — pero al dibujarlo estilo Saga con los canales separados se entiende mucho mejor por qué ambos patrones conviven en el mismo proyecto.
