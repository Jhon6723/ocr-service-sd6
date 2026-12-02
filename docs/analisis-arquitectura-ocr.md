# Análisis de arquitectura para la extracción del servicio de OCR en Paperless-ngx

Documento de trabajo para la reunión de equipo — Proyecto Capstone, Desarrollo de Software 6.

Fecha del análisis del código: 2026-10-01.

Estado: hallazgos de la copia local analizada sobre el sistema actual + diseño propuesto. El equipo ya aceptó el stack Node.js + TypeScript + NestJS ([ADR-0001](adr/0001-nestjs-node-typescript.md)) y PostgreSQL ([ADR-0002](adr/0002-postgresql.md)) para el servicio nuevo, además de Scrumban y Git Flow registrados en el [registro de decisiones](decisions.md); el resto del diseño sigue siendo candidato. Ninguna decisión implica aprobación del PO.

## 1. Resumen ejecutivo

- Paperless-ngx es hoy un monolito Django que ejecuta el OCR localmente dentro de su propio pipeline de consumo, usando OCRmyPDF y Tesseract a través de tareas Celery. Los workers son procesos del mismo sistema, no microservicios autónomos.
- El capstone extrae el OCR en la fase 1 y la búsqueda en la fase 2. Este documento solo cubre la fase 1; la búsqueda permanece en el monolito por ahora.
- Se compararon tres stacks candidatos para el nuevo servicio de OCR: A) Python con FastAPI y Celery, B) .NET con ASP.NET Core y MassTransit, C) Node.js con NestJS y TypeScript. La comparación se conserva como insumo histórico de la decisión.
- La recomendación inicial de este análisis era la opción A por menor riesgo de portar el comportamiento actual; el equipo seleccionó la opción C, registrada el 2026-10-02 en [ADR-0001](adr/0001-nestjs-node-typescript.md), junto con PostgreSQL en [ADR-0002](adr/0002-postgresql.md).
- La arquitectura común y la preservación del comportamiento pesan más que el lenguaje. Salvo PostgreSQL, los demás componentes propuestos (broker, object storage, IdP, contratos) siguen siendo candidatos pendientes de validación.

## 2. Alcance y procedencia del análisis

- El análisis se realizó el 2026-10-01 sobre una copia local del repositorio que declara la versión 3.2.1 en su [`pyproject.toml`](../../../paperless-ngx/pyproject.toml), en el commit e86518542. El commit identifica la copia analizada; se recomienda acordar y fijar una versión o commit para el proyecto. La versión declarada en el paquete no es prueba de que corresponda a un tag liberado.
- El trabajo fue inspección estática de código y documentación. No se ejecutó la aplicación, no se hicieron pruebas de rendimiento y no hay prueba de compatibilidad operativa de lo propuesto.
- Según [`capstone.md`](./capstone.md), la fase 1 es la extracción del OCR y la fase 2 la extracción de la búsqueda con integración completa.
- Este documento resume lo observado (arquitectura actual) frente a lo propuesto (servicio externo de OCR).
- Actualización 2026-10-02: se incorporaron las decisiones aceptadas del equipo, enlazadas en la sección de decisiones y en el [registro](decisions.md).
- Actualización 2026-10-13: el PO restringió el uso de OCR nativo en Python. Las menciones a OCRmyPDF como motor del servicio nuevo en las secciones 6, 7, 8, 9 y 10 quedan como insumo histórico y no como propuesta vigente. La evaluación actualizada está en [`evaluacion-tecnologias-pendientes.md`](./evaluacion-tecnologias-pendientes.md).

## 3. Arquitectura actual observada

| Capa | Tecnología observada |
| --- | --- |
| Frontend | SPA en Angular / TypeScript, en [`src-ui`](../../../paperless-ngx/src-ui/package.json) |
| API | Python, Django + Django REST Framework |
| Procesamiento en segundo plano | Workers Celery y programación con Celery beat |
| Broker de tareas | Redis, o Valkey compatible (Valkey en el ejemplo de Compose) |
| Base de datos | SQLite, PostgreSQL o MariaDB según configuración |
| Autenticación y permisos | Django auth + django-allauth; permisos por objeto con django-guardian |
| Progreso en vivo | Django Channels |
| OCR local | OCRmyPDF + Tesseract para PDF e imágenes |
| Búsqueda | Tantivy en esta copia (versiones antiguas usaban Whoosh) |
| Documentos Office | Apache Tika + Gotenberg opcionales: parseo/conversión, no lo mismo que OCR de imágenes |

Puntos clave:

- Existe un único código, modelo y base de datos de negocio. Aunque API, workers y scheduler son procesos separados, no son microservicios autónomos.
- El almacenamiento está separado por naturaleza: metadatos y texto en la base relacional, originales/archivo/miniaturas en el filesystem, e índice de búsqueda aparte.
- El archivo [`docker-compose.postgres-tika.yml`](../../../paperless-ngx/docker/compose/docker-compose.postgres-tika.yml) es un ejemplo de despliegue (con Valkey como broker), no una prueba de la configuración real desplegada.

## 4. Trazabilidad de la ingesta y el OCR actual

1. Entrada por API: la vista PostDocumentView en [`src/documents/views.py`](../../../paperless-ngx/src/documents/views.py) autentica, verifica el permiso add_document, escribe el archivo temporal, encola la tarea consume_file y responde con el id de tarea sin esperar el OCR. Otras entradas equivalentes son la carpeta de consumo y el correo electrónico.
2. La tarea consume_file en [`src/documents/tasks.py`](../../../paperless-ngx/src/documents/tasks.py) ejecuta el pipeline: preflight y detección de duplicados, verificación de ASN, collate, códigos de barras, workflows y, finalmente, el ConsumerPlugin. La carga por versión usa un subconjunto distinto de etapas; no se detalla aquí.
3. El ConsumerPlugin en [`src/documents/consumer.py`](../../../paperless-ngx/src/documents/consumer.py) detecta el MIME con magic, el registro en [`src/paperless/parsers/registry.py`](../../../paperless-ngx/src/paperless/parsers/registry.py) elige el parser elegible de mayor prioridad, se instancia un ParserContext con el mailrule_id, se consulta should_produce_archive y se llama a parser.parse, que no devuelve valores sino que puebla el estado interno del parser; a continuación, el consumidor obtiene los resultados mediante llamadas independientes a get_thumbnail, get_text, get_date, get_archive_path y get_page_count.
4. El parser local RasterisedDocumentParser en [`src/paperless/parsers/tesseract.py`](../../../paperless-ngx/src/paperless/parsers/tesseract.py) soporta PDF, JPEG, PNG, TIFF, GIF, BMP, WebP y HEIC:
   - Usa pdftotext para evaluar si el PDF ya trae texto embebido útil.
   - Modos de OCR: auto, redo, force y off. En auto se puede omitir el OCR y/o la generación de archivo para PDF born-digital.
   - La política de archivo (auto, always, never) es independiente del modo de OCR.
   - Incluso con el modo off puede producirse un PDF/A: Ghostscript para PDF, img2pdf + pikepdf para imágenes.
   - Opciones relevantes: idioma, rotación, deskew, limpieza, DPI y límites de páginas, píxeles y workers.
   - OCRmyPDF orquesta a Tesseract. Existe manejo de documentos firmados o cifrados y rutas de fallback, pero no se garantiza que todo PDF cifrado funcione.
   - El sidecar puede contener solo el texto de las páginas donde se ejecutó OCR; en modo redo no se utiliza, y cuando está incompleto se recupera el texto completo del PDF. Un contenido vacío puede ser un resultado válido.
5. Después del parseo, el monolito deriva metadatos de negocio y la fecha, crea el Document con el texto como content, aplica permisos, clasificación y workflows, copia original/archivo/miniatura e indexa mediante signal handlers registrados en [`src/documents/apps.py`](../../../paperless-ngx/src/documents/apps.py).
6. El reproceso por update_document_content_maybe_archive_file, también en [`src/documents/tasks.py`](../../../paperless-ngx/src/documents/tasks.py), pasa igualmente por el registro de parsers. Por tanto, cualquier adaptador externo debe cubrir tanto la ingesta inicial como el reproceso.
7. La indexación y búsqueda quedan en el monolito durante la fase 1.

```text
Entrada API (PostDocumentView)                Carpeta de consumo / correo
  auth + permiso add_document                        |
  escritura de archivo temporal                      |
        |                                            |
        v                                            v
  consume_file.apply_async  <------------------------+
        |
        +--> solo la API responde task id, sin esperar OCR
        v
Pipeline: preflight/duplicados -> ASN -> collate -> barcode -> workflows
        |
        v
ConsumerPlugin: MIME (magic) -> registry elige parser -> ParserContext
        |
        v
RasterisedDocumentParser -> OCRmyPDF -> Tesseract
        |  (modos auto/redo/force/off, política de archivo independiente)
        v
Document en el monolito: content, permisos, workflows, archivos, indexación
```

## 5. Interpretación de los diagramas del PO

![Diagrama de la fase 1 entregado por el PO](diagrams/historicos/phase-1.png)

- La fase 1 muestra una SPA moderna que envía solicitudes a un balanceador situado frente a un pool de OCR con su propia base de datos, un IAM/IdP central y una capa anticorrupción bidireccional hacia el subsistema legado y su base de datos.
- Son requisitos conceptuales de integración, no un stack prescrito ni una secuencia completamente definida. El pool significa réplicas de la misma capacidad, no servicios distintos.
- La fuente no especifica tecnologías concretas.

![Diagrama de la fase 2 entregado por el PO](diagrams/historicos/phase-2.png)

- La fase 2 añade un gateway, un pool de búsqueda con su propia base de datos y una cola de mensajería entre componentes.

![Organización del equipo propuesta](diagrams/historicos/team-organization.png)

- El diagrama distingue a los desarrolladores del rol de SM/tech lead, al Practitioner como PO/asesor/referencia y al profesor como stakeholder. La rotación de roles no aparece en el diagrama; el capstone la valora por separado si el equipo decide adoptarla.

Nota: proponer una cola interna dentro del servicio de OCR, aunque no aparezca dibujada en la fase 1, no contradice el diagrama; es una decisión de diseño interna del nuevo servicio.

## 6. Arquitectura objetivo común (propuesta parcialmente decidida)

Estado de esta sección: PostgreSQL es decisión aceptada ([ADR-0002](adr/0002-postgresql.md)); el modelo OcrJob, el broker de mensajería, el almacenamiento de archivos, el IdP y los contratos de API siguen siendo propuestas candidatas.

Frontera del servicio:

- El servicio de OCR posee el agregado OcrJob: estado, opciones, intento, error y referencias a artefactos de resultado.
- El servicio NO posee el ORM Document de Paperless ni tags, correspondents, workflows, los permisos documentales del legado ni la búsqueda. Eso permanece en el monolito.
- Metadatos mínimos del job: id, requester_subject, external_reference, checksum, options, status, attempt, timestamps, error_code y referencia al resultado.

Persistencia y artefactos:

- PostgreSQL con base y usuarios propios (decisión aceptada, [ADR-0002](adr/0002-postgresql.md)). En desarrollo local puede compartirse el servidor físico, pero nunca tablas ni SQL directo contra el legado.
- La base guarda el job, el texto o referencias. Los PDF e imágenes van a object storage S3-compatible. Un volumen local solo sirve para desarrollo en un solo host; con varias instancias se requiere almacenamiento durable compartido.
- RabbitMQ transporta ids de job y referencias a artefactos, nunca el PDF completo como payload.

Contrato de API candidato (sin filtrar esquemas del framework elegido):

- POST /v1/ocr/jobs devuelve 202 con el id del job.
- GET /v1/ocr/jobs/{id} devuelve el estado.
- GET /v1/ocr/jobs/{id}/result devuelve texto, artefactos y advertencias.

Semántica de procesamiento:

- Procesamiento encolado con entrega at-least-once e idempotencia: la clave del requester más una idempotency key ligada al checksum del archivo Y a las opciones; la reutilización con opciones distintas se rechaza; no hay deduplicación global por hash entre usuarios.
- Reintentos acotados, DLQ o rechazo no reintentable, estados durables con recuperación de publicación (outbox) y ack manual solo después de persistir el resultado.
- Límites de CPU, memoria, duración, tamaño de archivo, páginas, píxeles y concurrencia; ejecución como usuario no root; directorios temporales aislados; ningún texto ni token en logs; política de retención y borrado de artefactos; no se aceptan URLs arbitrarias del usuario; validación de MIME y opciones.
- Métricas básicas: duración de jobs, fallos y longitud de cola.

Identidad:

- Keycloak es el IdP candidato. La SPA usaría OIDC con code + PKCE; la API valida issuer, audience, expiración y scopes del access token; los servicios del monolito usarían client credentials; el acceso a resultados se autoriza por job. Compartir un IdP no resuelve por sí solo la correspondencia de usuarios y permisos del legado.

```text
SPA/Cliente                Monolito Paperless (legado)
    |                              |
    |  OIDC (Keycloak)             |  client credentials
    v                              v
        API del servicio OCR <----+
              |        \
              |         \__ PostgreSQL propio (OcrJob, resultados)
              v
          RabbitMQ  (ids de job + refs, no el PDF)
              |
              v
      Worker OCR x N réplicas
              |        \
              |         \__ Object storage S3 (PDFs, imágenes, artefactos)
              v
      OCRmyPDF + Tesseract (proceso hijo aislado)
```

## 7. Opción A — Python: FastAPI + Celery (alternativa no seleccionada)

- API con FastAPI + Pydantic; arquitectura hexagonal ligera: la aplicación no depende de HTTP, del broker ni del adaptador de OCR.
- Worker Celery desplegado por separado de la API, con un broker RabbitMQ nuevo.
- OCRmyPDF + Tesseract se invocan como proceso aislado donde corresponda; la propia documentación de OCRmyPDF recomienda aislamiento por proceso hijo para uso tipo servicio (ver fuentes).
- PostgreSQL con SQLAlchemy + Alembic; storage S3-compatible; Docker Compose + Nginx para desarrollo.
- Ventaja: es el stack más cercano al comportamiento actual, con el menor riesgo de portar la lógica del wrapper.
- Precaución: más cercano no significa copia automática. Hay que extraer configuración, protocolos y errores sin arrastrar clases con imports de Django.
- FastAPI y SQLAlchemy/Alembic se proponen para el servicio nuevo; Celery ya se utiliza en el monolito, pero los workers y contratos del servicio nuevo serían independientes. El Redis del monolito queda intacto.

## 8. Opción B — .NET: ASP.NET Core + Worker Service + MassTransit (alternativa no seleccionada)

- API con ASP.NET Core Web API y Clean Architecture ligera.
- Worker con .NET Worker Service, desplegado separado de la API; mensajería RabbitMQ vía MassTransit.
- Persistencia con EF Core + Npgsql sobre PostgreSQL.
- El worker invoca la CLI de OCRmyPDF como subproceso con Tesseract dentro del contenedor: el runtime de .NET convive con Python y dependencias nativas.
- No se afirma que C# mejore la precisión ni la velocidad del OCR: el motor es el mismo.
- Riesgo principal: hay que portar las heurísticas del wrapper actual, los modos, los fallbacks y el manejo de stdout, códigos de salida y errores del proceso.

## 9. Opción C — Node.js: NestJS + TypeScript (stack seleccionado: lenguaje, runtime y framework)

Esta opción fue seleccionada por el equipo mediante [ADR-0001](adr/0001-nestjs-node-typescript.md). La decisión cubre solo el lenguaje, el runtime y el framework; RabbitMQ/BullMQ, el ORM (TypeORM, Prisma u otro), el object storage S3 y los demás componentes mencionados abajo siguen siendo propuestas no adoptadas.

- Node.js en versión LTS soportada, TypeScript y NestJS con arquitectura hexagonal/modular: controlador HTTP, casos de uso de jobs y adaptadores de broker, storage y OCR.
- Worker NestJS desplegado por separado; es el mismo bounded context, no un servicio de negocio adicional.
- RabbitMQ mediante el transporter RMQ de @nestjs/microservices (amqplib / amqp-connection-manager), con cola durable, mensajes persistentes, noAck en falso (ack manual), prefetch limitado y reintentos acotados (ver fuentes).
- PostgreSQL con TypeORM (migraciones) + driver pg; mismo storage S3, Compose y Nginx.
- El worker invoca OCRmyPDF de forma asíncrona con spawn o execFile de node:child_process, con array de argumentos y sin shell, consumiendo stdout/stderr, con timeout y limpieza del árbol de procesos. Así el trabajo de CPU queda fuera del proceso Node.
- El proceso hijo usa OCRmyPDF en Python y Tesseract nativo: la solución no es 100% JavaScript, y no necesita serlo.
- El event loop de Node sirve bien para orquestación; la afirmación "Node no puede hacer OCR porque es single threaded" es falsa porque el OCR ocurre fuera del proceso. Evitar spawnSync/execSync en handlers; una API asíncrona no acelera el OCR en sí.
- Que el frontend actual use TypeScript en Angular no prueba dominio de NestJS: el beneficio es condicional a la experiencia real del equipo en backend.
- La ruta por CLI debe preservar los modos actuales, la configuración de archivo, los fallbacks y el texto completo incluidos los PDF mixtos, no solo el sidecar. Riesgo de portado moderado.
- tesseract.js no es un reemplazo directo del pipeline completo PDF/PDF-A; cambiar de motor en la línea base de extracción exigiría una prueba justificada aparte.
- Alternativa opcional: NestJS + BullMQ + Redis en lugar de RabbitMQ. Es una alternativa, no un default simultáneo: BullMQ persiste jobs en Redis, no en RabbitMQ (ver fuentes, referencia no probada en integración).
- Compartir Redis con Celery no hace los formatos compatibles, y compartir RabbitMQ no hace interoperables automáticamente los payloads de Celery, MassTransit o Nest. Se necesitan contratos JSON versionados y adaptadores para la fase 2; las tareas internas quedan locales.

## 10. Tabla comparativa

| Criterio | A: Python | B: .NET | C: Node.js |
| --- | --- | --- | --- |
| Lenguaje | Python | C# | TypeScript sobre Node.js LTS |
| Framework de API | FastAPI + Pydantic | ASP.NET Core Web API | NestJS |
| Worker | Celery, proceso separado | .NET Worker Service | Worker NestJS separado |
| Base de datos | PostgreSQL (SQLAlchemy + Alembic) | PostgreSQL (EF Core + Npgsql) | PostgreSQL (TypeORM + pg) |
| Mensajería | RabbitMQ nuevo | RabbitMQ + MassTransit | RabbitMQ vía @nestjs/microservices (o BullMQ + Redis como alternativa) |
| Motores de OCR | OCRmyPDF + Tesseract, proceso aislado | OCRmyPDF CLI + Tesseract en contenedor del worker | OCRmyPDF + Tesseract vía child_process asíncrono |
| Encaje con el legado | Mayor reutilización directa de lógica Python, tras desacoplar Django | Integración por adaptador Python; adaptación de reglas a la CLI | Integración por adaptador Python; adaptación de reglas a la CLI |
| Riesgos principales | Extraer sin arrastrar dependencias Django | Portado de modos/fallbacks y manejo de procesos | Gestión de subprocesos; experiencia real del equipo en Nest |
| Cuándo preferirla | Si se prioriza reutilización directa de lógica Python (alternativa no elegida) | Si la mayor fortaleza del equipo es C# (alternativa no elegida) | Opción elegida por el equipo; requiere gestionar subprocesos y experiencia backend en TypeScript |

Notas de evaluación:

- No hay benchmarks propios ni puntuaciones numéricas: las afirmaciones de rendimiento quedan fuera hasta tener mediciones.
- PostgreSQL se repite en las tres opciones a propósito; no hay razón para MongoDB solo porque el dominio trate "documentos".
- Se recomienda separar dominio, aplicación e infraestructura, pero evitar CQRS elaborado, sagas, Kubernetes o muchos servicios para un capstone pequeño.

## 11. Decisiones aceptadas: stack y base de datos

El equipo confirmó las siguientes decisiones, registradas el 2026-10-02:

- Stack del servicio de OCR: Node.js + TypeScript + NestJS — [ADR-0001](adr/0001-nestjs-node-typescript.md).
- Base de datos del servicio: PostgreSQL — [ADR-0002](adr/0002-postgresql.md).
- Metodología de trabajo: Scrumban — [ADR-0003](adr/0003-scrumban.md).
- Estrategia de ramas: Git Flow — [ADR-0004](adr/0004-git-flow.md).

Esta confirmación reemplaza la recomendación inicial del análisis (opción A, Python) por la opción C: es una decisión del equipo basada en sus preferencias y criterio, no en un benchmark que demuestre superioridad técnica. La comparación de la sección 10 se conserva como insumo histórico; las alternativas A y B siguen siendo técnicamente válidas pero no elegidas.

## 12. Estrategia de integración con el monolito (Strangler + capa anticorrupción)

- El monolito ya ofrece el punto de extensión paperless_ngx.parsers y el contrato ParserProtocol descrito en [`src/paperless/parsers/__init__.py`](../../../paperless-ngx/src/paperless/parsers/__init__.py) y en la documentación de plugins en [`docs/development.md`](../../../paperless-ngx/docs/development.md).
- Propuesta: un adaptador Python que traduzca los resultados del API de jobs al contrato parse/get_text/get_archive_path/get_thumbnail/get_page_count, descargando los artefactos dentro del tiempo de vida temporal del parser. La lógica de negocio sigue en el monolito.
- Mantener miniaturas y metadatos locales al inicio es una propuesta de alcance pendiente de confirmación, no una decisión aceptada por los ADRs actuales.
- El score del parser controla el rollout; uses_remote_service=True respeta el flag allow_remote, así que los workflows y la política deben configurarse intencionadamente. El motor remoto built-in actual solo soporta azureai, no un endpoint arbitrario para un servicio propio (ver [`src/paperless/parsers/remote.py`](../../../paperless-ngx/src/paperless/parsers/remote.py)).
- El parse existente exige un resultado completo: crear el job y hacer polling acotado ocupa un worker de Celery. Es una transición no completamente no bloqueante; una continuación asíncrona real requeriría etapas de pipeline posteriores.
- Un flujo SPA-first necesitaría correlación y reutilización de resultados precomputados: es una extensión a construir, no una promesa existente. Evitar doble OCR y nunca escribir la base de datos legada directamente.
- Mantener un rollback configurable al parser anterior, sin contar silenciosamente como migrados los jobs procesados localmente.
- Mirando a la fase 2: completar el OCR no equivale a un documento guardado y autorizado listo para indexar. El responsable del evento de dominio / index-ready debe definirse; no se implementa la fase 2 ahora.

## 13. Decisiones aceptadas, candidatas y preguntas abiertas

Decisiones registradas (el detalle completo está en el [registro de decisiones](decisions.md)):

| Tema | Opción | Estado |
| --- | --- | --- |
| Stack del servicio OCR | Node.js + TypeScript + NestJS — [ADR-0001](adr/0001-nestjs-node-typescript.md) | Aceptado |
| Base de datos del servicio | PostgreSQL — [ADR-0002](adr/0002-postgresql.md) | Aceptado |
| Metodología de trabajo | Scrumban — [ADR-0003](adr/0003-scrumban.md) | Aceptado |
| Estrategia de ramas | Git Flow — [ADR-0004](adr/0004-git-flow.md) | Aceptado |
| Frontera | OcrJob + artefactos propios; negocio en el monolito | Candidato |
| Mensajería interna | RabbitMQ con ids y refs, at-least-once + idempotencia | Candidato |
| Almacenamiento de archivos | Object storage S3-compatible para binarios y artefactos | Candidato |
| Identidad | Keycloak como IdP | Candidato |
| Integración | Adaptador parser paperless_ngx.parsers con polling acotado | Candidato |

Preguntas pendientes para el PO:

- ¿SPA mínima de demostración o UI completa?
- ¿Quién es el dueño canónico del documento durante la transición?
- Timing y secuencia de importación de documentos existentes.
- Política de archivado del original.
- Mapeo de identidades y permisos entre el IdP candidato (Keycloak) y el legado.
- Formatos, modos y límites de OCR que deben soportarse.
- ¿La capa anticorrupción se despliega como adaptador dentro del monolito o como servicio separado obligatorio?

## 14. Plan de prueba de concepto y caracterización (aún no ejecutado)

Matriz de casos propuesta para caracterizar el comportamiento actual antes y después de la extracción:

- Cargar PDF escaneado, JPEG y PNG; también PDF born-digital y mixto.
- OCR en idioma español; alternar modos auto, redo, force y off, junto con las políticas de archivo.
- Casos de texto vacío como resultado válido.
- Documentos firmados, cifrados y corruptos.
- Ingesta inicial y reproceso por la misma ruta de registro.
- Fallos transitorios, timeouts, reintentos y entregas duplicadas.
- Recuperación de resultados desde distintas réplicas de la API y procesamiento con dos workers sin duplicar efectos.
- Aislamiento de jobs entre usuarios y autenticación.
- Demostrar que solo los workers nuevos procesan OCR y que el flujo de documentos y la búsqueda existentes siguen funcionando.

Notas:

- Se pueden reutilizar fixtures y pruebas existentes, por ejemplo [`src/paperless/tests/parsers/test_parse_modes.py`](../../../paperless-ngx/src/paperless/tests/parsers/test_parse_modes.py), con cuidado de licencia: Paperless-ngx es GPLv3, y debe revisarse la licencia al portar código.

## 15. Fuentes

Documentación del capstone:

- [`capstone.md`](./capstone.md) — fases del proyecto (fase 1 en líneas 57-60, fase 2 en líneas 66-69).
- [`decisions.md`](./decisions.md) — registro de decisiones; ADRs: [`adr/0001-nestjs-node-typescript.md`](adr/0001-nestjs-node-typescript.md), [`adr/0002-postgresql.md`](adr/0002-postgresql.md), [`adr/0003-scrumban.md`](adr/0003-scrumban.md), [`adr/0004-git-flow.md`](adr/0004-git-flow.md).
- Diagramas del PO: [`phase-1.png`](diagrams/historicos/phase-1.png), [`phase-2.png`](diagrams/historicos/phase-2.png), [`team-organization.png`](diagrams/historicos/team-organization.png).

Copia local de Paperless-ngx (raíz del clon en ../../../paperless-ngx/):

- Dependencias y configuración: [`pyproject.toml`](../../../paperless-ngx/pyproject.toml), [`src-ui/package.json`](../../../paperless-ngx/src-ui/package.json), [`Dockerfile`](../../../paperless-ngx/Dockerfile), [`docker/compose/docker-compose.postgres-tika.yml`](../../../paperless-ngx/docker/compose/docker-compose.postgres-tika.yml).
- Documentación del proyecto: [`docs/development.md`](../../../paperless-ngx/docs/development.md) (plugins, líneas 378-404), [`docs/configuration.md`](../../../paperless-ngx/docs/configuration.md) (opciones OCR, líneas 864-974), [`docs/api.md`](../../../paperless-ngx/docs/api.md).
- Settings y base de datos: [`src/paperless/settings/__init__.py`](../../../paperless-ngx/src/paperless/settings/__init__.py) (paths líneas 69-87, auth desde línea 168), [`src/paperless/settings/custom.py`](../../../paperless-ngx/src/paperless/settings/custom.py) (BD líneas 222-239).
- Pipeline de ingesta: [`src/documents/views.py`](../../../paperless-ngx/src/documents/views.py) (PostDocumentView líneas 3464-3532), [`src/documents/tasks.py`](../../../paperless-ngx/src/documents/tasks.py) (consume_file líneas 181-243, reproceso líneas 344-390), [`src/documents/consumer.py`](../../../paperless-ngx/src/documents/consumer.py) (parser líneas 524-563, almacenamiento líneas 885-898), [`src/documents/apps.py`](../../../paperless-ngx/src/documents/apps.py) (signals).
- Parsers: [`src/paperless/parsers/__init__.py`](../../../paperless-ngx/src/paperless/parsers/__init__.py) (ParserProtocol), [`src/paperless/parsers/registry.py`](../../../paperless-ngx/src/paperless/parsers/registry.py), [`src/paperless/parsers/tesseract.py`](../../../paperless-ngx/src/paperless/parsers/tesseract.py) (parse desde línea 497, sidecar líneas 235-263), [`src/paperless/parsers/utils.py`](../../../paperless-ngx/src/paperless/parsers/utils.py), [`src/paperless/parsers/remote.py`](../../../paperless-ngx/src/paperless/parsers/remote.py) (motor azureai líneas 78-95), [`src/paperless/parsers/tika.py`](../../../paperless-ngx/src/paperless/parsers/tika.py).
- Búsqueda y pruebas: [`src/documents/search/_backend.py`](../../../paperless-ngx/src/documents/search/_backend.py) (import de Tantivy), [`src/paperless/tests/parsers/test_parse_modes.py`](../../../paperless-ngx/src/paperless/tests/parsers/test_parse_modes.py).

Referencias externas:

- [OCRmyPDF — uso como API y aislamiento por proceso](https://ocrmypdf.readthedocs.io/en/latest/api.html): recomienda ejecutar OCRmyPDF en un proceso hijo para uso tipo servicio y lista sus dependencias externas.
- [Node.js — documentación de child_process](https://nodejs.org/api/child_process.html): spawn/execFile asíncronos no bloquean el event loop; las variantes Sync sí lo bloquean; se recomienda array de argumentos sin shell.
- [NestJS — transporter RabbitMQ (fuente del contenido de la documentación)](https://github.com/nestjs/docs.nestjs.com/blob/ba85c6a2/content/microservices/rabbitmq.md): confirma el transporter RMQ, amqplib / amqp-connection-manager, noAck en falso, prefetch y mensajes persistentes en colas durables. La página principal [docs.nestjs.com/microservices/rabbitmq](https://docs.nestjs.com/microservices/rabbitmq) queda como referencia.
- [NestJS — documentación de queues](https://docs.nestjs.com/application/queues): confirma que BullMQ usa Redis como backend. Referencia solamente; integración no probada.
