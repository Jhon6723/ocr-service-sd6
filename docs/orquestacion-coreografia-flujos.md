# Integración Legacy–Modern y patrones de comunicación: Orquestación vs. Coreografía

Laboratorio E.5, Actividad 1 — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-11-01
- Equipo: Jhon Rivera Valenzuela, Fabiana Lopez Fernandez, Maria Hernandez Serrano, Leonardo Bermudez Forero
- Profesor Masterclass: Estiven Salinas Chiri
- Faculty Practitioner: Danny Rodriguez Montecinos
- Fuentes de los diagramas en `diagrams/`:
  - Subida al Legacy (estilo Saga): [`diagrams/subida-legacy-saga.puml`](diagrams/subida-legacy-saga.puml) -> [`diagrams/subida-legacy-saga.png`](diagrams/subida-legacy-saga.png)
  - Subida al Legacy (secuencia): [`diagrams/subida-legacy-secuencia.puml`](diagrams/subida-legacy-secuencia.puml) -> [`diagrams/subida-legacy-secuencia.png`](diagrams/subida-legacy-secuencia.png)
  - Subida al Modern (estilo Saga): [`diagrams/subida-modern-saga.puml`](diagrams/subida-modern-saga.puml) -> [`diagrams/subida-modern-saga.png`](diagrams/subida-modern-saga.png)
  - Subida al Modern (secuencia): [`diagrams/subida-modern-secuencia.puml`](diagrams/subida-modern-secuencia.puml) -> [`diagrams/subida-modern-secuencia.png`](diagrams/subida-modern-secuencia.png)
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

4. **Enrutamiento y control de borde en el API Gateway (Fase 2)**
   - **Dónde ocurre:** En la entrada HTTP del sistema modernizado (SPA -> API Gateway -> servicios de OCR y Búsqueda; ver [`diagrams/phase-2.png`](diagrams/phase-2.png)).
   - **Cómo funciona:** El API Gateway centraliza la validación de tokens OIDC/JWT contra el proveedor de identidad (IAM/IdP), aplica políticas de tráfico y dirige cada solicitud al balanceador del microservicio correspondiente.
   - **Por qué se usa orquestación de borde:** Evita que la SPA tenga que conocer ubicaciones físicas de múltiples servicios y asegura que las reglas de autenticación de borde se apliquen de manera uniforme antes de tocar la lógica de negocio.

---

### 1.2 Partes del sistema que utilizan Coreografía y sus razones

1. **Despacho asíncrono de trabajos entre la API OCR y el Pool de Workers OCR (Outbox + RabbitMQ)**
   - **Dónde ocurre:** En la frontera asíncrona entre la API OCR y las N réplicas del Worker OCR a través de RabbitMQ ([ADR-0006](adr/0006-rabbitmq.md)).
   - **Cómo funciona:** Una vez que la API OCR persiste el trabajo y el registro en outbox_message, el publicador emite el mensaje en el canal de RabbitMQ y se desentiende de quién lo ejecutará. Las réplicas del Worker OCR están suscritas a la quorum queue con prefetch 1 y toman mensajes a medida que quedan libres; si un mensaje falla de forma transitoria o el worker cae sin enviar ACK, el propio broker (mediante TTL y Dead Letter Exchange, DLX) gestiona su reentrega o su desvío a la DLQ sin intervención de la API.
   - **Por qué se usa este modelo desacoplado:** El reconocimiento óptico con Scribe.js es intensivo en CPU y variable en duración según el número de páginas. Si la API OCR invocara directamente a un worker y esperara su respuesta en memoria, el escalado de la recepción HTTP quedaría atado al escalado del motor OCR. Al comunicarse mediante eventos/mensajes en cola, el productor no conoce a las instancias consumidoras y el pool de workers puede escalar de 1 a N réplicas de forma transparente.

2. **Indexación reactiva en el Microservicio de Búsqueda tras finalizar el OCR (Fase 2)**
   - **Dónde ocurre:** Entre el Microservicio OCR y el Microservicio de Búsqueda a través del bus de eventos RabbitMQ (ver [`diagrams/phase-2.png`](diagrams/phase-2.png) y alcance de Fase 2 en [ADR-0006](adr/0006-rabbitmq.md)).
   - **Cómo funciona:** Cuando el Worker OCR termina de procesar un documento y persiste su resultado, publica un evento de dominio OcrCompleted (con el identificador del documento, el texto extraído, metadatos y la referencia result_ref) en el exchange Pub/Sub de RabbitMQ. El Microservicio de Búsqueda (Search Pool), suscrito a ese canal mediante su propia cola, reacciona al evento de forma autónoma: transforma el contenido y actualiza su propio almacén e índice de búsqueda sin que el servicio OCR lo llame por REST ni sepa siquiera que el servicio de Búsqueda existe.
   - **Por qué se usa coreografía:**
     - **Desacoplamiento de dominios:** Al contexto de OCR solo le compete extraer texto y producir el PDF buscable; no es su responsabilidad saber cómo ni cuándo se indexa ese texto para consultas.
     - **Aislamiento de fallos y resiliencia:** Si el servicio de Búsqueda está caído, en mantenimiento o reconstruyendo su índice, el servicio de OCR sigue procesando documentos con normalidad. Los eventos quedan retenidos de forma durable en la quorum queue de Búsqueda y se indexan en cuanto el servicio se recupera, asumiendo consistencia eventual.
     - **Extensibilidad sin modificar al productor:** Si más adelante el sistema necesita ejecutar clasificación automática, enviar notificaciones o registrar auditoría cuando un documento termina su OCR, basta con suscribir un nuevo consumidor al evento OcrCompleted sin tocar una sola línea del servicio OCR.

3. **Sincronización paralela hacia el Subsistema Legacy mediante la ACL en el flujo modernizado (Fase 2)**
   - **Dónde ocurre:** En la subida directa al sistema modernizado, entre el exchange de eventos de RabbitMQ, la Capa Anticorrupción (ACL) y el monolito Paperless-ngx.
   - **Cómo funciona:** En el escenario modernizado (donde el documento entra por la SPA y el API Gateway directo hacia los servicios nuevos), el mismo evento OcrCompleted publicado en RabbitMQ es consumido en paralelo por un segundo suscriptor: la ACL. La ACL reacciona al evento, traduce el resultado del vocabulario moderno al modelo documental del legado y sincroniza el documento con el subsistema antiguo (Old Sub-system) mientras sigan conviviendo ambos mundos.
   - **Por qué se usa coreografía:** Permite que tanto el Microservicio de Búsqueda como el adaptador hacia el monolito legado reaccionen en paralelo al mismo hecho de negocio (documento procesado), evitando que el servicio OCR tenga que orquestar llamadas al legado o conocer contratos de Paperless-ngx.

---

### 1.3 Cuadro comparativo resumido

#### Tabla A — Mapa de patrones de comunicación por tramo en el Capstone

| Tramo / Interacción | Contexto (Fase) | Patrón principal | Coordinador o Canal | Actores / Servicios involucrados | Protocolo / Mecanismo | Razón principal de la elección | Trade-off asumido |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ingesta documental en el monolito (consume_file) | Subida al Legacy (Fase 1) | Orquestación | Worker Celery (consume_file / ConsumerPlugin) | Redis, Worker Celery, ParserRegistry, AclOcrParser, DB y Filesystem Legacy | Llamadas internas Python + SQL + Filesystem | Cada etapa del pipeline (duplicados, parse, archivo, permisos, workflows) depende secuencialmente de la anterior y el contrato ParserProtocol es síncrono. | El worker de Celery queda ocupado mientras dura toda la secuencia de ingesta (riesgo R1). |
| Traducción del contrato de parser a job asíncrono | Subida al Legacy (Fase 1) | Orquestación | Capa Anticorrupción (ACL: AclService + ResultPoller) | Plugin delgado, ACL, IAM/IdP, Object Storage (S3/MinIO), API OCR | HTTP REST (POST /acl/v1/parse, POST y GET /v1/ocr/jobs*) + API S3 | El plugin legado exige una llamada bloqueante única; la ACL encapsula la creación del job, el polling acotado y el mapeo de errores fuera del monolito. | Latencia acumulada por polling y necesidad de timeouts estrictos y circuit breaker ([ADR-0008](adr/0008-circuit-breaker-acl.md)). |
| Ciclo interno de procesamiento de un OcrJob | Ambos flujos (Fases 1 y 2) | Orquestación local al servicio | CreateJobUseCase y ProcessJobUseCase | API OCR, Worker OCR, PostgreSQL OCR, Object Storage, Scribe.js | SQL transaccional, llamadas a puerto OcrEngine y API S3 | Garantizar invariantes del agregado OcrJob: escribir job + outbox en una transacción y enviar ACK solo después de persistir en S3 y PostgreSQL. | Mayor cuidado en el manejo de estados e idempotencia local (processed_message). |
| Enrutamiento y seguridad de entrada moderna | Subida al Modern (Fase 2) | Orquestación de borde | API Gateway (Kong / NGINX) | SPA, API Gateway, IAM/IdP, LB de OCR y LB de Search | HTTPS REST + OIDC / validación JWKS | Punto único de entrada para autenticar tokens y enrutar solicitudes de usuario hacia OCR o Search sin exponer la topología interna. | Introduce un componente crítico en el borde que debe operar en alta disponibilidad. |
| Despacho de trabajos OCR hacia el pool de ejecución | Ambos flujos (Fases 1 y 2) | Coreografía / Cola asíncrona | RabbitMQ (quorum queue + DLX) | API OCR (OutboxRelay), RabbitMQ, Pool de Workers OCR (N réplicas) | AMQP 0-9-1 con prefetch 1, ACK manual y reintentos con TTL | Desacoplar la recepción HTTP del procesamiento pesado en CPU (Scribe.js) para escalar réplicas del worker según el largo de la cola. | Consistencia eventual del estado del trabajo y necesidad de tabla outbox + consumidor idempotente. |
| Indexación del documento procesado en Búsqueda | Subida al Modern y Fase 2 | Coreografía por eventos | RabbitMQ (exchange Pub/Sub de eventos) | Worker OCR (emisor), RabbitMQ, Microservicio de Búsqueda (suscriptor), Search DB | AMQP Pub/Sub (evento OcrCompleted) | El OCR no debe conocer ni esperar al indexador; si Search cae o va lento, el OCR sigue operando y Search se pone al día al recuperarse. | La búsqueda tiene consistencia eventual (breve ventana entre fin del OCR y aparición en resultados). |
| Sincronización de documentos modernos hacia el legado | Subida al Modern (Fase 2) | Coreografía (disparo) + Orquestación interna en ACL | RabbitMQ (evento) + ACL (traductor hacia Legacy) | Worker OCR, RabbitMQ, ACL, IAM/IdP, Monolito Paperless-ngx, DB Legacy | AMQP Pub/Sub -> HTTP REST hacia el subsistema Legacy | Reaccionar en paralelo al mismo evento OcrCompleted que consume Search sin acoplar el servicio OCR con el modelo ni la disponibilidad del monolito. | Trazabilidad distribuida más compleja; requiere correlation_id y cola de sincronización con DLQ propia. |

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

![Subida de documento al sistema Legacy — Vista estilo Saga](diagrams/subida-legacy-saga.png)

- Fuente PlantUML: [`diagrams/subida-legacy-saga.puml`](diagrams/subida-legacy-saga.puml)
- Imagen renderizada: [`diagrams/subida-legacy-saga.png`](diagrams/subida-legacy-saga.png)

### 2.2 Diagrama de secuencia completo (Subida al Legacy)

![Subida de documento al sistema Legacy — Diagrama de secuencia](diagrams/subida-legacy-secuencia.png)

- Fuente PlantUML: [`diagrams/subida-legacy-secuencia.puml`](diagrams/subida-legacy-secuencia.puml)
- Imagen renderizada: [`diagrams/subida-legacy-secuencia.png`](diagrams/subida-legacy-secuencia.png)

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

## 3. Diagrama de interacción — Subida de un documento al sistema Modernizado

Este escenario corresponde a la **Fase 2 de la arquitectura objetivo** (ver [`diagrams/phase-2.png`](diagrams/phase-2.png)): el usuario interactúa con la SPA conectada al **API Gateway**, y los microservicios de **OCR** y **Búsqueda** operan como ciudadanos de primera clase comunicándose por eventos en **RabbitMQ**, mientras la **ACL** mantiene sincronizado al subsistema **Legacy (Paperless-ngx)** de forma desacoplada.

### 3.1 Vista de componentes y canales con pasos numerados (estilo Saga)

![Subida de documento al sistema Modernizado — Vista estilo Saga](diagrams/subida-modern-saga.png)

- Fuente PlantUML: [`diagrams/subida-modern-saga.puml`](diagrams/subida-modern-saga.puml)
- Imagen renderizada: [`diagrams/subida-modern-saga.png`](diagrams/subida-modern-saga.png)

### 3.2 Diagrama de secuencia completo (Subida al Modern)

![Subida de documento al sistema Modernizado — Diagrama de secuencia](diagrams/subida-modern-secuencia.png)

- Fuente PlantUML: [`diagrams/subida-modern-secuencia.puml`](diagrams/subida-modern-secuencia.puml)
- Imagen renderizada: [`diagrams/subida-modern-secuencia.png`](diagrams/subida-modern-secuencia.png)

### 3.3 Explicación del flujo y de los actores involucrados

1. **Autenticación OIDC y entrada por el API Gateway (pasos 1 a 4 en vista Saga / sección 1 de secuencia):**
   - El **Usuario final** se autentica desde la **SPA (Fancy UI/UX)** ante el **Proveedor de Identidad (IAM / Keycloak)** mediante OIDC (Authorization Code + PKCE) y obtiene un JWT.
   - Al subir un documento, la SPA envía POST /v1/ocr/jobs al **API Gateway (Kong / NGINX)**. El gateway valida la firma y los claims del JWT contra el endpoint JWKS del IdP, inyecta el correlation_id y enruta la petición hacia el balanceador de la **API del Microservicio OCR**.
2. **Orquestación local de recepción y procesamiento en el Microservicio OCR (pasos 5 a 8 / secciones 2 y 3 de secuencia):**
   - La **API OCR** almacena el binario original en **Object Storage (MinIO / S3)** obteniendo artifact_ref, inserta de forma atómica el agregado OcrJob (estado QUEUED) y el registro en outbox_message dentro de **PostgreSQL OCR**, y responde inmediatamente 202 Accepted con el job_id sin hacer esperar al usuario.
   - El relay publica el comando JobQueued en la cola ocr.jobs.queue de **RabbitMQ**. Una réplica del **Pool de Workers OCR** lo consume con prefetch 1, valida idempotencia en processed_message, descarga el documento desde Object Storage, ejecuta **Scribe.js** y sube el PDF buscable (result_ref) de vuelta a Object Storage.
3. **Publicación del evento de dominio y transición a Coreografía (paso 9):**
   - En la misma transacción en que el Worker OCR marca el trabajo como SUCCEEDED en PostgreSQL OCR, registra en el outbox el evento de dominio **OcrCompleted** (que contiene job_id, external_reference, el texto extraído, metadatos y result_ref).
   - El relay publica el evento OcrCompleted en el **Canal de eventos de dominio (exchange Pub/Sub de RabbitMQ)** y el trabajo del servicio OCR termina ahí: el microservicio OCR no llama ni espera a ningún otro servicio.
4. **Coreografía: reacción paralela de Búsqueda y de la ACL hacia el Legacy (pasos 10a-11a y 10b-13b / sección 4 de secuencia):**
   - **Rama A — Indexación autónoma en el Microservicio de Búsqueda:** El **Search Service Pool** está suscrito al exchange mediante su cola search.indexing. Al recibir el evento OcrCompleted, verifica idempotencia, transforma el texto y los metadatos a su modelo SearchDocument y actualiza su propio **Almacén e Índice de Búsqueda (Search DB)**. Cuando el usuario realiza consultas desde la SPA (paso 5 de secuencia), el API Gateway enruta la búsqueda directamente al Search Service.
   - **Rama B — Sincronización hacia el Subsistema Legacy mediante la ACL:** En paralelo, la **Capa Anticorrupción (ACL)** consume una copia del mismo evento OcrCompleted desde su cola acl.legacy-sync. La ACL obtiene credenciales de servicio ante el **IAM / IdP**, recupera el PDF buscable desde Object Storage si es requerido, traduce el evento del modelo moderno al contrato documental de Paperless-ngx y sincroniza el registro con el **Monolito Paperless-ngx (Old Sub-system)** y su **Base de datos Legacy**, conservando así la compatibilidad con los permisos por objeto y workflows que aún residan en el legado.

---

## 4. Comparación entre ambos flujos (Subida al Legacy vs. Subida al Modern)

| Aspecto | Subida al sistema Legacy (Fase 1) | Subida al sistema Modernizado (Fase 2) |
| --- | --- | --- |
| **Punto de entrada del usuario** | API del monolito Paperless-ngx (PostDocumentView). | API Gateway moderno delante de los microservicios OCR y Search. |
| **Quién lleva la iniciativa del flujo** | El Worker Celery del monolito orquesta todo el pipeline e invoca síncronamente al plugin y a la ACL. | La API OCR recibe la carga y, al terminar el worker, el flujo continúa por coreografía de eventos en RabbitMQ. |
| **Papel de la Capa Anticorrupción (ACL)** | Fachada síncrona hacia el legado: recibe POST /acl/v1/parse, hace polling sobre la API OCR y devuelve el resultado bloqueando al plugin. | Consumidor asíncrono del evento OcrCompleted que traduce del modelo moderno hacia el monolito para mantenerlo sincronizado sin bloquear al OCR. |
| **Cómo se actualiza la Búsqueda** | Al final del pipeline de Celery, mediante un signal de Django (post_save) contra el índice local Tantivy (o publicando hacia Search al iniciar Fase 2). | Por coreografía pura: el Microservicio de Búsqueda se suscribe al evento OcrCompleted en RabbitMQ e indexa en su propia base en paralelo. |
| **Impacto si cae el monolito** | Toda la ingesta y el OCR se detienen porque el monolito es la puerta de entrada y el orquestador. | La subida, el OCR y la indexación en el Microservicio de Búsqueda siguen funcionando; los eventos hacia el legado esperan en la cola de la ACL hasta que el monolito vuelva. |

---

## 5. Reflexión personal

Al armar los dos flujos y compararlos uno al lado del otro me quedó mucho más clara la diferencia práctica entre orquestación y coreografía, porque antes los veía solo como definiciones teóricas de maneras de conectar servicios. En lo personal me llamó mucho la atención ver cómo cambia el papel de la ACL entre la Fase 1 y la Fase 2: cuando el documento entra por el sistema legacy, estamos obligados a orquestar desde Celery y hacer polling en la ACL porque el contrato ParserProtocol de Paperless-ngx espera que la función le devuelva el texto ahí mismo; en cambio, cuando la subida entra por el sistema modernizado, el servicio de OCR solo publica el evento de que terminó y tanto Búsqueda como la ACL reaccionan por su cuenta desde RabbitMQ sin que el OCR tenga que conocerlos. Confieso que al principio me costó decidir qué partes seguían siendo orquestación dentro del flujo moderno — sobre todo distinguir entre la cola de comandos interna del worker OCR y el canal de eventos hacia otros servicios — pero al dibujarlo estilo Saga con los canales separados se entiende mucho mejor por qué ambos patrones conviven en el mismo proyecto.
