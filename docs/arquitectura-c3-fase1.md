# Arquitectura de la Fase 1 (OCR): revisión C1/C2 por 12 Factor App y diagramas C3

Laboratorio E.4, Actividad 2 (tareas 1 y 2) — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-10-25 (actualizado 2026-10-27 con los diagramas entregados por el equipo)
- Diagramas en `diagrams/`
- Insumos: [`12fa-diagnostico-adopcion.md`](12fa-diagnostico-adopcion.md) (Actividad 1), [`poc-acl-registro-decisiones.md`](poc-acl-registro-decisiones.md), [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md) (secciones 4 y 5), [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md), [`orquestacion-coreografia-flujos.md`](orquestacion-coreografia-flujos.md) (Laboratorio E.5), [`decisions.md`](decisions.md) y ADR 0001, 0002, 0005 y 0006
- Código base de los C3: `../pocs/acl-poc/acl-service/src/` y `../pocs/acl-poc/paperless-plugin/`

Este documento registra la revisión C1/C2 y describe los diagramas C3/C4 entregados en el laboratorio: C3-1 (plugin parser + ACL), C3-2 (capas de la API OCR), C3-4 (dominio y clases) y db-schema (esquema PostgreSQL). La sección 6 recoge las brechas detectadas al contrastar los diagramas con los ADR y el contrato validado en la PoC, con propuesta de conciliación para cada una.

## 1. Revisión de C1 y C2 frente al análisis 12 Factor App

La revisión solo considera cambios motivados por el análisis 12FA. El C2 ya había sido actualizado en el Laboratorio E.3 con la ACL, el plugin parser delgado y los flujos validados en la PoC (ver sección 4 de [`poc-acl-registro-decisiones.md`](poc-acl-registro-decisiones.md)).

### 1.1 C1 (Contexto): sin cambios, decisión justificada

Diagrama: [`diagrams/historicos/c1-contexto.png`](diagrams/historicos/c1-contexto.png) (fuente [`diagrams/historicos/c1-contexto.puml`](diagrams/historicos/c1-contexto.puml)).

Decisión: el C1 no se modifica.

Justificación:

- Los factores de 12FA describen cómo se construyen, configuran, ejecutan y operan los procesos (configuración, procesos sin estado, port binding, concurrencia, logs, procesos administrativos). Todos esos aspectos viven dentro de la frontera del sistema, es decir, en el nivel de contenedores o inferior. El C1 solo muestra personas y sistemas, por lo que ninguno de esos factores cambia sus elementos ni sus relaciones.
- El factor IV (servicios de respaldo como recursos adjuntos) es el único que podría tener reflejo en el contexto, y el C1 ya modela como sistemas externos los recursos relevantes: almacenamiento de documentos, autenticación / IAM y correo. El análisis confirma esa representación en lugar de cambiarla.
- Los usuarios (usuario final y administrador) y los dos microservicios futuros (OCR y búsqueda) siguen siendo los mismos tras el análisis.

Cambio de forma, no de contenido: el C1 del Laboratorio E.1 solo existía como imagen dentro del PDF entregado. Se reconstruyó su fuente PlantUML con el mismo contenido y se versiona en el repositorio, en línea con el factor I (una sola base de código versionada, también para los artefactos de arquitectura).

Observación fuera del alcance 12FA: el C1 representa los microservicios OCR y búsqueda como sistemas externos, mientras que el C2 los ubica dentro de la frontera del sistema de gestión documental. Es una diferencia de nivel de abstracción heredada del E.1, no un hallazgo 12FA; se deja anotada para una revisión futura del C1.

### 1.2 C2 (Contenedores): cambios aplicados

Diagrama actualizado: [`diagrams/historicos/containers-diagram.png`](diagrams/historicos/containers-diagram.png) (fuente [`diagrams/historicos/plantuml_export.puml`](diagrams/historicos/plantuml_export.puml)).

Convención de resaltado en el diagrama:

- Borde morado grueso: contenedor existente cuya descripción o responsabilidad cambió por el análisis 12FA. Conserva su color de fondo original (verde validado en PoC, amarillo planeado, azul legado).
- Fondo morado: elemento nuevo derivado del análisis 12FA.
- Flecha morada discontinua: relación nueva derivada del análisis 12FA.
- Cada descripción modificada incluye la etiqueta [12FA ...] con los factores que la motivan.

| Elemento del C2 | Cambio | Factor 12FA | Justificación |
| --- | --- | --- | --- |
| Plataforma de logs y métricas del entorno | Nuevo sistema externo; ACL, API OCR y Worker OCR envían logs JSON con correlation id por stdout | XI Logs | Además de la consola, el legado escribe y rota sus propios archivos de log dentro del contenedor (paperless.log, mail.log, celery.log con ConcurrentRotatingFileHandler en src/paperless/settings/__init__.py); los servicios nuevos tratan los logs como flujos de eventos y es el entorno quien los enruta. La tecnología queda por definir. |
| Procesos administrativos OCR | Nuevo contenedor one-off con la misma imagen y configuración que la API y el Worker: migraciones, reproceso controlado de la DLQ y recuperación de jobs atascados | XII Procesos administrativos | En el legado los comandos manage.py se ejecutan dentro del contenedor de la aplicación en ejecución. El reproceso de la DLQ debe ser manual (evaluación, sección 4.2, punto 6) y las migraciones deben correr antes de desplegar, como procesos efímeros (factor V). |
| Worker OCR | Ahora se nombra con N réplicas; sin estado local, directorio temporal efímero por job, prefetch 1 y apagado ordenado | VI Procesos, VIII Concurrencia, IX Desechabilidad | El legado depende de directorios media y scratch con estado en disco y afinidad con el worker de Celery. El worker nuevo escala horizontalmente (ADR-0005 exige un trabajo a la vez por réplica) y puede morir en cualquier momento sin perder trabajo gracias a at-least-once + idempotencia. |
| API OCR | Proceso web propio en $PORT, separado de la ACL | VI, VII Port binding, VIII | En la PoC la ACL y la API OCR comparten proceso (app.module.ts). La Fase 1 los separa como tipos de proceso distintos que escalan de forma independiente. |
| Capa Anticorrupción (ACL) | Sin estado, configuración solo por entorno, HTTP propio en $PORT | III Configuración, VI, VII | La PoC ya cumple config.ts por variables de entorno y escucha en PORT; se declara como regla de diseño para la Fase 1. |
| Worker del legado + plugin | Configuración del plugin solo por variables PAPERLESS_ACL_* | III Configuración | El rollback del Strangler Fig depende de cambiar PAPERLESS_ACL_SCORE sin tocar código ni imagen. |
| Base de datos OCR, Cola OCR, Almacenamiento de artefactos | Marcados como recursos adjuntos por URL en variables de entorno | IV Servicios de respaldo | Intercambiar PostgreSQL, RabbitMQ u object storage local por uno gestionado no requiere cambios de código. La base de datos OCR suma la tabla de outbox. |
| Almacenamiento de artefactos OCR | MinIO en desarrollo, S3 en despliegue: misma API en todos los entornos | IV, VI, X Paridad dev/prod | Sustituye el disco local compartido del legado (media, scratch) y el base64 dentro del JSON de la PoC (riesgo R2). El proveedor concreto sigue pendiente en decisions.md. |
| Relaciones API OCR -> Base de datos y -> Cola | Ahora indican job + outbox en una transacción y publicación vía relay | IX Desechabilidad | Requisito del ADR-0006: publicar en RabbitMQ no es transaccional con PostgreSQL. Un proceso que muere entre guardar y publicar no pierde ni duplica el trabajo. |

Si el plan de adopción de la Actividad 1 cambia la prioridad o la fase de algún factor, este C2 debe revisarse en el mismo cambio.

## 2. Alcance de los diagramas C3

### Frontera de repositorios aceptada (2026-11-10)

[ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md) acepta la ACL como servicio NestJS en el repositorio independiente acl-service, no como subproyecto dentro de ocr-service. Los diagramas C4 describen contenedores y relaciones de ejecución; dibujar contenedores separados no decide por sí solo la organización del código.

| Repositorio | Alcance de producción |
| --- | --- |
| paperless-legacy | Paperless-ngx y plugin parser delgado Python. |
| acl-service | ACL NestJS, DTOs propios del contrato OCR v1, traductores, polling, adaptadores, imagen y pipeline propios. |
| ocr-service | API y Worker OCR, dominio y adaptadores del servicio OCR; documentación central y PoCs históricas. |

La issue #38 construye únicamente API y Worker OCR. La ACL se construye y prueba desde su propio checkout, sin importar código de ocr-service ni acceder a sus bases de datos. Las integraciones de seguridad, almacenamiento, resiliencia y E2E se coordinan entre repositorios.

Se incluyen los contenedores donde la Fase 1 tiene código propio o decisiones de esquema:

| Contenedor | ¿En C3? | Patrón o decisión que muestra |
| --- | --- | --- |
| Plugin parser + ACL | Sí — `diagrams/historicos/C3-1.png` | Capa anticorrupción: traduce entre el modelo del legado y el contrato del servicio, y convierte una llamada síncrona del legado en un trabajo asíncrono. |
| OCR API | Sí — `diagrams/historicos/C3-2.png` | Arquitectura limpia y claim check: el archivo va a almacenamiento de objetos y solo viaja una referencia. |
| OCR Worker | Parcial — dominio compartido en `diagrams/historicos/C3-4.png` | Consumidor idempotente con ack manual, reintentos, DLX y DLQ; motor intercambiable detrás de un puerto. Ver brecha B1 en la sección 6. |
| PostgreSQL OCR | Sí — `diagrams/historicos/db-schema.png` | Base propia del servicio, con la tabla que garantiza la idempotencia. |
| Frontend Angular | No | Es el del monolito y no cambia en la Fase 1. |
| RabbitMQ y S3/MinIO | No | Infraestructura sin código propio; ya figuran en el C2. |
| Search | No | Se extrae en la fase 2; en la Fase 1 sigue dentro del monolito. |

Nota sobre niveles: en el modelo C4 los diagramas de clases (C3-4) y el entidad-relación (db-schema) corresponden al Nivel 4 (código). Se incluyen en esta sección porque el enunciado de la tarea C3 admite explícitamente diagramas de clases para representar estructura y patrones.

Estructura de carpetas propuesta para el servicio:

```text
ocr-service/
  src/
    jobs/
      domain/
      application/
      infrastructure/
      presentation/
    worker/
    shared/
      config/
  migrations/
  docker-compose.yml
```

Las decisiones del worker (consumidor, prefetch, ack, reintentos, apagado ordenado) quedaron documentadas en texto en el entregable pero sin diagrama de contenedor propio; la numeración del entregable salta de C3-2 a C3-4. Ambos puntos se retoman en la sección 6.

## 3. C3-1 — Plugin parser y Capa Anticorrupción (ACL)

Diagrama: [`diagrams/historicos/C3-1.png`](diagrams/historicos/C3-1.png).

Componentes del flujo:

- consume_file (worker Celery) invoca al plugin, que implementa ParserProtocol: el monolito no se entera de que el OCR ahora es un servicio.
- El plugin hace una sola llamada HTTP a AclController (POST /acl/v1/parse) y espera la respuesta con texto y PDF con capa de texto.
- ScopeGuard exige tokens por alcance; RequestValidator rechaza archivos que superan OCR_MAX_FILE_BYTES antes de llegar al servicio.
- OptionsTranslator traduce el modelo del legado al contrato OCR; OcrApiClient llama a la API (OCR_API_URL): POST /v1/ocr/jobs para crear el trabajo y GET /v1/ocr/jobs/{id} para consultar el estado.
- ResultPoller encapsula el polling acotado (ACL_POLL_INTERVAL_MS, ACL_TIMEOUT_MS); ResultTranslator convierte el contrato OCR en la respuesta del plugin.
- HealthController expone liveness y readiness.

### 3.1 Patrones

| Patrón | Dónde se aplica | Por qué |
| --- | --- | --- |
| Anti-Corruption Layer (DDD) | Todo el contenedor | Ningún concepto del legado (ParserProtocol, settings de Django, ParseError) llega al servicio OCR, y ningún concepto del servicio (job, estado, artefacto) llega al plugin. |
| Fachada síncrona sobre proceso asíncrono | ResultPoller | ParserProtocol exige que parse() termine con el resultado. El polling acotado queda encapsulado en la ACL (decisión D5 de la PoC) y el legado no necesita conocer RabbitMQ. |
| Frontera de traducción explícita | OptionsTranslator y ResultTranslator | Las opciones de cada documento viajan dentro del request: la configuración no cruza la frontera, porque el servicio no puede leer la base del legado sin romper la frontera de datos. |
| Defensa en la entrada | ScopeGuard + RequestValidator | Autenticación por alcance antes de cualquier trabajo y rechazo temprano de archivos que exceden el límite, antes de gastar la llamada al servicio. |
| Proceso sin estado | Todo el contenedor | La ACL no tiene base de datos ni disco propio; escala por réplicas detrás de un balanceador (factores III, VI, VII). |
| Circuit breaker | Alrededor de OcrApiClient | ADR-0008 (propuesto): ante una API OCR caída, falla rápido con ENGINE_UNAVAILABLE en lugar de bloquear al worker de Celery durante el timeout. No aparece en C3-1; ver brecha B8 en la sección 6. |

### 3.2 Evolución desde la PoC

| PoC (`pocs/acl-poc/acl-service/src/`) | Fase 1 (según C3-1) | Cambio |
| --- | --- | --- |
| `acl/acl.controller.ts` | AclController | El mapeo de errores se separa hacia ResultTranslator. |
| `acl/acl.service.ts` | OptionsTranslator + ResultPoller + ResultTranslator | La orquestación se divide en traducción de entrada, espera acotada y traducción de salida, cada una aislada y comprobable. |
| `acl/ocr-client.ts` | OcrApiClient | Añade token client credentials y correlation id. |
| `auth/scope.guard.ts` | ScopeGuard | Bearer estático por alcance a validación JWT/JWKS (pendiente del IdP). |
| Validación en el store OCR (`ocr/ocr.store.ts`) | RequestValidator | La defensa de tamaño se adelanta a la entrada de la ACL. |
| No existe | HealthController | Liveness/readiness requeridos por el plan 12FA. |

Hallazgo de la revisión: en la PoC, `acl/acl.service.ts` importa JobStatus desde `ocr/ocr.types.ts`, es decir, la ACL depende de un tipo interno del servicio OCR porque ambos viven en el mismo proceso. En la Fase 1 la ACL mantiene su propia copia de los DTOs del contrato OCR v1 (lenguaje publicado) y nunca importa código del servicio OCR. Esto concreta la mitigación del riesgo R5 del registro de la PoC.

Esta frontera queda aceptada en ADR-0007: el código definitivo de la ACL pertenece al repositorio acl-service. Las rutas de la tabla anterior son referencias a la PoC, no una indicación de crear una carpeta de producción ACL dentro de ocr-service. La independencia se verifica con builds autocontenidos y pruebas del contrato HTTP.

## 4. C3-2 y C3-4 — Microservicio OCR (API y dominio)

Diagramas:

- Capas de la API OCR: [`diagrams/historicos/C3-2.png`](diagrams/historicos/C3-2.png).
- Dominio y dependencias entre clases (API + worker comparten el dominio): [`diagrams/historicos/C3-4.png`](diagrams/historicos/C3-4.png).
- Esquema de persistencia: [`diagrams/historicos/db-schema.png`](diagrams/historicos/db-schema.png).

### 4.1 C3-2: arquitectura limpia de la API

El diagrama ordena la API en cuatro capas con dependencias hacia adentro:

- Presentation: ScopeGuard (tokens por alcance), HealthController (liveness y readiness), JobsController (/v1/ocr/jobs) y los DTOs con validación.
- Application: CreateJobUseCase y GetJobStatusUseCase, cada caso de uso conoce solo los puertos que necesita.
- Domain: los puertos JobPublisher, ArtifactStorage y JobRepository, y la entidad OcrJob + JobStatus. No depende de nada externo.
- Infrastructure: RabbitJobPublisher, S3ArtifactStorage, PostgresJobRepository y ConfigModule (variables de entorno validadas al arrancar), que implementan los puertos y hablan con RabbitMQ, S3/MinIO y PostgreSQL.

### 4.2 C3-4: dominio y puertos

- OcrJob concentra el ciclo de vida del trabajo y sus transiciones (markProcessing, markCompleted(resultRef), markFailed(errorCode)): la regla vive en un solo lugar.
- Los casos de uso solo conocen los puertos que necesitan: CreateJobUseCase usa repositorio, publicador y almacenamiento; ProcessJobUseCase usa repositorio, motor y almacenamiento; GetJobStatusUseCase usa solo el repositorio.
- Las implementaciones son reemplazables: RabbitJobPublisher, S3ArtifactStorage, PostgresJobRepository y ScribeOcrEngine cumplen un puerto; cambiar de tecnología no toca el dominio.

### 4.3 db-schema: decisión de esquema

- ocr_job: id (uuid, PK), artifact_ref, result_ref, status, attempts, error_code, options (jsonb), created_at, updated_at. El servicio guarda referencias a object storage, nunca el contenido del documento.
- processed_message: message_id (PK), job_id (FK a ocr_job), processed_at. Es la tabla inbox del consumidor idempotente: insertar el mismo message_id dos veces falla, y el registro se hace en la misma transacción que el estado del trabajo.
- Migraciones como paso de release: se ejecutan en un job aparte, no al arrancar el servicio (factor V).

### 4.4 Patrones

| Patrón | Dónde se aplica | Por qué |
| --- | --- | --- |
| Arquitectura limpia / hexagonal | Las cuatro capas de C3-2 | El dominio no conoce RabbitMQ, S3 ni PostgreSQL; los detalles viven en infrastructure. |
| Puertos y adaptadores con inversión de dependencias hacia el motor | OcrEngine con ScribeOcrEngine | Mitigación acordada en ADR-0005: si el PO rechaza Scribe.js, se sustituye por el plan B (PaddleOCR en ONNX) cambiando solo el adaptador. |
| Repository | JobRepository con PostgresJobRepository | El ORM sigue pendiente de decisión; el dominio no depende de él. |
| Consumidor idempotente (at-least-once) | IdempotencyGuard + processed_message | RabbitMQ entrega al menos una vez; si el message_id ya existe, se confirma sin reprocesar. |
| Ack después de persistir | El worker confirma el mensaje solo cuando el resultado está en S3 y el estado en PostgreSQL | Si el worker cae a mitad del OCR, el mensaje vuelve a la cola. En el legado, Celery no usa acks_late y la tarea no se reencola sola. |
| Bulkhead y aislamiento del motor | prefetch 1 por réplica | La capacidad se escala agregando réplicas según el largo de la cola, sin escalar la API (ADR-0005: un trabajo a la vez por réplica). |
| Reintento con DLX y DLQ | RetryPolicy | Errores transitorios reintentan; permanentes o agotados van a la DLQ y el reencolado es una operación manual de administración (quorum queues + DLX, ADR-0006). |
| Claim check | artifact_ref y result_ref | Solo viajan referencias; el binario vive en object storage. |
| Apagado ordenado | GracefulShutdown con hooks de NestJS | Termina el trabajo en curso antes de detener el proceso (factor IX). |
| Health checks | HealthController (liveness y readiness) | Retirar del balanceador una réplica sin base de datos o broker. |

El circuit breaker no se ubica en el worker: su ruta es asíncrona y los reintentos con colas TTL, el nack/requeue, la DLQ y la sonda de readiness ya cubren la degradación de dependencias. El breaker protege la cadena síncrona plugin -> ACL -> API OCR y vive en los adaptadores de salida de la ACL (ADR-0008, propuesto).

## 5. Plugin Parser Delgado (lado legado)

En C3-1 el plugin aparece a nivel de contenedor (ParserProtocol -> HTTP -> AclController). Su estructura interna quedó descrita en el registro de la PoC y se resume aquí porque no hay diagrama de clases del plugin en el entregable:

| Patrón | Dónde se aplica | Por qué |
| --- | --- | --- |
| Adapter | AclOcrParser satisface estructuralmente ParserProtocol | Traduce la llamada síncrona del protocolo del legado a un único POST /acl/v1/parse. |
| Plugin delgado | AclOcrParser | No contiene polling, jobs ni mapeo de modelos; toda la traducción vive en la ACL (opción B, evaluación, sección 5.3). |
| Plugin por entry point | pyproject.toml registra acl_ocr en el grupo paperless_ngx.parsers | ParserRegistry.discover() lo carga sin modificar el código del monolito. |
| Feature flag / Strangler Fig | score() con AclConfig.from_env() | Devuelve 20 (gana a los parsers internos con 10) o None, y entonces el registro vuelve a Tesseract (decisión D7 de la PoC). Rollback por configuración. |
| Doble palanca de habilitación | uses_remote_service = True | El registro solo considera el plugin si PAPERLESS_REMOTE_OCR_MODE = always o un workflow REMOTE_OCR lo habilita (hallazgo 2.2 de la PoC). Permite rollout canario por tipo de documento. |
| Configuración por entorno | AclConfig (dataclass inmutable) | Factor III: URL, token, timeout y score solo por variables PAPERLESS_ACL_*. |

Costuras con el legado: el plugin solo depende de internals del monolito a través de costuras estrechas con imports perezosos y fallback local cuando corre fuera de Paperless (ParserProtocol/ParserContext/MetadataEntry, ParseError, make_thumbnail_from_pdf, utils de metadatos y conteo de páginas, y settings con SCRATCH_DIR, OCR_MODE y OCR_LANGUAGE). El detalle inicial está en el código de `../pocs/acl-poc/paperless-plugin/src/paperless_acl_parser/`. Para la implementación de la Fase 1 (actualización 2026-11-08), el paquete `paperless-plugin/` y el `Dockerfile` extendido de Paperless-ngx (`../pocs/acl-poc/docker/paperless.Dockerfile`) se extraen a un repositorio propio en GitLab, manteniendo `ocr-service/` como un repositorio 100 por ciento TypeScript/NestJS en cumplimiento del factor I de 12FA (Codebase) y de la restricción de no incluir Python en el microservicio OCR ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)).

## 6. Brechas detectadas y conciliación propuesta

Al contrastar los diagramas entregados con los ADR aceptados, el contrato validado en la PoC y los mecanismos recomendados en [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md) (sección 4.2) aparecen estas brechas. Ninguna invalida el diseño; todas deben resolverse antes de implementar para no convivir con dos modelos distintos de OcrJob.

| # | Brecha | Dónde se ve | Propuesta de conciliación |
| --- | --- | --- | --- |
| B1 | Falta el diagrama C3 del Worker como contenedor (la numeración salta de C3-2 a C3-4) | Entregable | Producir el diagrama del consumidor AMQP: AmqpConsumer, ProcessJobUseCase, IdempotencyGuard, RetryPolicy, OcrEngine/ScribeOcrEngine, prefetch 1, ack manual y GracefulShutdown. |
| B2 | Sin transactional outbox: RabbitJobPublisher publica directo desde CreateJobUseCase | C3-2, C3-4, db-schema | El compromiso del ADR-0006 lo exige: si el proceso cae entre el INSERT y el publish, el mensaje se pierde. Añadir tabla outbox_message escrita en la misma transacción del job, más un OutboxRelay que publica con publisher confirms. |
| B3 | El enum de estados diverge del contrato validado: PENDING, PROCESSING, COMPLETED, FAILED vs QUEUED, PROCESSING, SUCCEEDED, FAILED de la PoC | C3-4, db-schema | Alinear a SUCCEEDED (el wire contract del API mock ya lo usa) y evaluar añadir QUEUED y DEAD_LETTERED como estados internos del ciclo de mensajería; DEAD_LETTERED se expondría como FAILED + error_code hacia afuera. |
| B4 | Falta external_reference en el esquema, campo requerido por el enunciado | db-schema | Columna nullable para la trazabilidad del legado (requester/documento), según la tabla de traducción de la evaluación sección 5.1. Suma útil: client_id (sub del token) y correlation_id para la autorización por job y la observabilidad. |
| B5 | Idempotencia por tabla inbox (processed_message) en vez de transición condicional de estado | db-schema | Ambas son correctas para at-least-once. La inbox es más explícita y auditable; la transición condicional sobre status (evaluación, punto 1) no requiere tabla. Propuesta: conservar processed_message ya entregada como registro de deduplicación y usar la transición condicional para la máquina de estados; si el equipo prefiere solo una, priorizar la inbox por ser la implementación ya documentada. |
| B6 | El binario viaja en el POST a la API (la API lo sube a S3), no desde la ACL con referencia | C3-1, C3-2 | Dos opciones coherentes: (a) la ACL sube a S3 y envía artifact_ref, como planean los pasos siguientes del registro de la PoC, claim check extremo a extremo; (b) el diseño entregado, más simple para la ACL pero con el límite de tamaño en el request. Decidir y documentar; la opción (a) es la registrada como paso siguiente de la PoC. |
| B7 | No hay fuentes (.puml o equivalente) de C3-1, C3-2, C3-4 ni db-schema en el repositorio | `diagrams/` | Commitear las fuentes junto a las imágenes; es criterio de aceptación del laboratorio y facilita mantenerlos. |
| B8 | El circuit breaker no aparece en el diseño de la ACL | C3-1 | Queda propuesto en [ADR-0008](adr/0008-circuit-breaker-acl.md) alrededor de OcrApiClient (y del cliente de storage si la ACL sube archivos). Pendiente de revisión del equipo. |
| B9 | OcrJob no registra correlation_id ni heartbeat | db-schema | correlation_id soporta la observabilidad de la revisión C2 (logs JSON correlacionados); heartbeat permite detectar jobs atascados en PROCESSING (evaluación, punto 10). Columnas baratas de añadir ahora. |

## 7. Decisiones de esta actividad y temas pendientes

Decisiones registradas o propuestas por esta actividad (pendientes de revisión del equipo, salvo los ADR ya aceptados):

1. C1 sin cambios por 12FA; su fuente se versiona en el repositorio.
2. C2 incorpora la plataforma de logs del entorno (XI), los procesos administrativos one-off (XII) y declara los recursos adjuntos (IV) y la separación de procesos (VI, VII, VIII).
3. Arquitectura limpia de cuatro capas en la API OCR con puertos explícitos hacia motor, persistencia, mensajería y almacenamiento; la ACL queda como capa anticorrupción con traductores de entrada y salida.
4. La ACL no importa código del servicio OCR y mantiene DTOs propios del contrato v1. Su servicio, repositorio y entrega independientes están aceptados en [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md).
5. Circuit breaker alrededor de las llamadas remotas salientes de la ACL ([ADR-0008](adr/0008-circuit-breaker-acl.md), propuesto).
6. Conciliar las brechas B1-B9 antes de la implementación; en especial B2 (outbox, requerido por ADR-0006) y B3 (estados vs contrato de la PoC).

Siguen pendientes y condicionan los diagramas: ORM y migraciones, librería AMQP para NestJS y topología definitiva de colas, IdP, proveedor de object storage y la tecnología de la plataforma de logs.
