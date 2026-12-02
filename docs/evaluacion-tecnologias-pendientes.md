# Evaluación de tecnologías pendientes del servicio de OCR

Documento de trabajo para la reunión de equipo — Proyecto Capstone, Desarrollo de Software 6.

- Fecha: 2026-10-13
- Estado: evaluación con decisiones parciales. El equipo aceptó Scribe.js como motor de OCR ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) y RabbitMQ como broker de mensajería ([ADR-0006](adr/0006-rabbitmq.md)) el 2026-10-13. La ACL como servicio en repositorio independiente con plugin delgado queda aceptada el 2026-11-10 en [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md). Las recomendaciones restantes sobre mitigación de errores siguen sujetas a sus ADR específicos. Ninguna decisión ni recomendación implica aprobación del PO.
- Actualización 2026-11-30: la decisión sobre el motor de OCR quedó implementada y verificada en producción. Scribe.js (paquete scribe.js-ocr 0.16.1, versión fijada en package.json) corre en el worker del servicio detrás del puerto OcrEngine, seleccionado por la variable OCR_ENGINE=scribe en desarrollo y en el compose de producción de la VM de Azure, y ejecutado en un proceso hijo aislado (runner ESM en [`src/jobs/infrastructure/ocr/scribe-runner.mjs`](../src/jobs/infrastructure/ocr/scribe-runner.mjs)) fuera del event loop principal. Procesa documentos reales de punta a punta: la métrica ocr_scribe_recognition_duration_seconds registra duraciones reales por job en Prometheus y las transiciones ocr_job_transitions_total llegan a succeeded. La imagen del worker se verificó sin Python ni herramientas del pipeline del legado (sin OCRmyPDF, Tesseract CLI, Ghostscript, poppler ni qpdf); el único elemento compartido con el legado es el núcleo de reconocimiento Tesseract compilado a WebAssembly, tal como el ADR-0005 documenta en su zona gris pendiente de confirmación del PO.
- Insumos: [análisis de arquitectura](analisis-arquitectura-ocr.md), [ADR-0001](adr/0001-nestjs-node-typescript.md), [ADR-0002](adr/0002-postgresql.md), diagramas del PO [`diagrams/historicos/phase-1.png`](diagrams/historicos/phase-1.png) y [`diagrams/historicos/phase-2.png`](diagrams/historicos/phase-2.png), y la copia local de Paperless-ngx.
- Método: revisión de documentación oficial de cada tecnología (consultada el 2026-10-13) e inspección estática del código del legado. No se ejecutaron pruebas ni benchmarks; toda afirmación de rendimiento o precisión queda pendiente de los spikes de la sección 7.

## 1. Temas evaluados y restricciones de entrada

Temas:

1. Motor de OCR.
2. Cola de mensajes.
3. Estrategia de mitigación de errores.
4. Capa anticorrupción (ACL) que aparece en los diagramas del PO entre el lado moderno y el legado.

Restricciones que condicionan la evaluación:

| Restricción | Origen | Efecto |
| --- | --- | --- |
| El OCR no puede ser el OCR nativo en Python | PO | Interpretación acordada por el equipo: se excluye cualquier motor o envoltorio de OCR que se ejecute en Python (OCRmyPDF, PaddleOCR en Python, EasyOCR, docTR, Kraken). Interpretación pendiente de confirmar con el PO. |
| No se pueden usar las mismas tecnologías que el legado | PO, reunión del 2026-10-13 | La extracción busca mejorar y optimizar el servicio. Quedan excluidas las herramientas del pipeline actual: OCRmyPDF, Tesseract, Ghostscript, poppler-utils, unpaper, qpdf y Azure Document Intelligence (detalle en la sección 2.1). |
| Node.js + TypeScript + NestJS | [ADR-0001](adr/0001-nestjs-node-typescript.md) | Las librerías evaluadas deben integrarse con NestJS. |
| PostgreSQL propio | [ADR-0002](adr/0002-postgresql.md) | Base disponible para estado de jobs, idempotencia y outbox. |
| Servicios cloud con capa gratuita aceptables | Equipo | Se evalúan APIs cloud, pero solo con free tier utilizable sin coste. |
| Fase 2 añade una cola entre los pools de OCR y búsqueda | Diagrama phase-2 del PO | La cola elegida en fase 1 debería servir también como bus entre servicios en fase 2. |

Consecuencia directa: la recomendación previa del análisis (conservar OCRmyPDF + Tesseract) ya no es viable, porque OCRmyPDF es una aplicación Python y además ambas herramientas son del legado. Tampoco es viable la primera versión de esta evaluación (Tesseract CLI + poppler + Ghostscript), que reutilizaba el mismo pipeline sin el envoltorio Python. Esto afecta las secciones 6, 9 y 10 del [análisis](analisis-arquitectura-ocr.md) y la línea correspondiente de [decisions.md](decisions.md).

## 2. Motor de OCR

### 2.1 Pipeline del legado que no se puede repetir

Inventario verificado en la copia local de Paperless-ngx: paquetes del sistema en [`Dockerfile`](../../paperless-ngx/Dockerfile) (líneas 129-157), dependencias Python en [`pyproject.toml`](../../paperless-ngx/pyproject.toml) (líneas 20 y 60) y uso directo en [`src/paperless/parsers/utils.py`](../../paperless-ngx/src/paperless/parsers/utils.py) y [`src/paperless/parsers/tesseract.py`](../../paperless-ngx/src/paperless/parsers/tesseract.py).

| Capacidad | Tecnología del legado (excluida) | Cómo puede cubrirse en el servicio nuevo |
| --- | --- | --- |
| Detectar si el PDF ya tiene texto embebido | pdftotext de poppler-utils | Scribe.js (incluido) o pdfjs-dist (getTextContent) |
| Rasterizar páginas de PDF a imagen | OCRmyPDF con Ghostscript | Scribe.js (incluido), pdfjs-dist con @napi-rs/canvas, o mupdf.js |
| Reconocimiento de texto | Tesseract orquestado por OCRmyPDF | Modelos PaddleOCR en ONNX Runtime, Scribe.js o una API cloud distinta de Azure |
| Rotación automática | Detección de orientación de Tesseract vía OCRmyPDF | Clasificador de orientación de PaddleOCR, Scribe.js o la API cloud (verificar en el spike) |
| Deskew y limpieza | unpaper | sharp (libvips) para preprocesado, u omitir en la primera versión |
| PDF buscable con capa de texto | OCRmyPDF + Tesseract | Scribe.js (incluido) o pdf-lib para insertar texto invisible sobre cada página |
| PDF/A para archivo | Ghostscript | Sin reemplazo en JavaScript verificado; queda abierto si el PDF/A es obligatorio |
| Optimización de PDF | qpdf, jbig2enc, pngquant | Fuera del alcance de la primera versión |
| OCR remoto | Azure Document Intelligence (parser azureai) | No se reutiliza; otra API cloud si se quiere un adaptador remoto |
| Modos auto, redo, force, off y límites | Lógica de Paperless + OCRmyPDF | Lógica propia del worker en TypeScript |

Zona gris: tesseract.js y Scribe.js no usan el binario ni el pipeline del legado, pero su núcleo de reconocimiento es Tesseract compilado a WebAssembly. En el caso de Scribe.js (verificado en el paquete publicado 0.16.1):

- Tesseract es la única tecnología compartida con el legado.
- Su motor PDF (parser, renderizado, descifrado y escritura) es código propio en JavaScript, con decodificadores de imagen adaptados de pdf.js; no incluye OCRmyPDF, Ghostscript, poppler, qpdf ni MuPDF.
- Su modo por defecto combina los motores Legacy y LSTM de Tesseract con lógica propia de unión y corrección, lo que según sus autores mejora la precisión frente a Tesseract solo.

Puede leerse como tecnología distinta (otra herramienta y otro pipeline) o como la misma (mismo motor de reconocimiento). El equipo eligió Scribe.js (sección 2.5) y la interpretación queda pendiente de confirmación del PO.

### 2.2 Candidatos

Opciones locales (se ejecutan dentro del worker NestJS, sin Python en ejecución):

| Id | Candidato | Motor de reconocimiento | PDF de entrada | PDF buscable | Licencia | Distinto al legado | Observaciones |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L1 | Scribe.js | Motores Legacy y LSTM de Tesseract en WebAssembly, combinados con lógica propia | Sí, con motor PDF propio en JavaScript e incluida extracción de texto nativo | Sí, sobre el PDF original | AGPL-3.0 (o licencia comercial) | Zona gris | Pipeline completo en una librería. Solo ESM, sin tipos declarados en su package.json, versión 0.x con un mantenedor principal. Modo quality entre 40 y 90 por ciento más lento que el modo speed según su documentación. |
| L2 | ppu-paddle-ocr + pdfjs-dist + pdf-lib | PaddleOCR (PP-OCRv6) en ONNX Runtime | Sí, con pdfjs-dist para leer, detectar texto y rasterizar (requiere @napi-rs/canvas) | Sí, construido con pdf-lib | MIT + Apache-2.0 + MIT | Sí | Todo con licencias permisivas y tipos de TypeScript. Motor de deep learning distinto al del legado. Hay que construir la integración PDF a mano. Los modelos se descargan de Hugging Face en el primer uso: deben incluirse en la imagen Docker. |
| L2b | @gutenye/ocr-node en lugar de ppu-paddle-ocr | PaddleOCR (PP-OCRv4) en ONNX Runtime | Igual que L2 | Igual que L2 | MIT | Sí | Variante de L2 con modelos de una generación anterior; depende de sharp. Útil como plan B si ppu-paddle-ocr da problemas. |
| L2c | mupdf.js en lugar de pdfjs-dist | Igual que L2 | Sí, con mupdf.js (motor MuPDF en WebAssembly, tipos incluidos) | pdf-lib o el propio MuPDF (verificar) | AGPL-3.0 (o licencia comercial) | Sí (MuPDF es un producto distinto de Ghostscript, aunque del mismo fabricante) | Mejor fidelidad de renderizado que pdf.js, pero reintroduce la obligación AGPL. |
| L3 | tesseract.js + pdfjs-dist + pdf-lib | Tesseract en WebAssembly | Solo con pdfjs-dist | Sí, para imágenes | Apache-2.0 | Zona gris | Mismo problema de zona gris que Scribe.js sin sus ventajas: queda dominado por L1. |

Opciones cloud (adaptador remoto, el documento sale del entorno):

| Id | Candidato | PDF de entrada | PDF buscable | Capa gratuita | Distinto al legado | Observaciones |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | Google Cloud Vision (DOCUMENT_TEXT_DETECTION) | Solo vía Cloud Storage; imágenes en línea sí | No; texto y coordenadas | 1000 páginas al mes, permanente | Sí | Mejor capa gratuita permanente. El PDF buscable se construiría con pdf-lib. |
| C2 | OCR.space | Sí | Sí, con marca de agua en el plan gratuito | 25 000 peticiones al mes, archivos de 1 MB, PDF de hasta 3 páginas | Sí | Límites de tamaño y páginas insuficientes para documentos reales. Sin garantía de disponibilidad. |
| C3 | Gemini API (comprensión de documentos) | Sí, hasta 1000 páginas o 50 MB | No | Sí, con límites de peticiones | Sí | En la capa gratuita Google usa el contenido para mejorar sus productos y puede haber revisión humana. Al ser un modelo generativo, puede reescribir u omitir texto. |
| C4 | Mistral OCR | Sí | No | No encontrada; 4 USD por 1000 páginas | Sí | Calidad alta según el proveedor, pero con coste. |
| C5 | Amazon Textract | Sí, multipágina vía S3 | No | 1000 páginas al mes durante 3 meses | Sí | La capa gratuita caduca antes de terminar el curso. |

Excluidos por las restricciones del PO: OCRmyPDF, Tesseract CLI, Ghostscript, poppler-utils, unpaper, qpdf, Azure Document Intelligence (legado) y PaddleOCR, EasyOCR, docTR y Kraken ejecutados en Python.

### 2.3 Matriz de evaluación de finalistas

Escala cualitativa: alto, medio, bajo. No son mediciones.

| Criterio | L1 Scribe.js | L2 PaddleOCR-ONNX + pdf.js + pdf-lib | C1 Google Vision | C3 Gemini |
| --- | --- | --- | --- | --- |
| Sin Python en ejecución | Sí | Sí | Sí | Sí |
| Distinto al legado | Zona gris | Sí | Sí | Sí |
| Soporte PDF (texto nativo, rasterizado, PDF mixtos) | Alto (incluido) | Medio (a construir) | Medio | Alto |
| PDF buscable | Alto (incluido) | Medio (a construir) | Medio (a construir) | Bajo (a construir, sin coordenadas fiables) |
| Integración con NestJS y TypeScript | Media (solo ESM, sin tipos) | Alta (tipos incluidos) | Alta (SDK oficial) | Alta (SDK oficial) |
| Esfuerzo de implementación | Bajo | Alto | Medio | Medio |
| Riesgo de licencia | Alto (AGPL) | Bajo | Bajo | Bajo |
| Coste durante el curso | Ninguno | Ninguno | Ninguno dentro de 1000 páginas al mes | Ninguno dentro de los límites gratuitos |
| Privacidad (los documentos no salen) | Alta | Alta | Baja | Muy baja en capa gratuita |
| Madurez y comunidad | Baja | Media (modelos maduros, envoltorios jóvenes) | Alta | Alta |
| Determinismo del resultado | Alto | Alto | Alto | Bajo |
| Potencial de mejora demostrable frente al legado | Medio (mismo núcleo, modelo mejorado) | Alto (motor distinto, a medir) | Alto (a medir) | Alto en precisión, con riesgo de alteraciones |

### 2.4 Cómo demostrar la mejora

La justificación del PO es mejorar y optimizar el servicio, así que la elección debe poder compararse contra el legado con datos. Propuesta de medición (spike 2 de la sección 7):

- Línea base: procesar el mismo conjunto de documentos en español con el legado (OCRmyPDF + Tesseract) antes de cambiar nada.
- Métricas: tasa de error por caracteres (CER) y por palabras (WER) frente a una transcripción de referencia, tiempo por página, trabajos por minuto con una y dos réplicas, memoria y CPU por trabajo y tamaño del PDF resultante.
- Conjunto mínimo: PDF escaneado, PDF born-digital, PDF mixto, foto de documento (JPEG) y captura (PNG).

### 2.5 Decisión del equipo

Decisión aceptada el 2026-10-13: Scribe.js (L1) como motor de OCR, registrada en [ADR-0005](adr/0005-scribe-js-motor-ocr.md). El equipo la eligió por su integración completa en el stack Node y porque no usa herramientas del pipeline del legado.

Condiciones y pendientes:

- Confirmación del PO sobre la zona gris descrita en la sección 2.1. Si el PO considera Scribe.js la misma tecnología que el legado, la decisión se sustituye mediante un ADR nuevo y L2 (ppu-paddle-ocr + pdfjs-dist + pdf-lib) pasa a ser el plan B, acotando la primera versión a modos auto y force. Sigue pendiente a la fecha; mientras tanto el motor ya opera en producción.
- Decidir la licencia del repositorio del servicio (AGPL-3.0 o compatible) antes de publicarlo o desplegarlo.
- ~~Fijar la versión exacta en package.json.~~ Resuelto: scribe.js-ocr 0.16.1 fijada en package.json.
- ~~Validar en el spike la carga ESM desde NestJS, el comportamiento con varios trabajos seguidos en el mismo proceso, la calidad en español y los tiempos por página frente al legado.~~ Parcialmente resuelto 2026-11-30: la carga ESM se resolvió ejecutando Scribe.js en un proceso hijo aislado (runner ESM lanzado con execFile desde el adaptador NestJS), lo que además protege al worker de fallos del motor WASM. Documentos reales en español se procesan de punta a punta (duración real instrumentada en ocr_scribe_recognition_duration_seconds, ~3 s por documento born-digital). Pendiente: la comparación formal de calidad y tiempos frente al legado (spike 2 de la sección 7).

Lineamientos de diseño que acompañan la decisión:

- El motor queda detrás de un puerto OcrEngine (interfaz TypeScript), de modo que sustituir Scribe.js por L2 o por un adaptador cloud no afecte al resto del worker.
- El reconocimiento se ejecuta fuera del event loop principal (worker_threads o proceso hijo), con un trabajo a la vez por réplica y escalado horizontal del pool.
- Google Cloud Vision (C1) se mantiene como adaptador secundario opcional, desactivado por defecto, para el fallback y la demostración del circuit breaker de la sección 4.
- El PDF/A queda fuera de la primera versión: no hay reemplazo verificado sin Ghostscript.

Descartados: L3 (dominado por L1), C2 (límites de tamaño y páginas), C3 (privacidad en capa gratuita y resultados no deterministas; podría reconsiderarse como experimento), C4 (sin capa gratuita) y C5 (capa gratuita temporal).

## 3. Cola de mensajes

### 3.1 Necesidades

- Fase 1: transportar trabajos de la API de OCR a los workers del pool, con entrega at-least-once, ack manual después de persistir el resultado, reintentos acotados y cola de mensajes muertos (DLQ).
- Fase 2: el diagrama del PO dibuja una cola bidireccional entre el pool de OCR y el pool de búsqueda. Será un bus entre servicios distintos cuyo stack aún no está definido; por tanto el protocolo debería ser interoperable entre lenguajes.
- Mensajes pequeños: ids de job y referencias a artefactos, nunca el binario.

### 3.2 Candidatos

| Criterio | RabbitMQ | BullMQ + Redis | pg-boss (cola sobre PostgreSQL) | Kafka / NATS JetStream |
| --- | --- | --- | --- | --- |
| Modelo | Broker AMQP con exchanges, colas y enrutamiento | Librería de jobs sobre Redis con scripts Lua | Librería de jobs sobre tablas de PostgreSQL | Log distribuido / streaming |
| Infraestructura nueva | Un contenedor RabbitMQ | Un contenedor Redis propio (no compartir el Valkey del legado) | Ninguna: reutiliza la base de ADR-0002 | Uno o varios contenedores |
| Reintentos y backoff | Vía DLX + colas de espera con TTL, o delivery-limit en quorum queues (20 por defecto desde RabbitMQ 4.0) | Nativos: attempts + backoff fijo o exponencial | Nativos | Manuales |
| DLQ | Nativa (dead letter exchanges) | Conjunto failed (no es una cola consumible; hay que reencolar) | Nativa | Manual |
| Interoperabilidad entre lenguajes | Alta (AMQP estándar, clientes en todos los lenguajes) | Media: formato propio; hay ports oficiales para otros lenguajes, pero atan al formato BullMQ | Baja fuera de Node | Alta |
| Pub/sub entre servicios (fase 2) | Sí (fanout y topic) | Limitado; pensado para colas de trabajo | Limitado | Sí |
| Integración NestJS | Transporter RMQ de @nestjs/microservices, o librerías como @golevelup/nestjs-rabbitmq o amqplib directo | @nestjs/bullmq oficial | Sin módulo oficial | Transporters oficiales |
| Encolar en la misma transacción que el job | No: requiere outbox | No: requiere outbox | Sí | No |
| Observabilidad para la demo | Consola de gestión incluida | Paneles de terceros (Bull Board) | SQL | Herramientas externas |
| Complejidad para el capstone | Media | Baja | Baja | Alta (sobredimensionado) |

### 3.3 Decisión del equipo

Decisión aceptada el 2026-10-13: RabbitMQ como broker de mensajería, registrada en [ADR-0006](adr/0006-rabbitmq.md).

- Configuración acordada: quorum queues, DLX configurado en todas las colas y mensajes persistentes. Razones: es la única opción sencilla que sirve a la vez como cola de trabajo en fase 1 y como bus interoperable en fase 2; ofrece DLQ real; y su consola de gestión facilita demostrar el comportamiento ante fallos.
- Pendiente, integración NestJS: el transporter RMQ de @nestjs/microservices envuelve los mensajes en su propio formato (pattern y data) y su soporte de exchanges y DLX debe comprobarse. Opciones a validar en el spike: @golevelup/nestjs-rabbitmq o amqplib con amqp-connection-manager para declarar exchanges, colas de reintento y DLX explícitamente, con contratos JSON versionados.
- Alternativas no elegidas: BullMQ + Redis propio (en fase 2 probablemente obligaría a añadir otro broker), pg-boss (no resuelve la fase 2), Kafka y NATS (complejidad desproporcionada para el capstone).

## 4. Mitigación de errores

### 4.1 Taxonomía de fallos

| Fallo | Ejemplo | Tipo | Respuesta |
| --- | --- | --- | --- |
| Entrada inválida | MIME no soportado, PDF corrupto, cifrado sin clave, excede límites | Permanente | Rechazo en la API (400/422) cuando sea posible; si se detecta en el worker, estado FAILED con error_code, sin reintento, directo a DLQ |
| Timeout del motor | El reconocimiento de un documento excede el tiempo máximo | Transitorio con límite | Terminar el worker thread o proceso hijo que ejecuta el OCR, reintentar con backoff; al agotar intentos, FAILED + DLQ |
| Caída del worker a mitad de job | OOM, reinicio del contenedor | Transitorio | El mensaje sin ack vuelve a la cola; el siguiente worker continúa gracias a la idempotencia |
| Proveedor cloud caído o cuota agotada | 5xx, 429 de Google Vision | Transitorio | Circuit breaker + fallback al motor local |
| Broker no disponible | RabbitMQ reiniciando | Transitorio | Outbox en PostgreSQL; el publicador reintenta hasta confirmar |
| Base de datos no disponible | PostgreSQL caído | Transitorio | nack con requeue, health check en rojo y retirada del balanceador |
| Mensaje duplicado | Redelivery tras ack perdido | Esperado en at-least-once | Idempotencia por job id y máquina de estados |
| Mensaje venenoso | Falla siempre por un bug | Permanente | delivery-limit + DLQ + alerta; reproceso manual tras corrección |
| Fallo en la ACL o en el legado | El monolito no responde al escribir el resultado | Transitorio | Reintento con backoff en la ACL; el resultado sigue disponible en el servicio de OCR |

### 4.2 Mecanismos recomendados

1. Máquina de estados durable del OcrJob en PostgreSQL: PENDING, QUEUED, PROCESSING, SUCCEEDED, FAILED, DEAD_LETTERED. Las transiciones se aplican con actualización condicional sobre el estado esperado, lo que hace seguro procesar un mensaje duplicado.
2. Idempotencia en la creación: clave de idempotencia del cliente + checksum del archivo + hash de las opciones, protegida por una restricción única. Repetir la petición devuelve el mismo job.
3. Transactional outbox: el job y el evento a publicar se guardan en la misma transacción; un publicador lee la tabla de outbox y publica con publisher confirms.
4. Ack manual solo después de persistir el resultado y los artefactos.
5. Reintentos con backoff exponencial y jitter mediante colas de espera con TTL que devuelven el mensaje a la cola principal, más un número máximo de intentos guardado en el job. Al agotar intentos: DLQ.
6. DLQ con endpoint o comando de reproceso controlado, nunca reencolado automático infinito.
7. Timeouts y aislamiento: el OCR se ejecuta en un worker thread o proceso hijo que puede terminarse si excede el límite, con límites de tiempo por página y por documento, directorio temporal por job y limpieza garantizada.
8. Circuit breaker con opossum (Apache-2.0, mantenido por Red Hat/nodeshift) alrededor del adaptador cloud, con fallback al motor local.
9. Bulkhead: prefetch limitado por worker y concurrencia acotada de trabajos de OCR según CPU y memoria disponibles.
10. Recuperación de jobs atascados: tarea periódica que detecta jobs en PROCESSING con heartbeat vencido y los reencola.
11. Apagado ordenado: dejar de consumir, terminar o devolver el job en curso y cerrar conexiones (hooks de ciclo de vida de NestJS).
12. Health checks de liveness y readiness con @nestjs/terminus (base de datos, broker, almacenamiento).
13. Contrato de errores estable: error_code enumerado (por ejemplo UNSUPPORTED_MEDIA_TYPE, FILE_TOO_LARGE, ENCRYPTED_PDF, OCR_TIMEOUT, ENGINE_UNAVAILABLE, INTERNAL), separado del mensaje técnico, que nunca incluye texto del documento ni tokens.
14. Observabilidad mínima: correlation id propagado desde la ACL hasta el worker, métricas de duración, intentos, fallos por error_code y longitud de cola y de DLQ.

## 5. Capa anticorrupción (ACL)

### 5.1 Qué debe traducir

Los diagramas del PO ubican la ACL entre el lado moderno y el legado, conectada además al IAM/IdP. Su responsabilidad es que ningún concepto del legado contamine el modelo del servicio nuevo y viceversa.

| Aspecto | Modelo del legado | Modelo del servicio de OCR | Traducción en la ACL |
| --- | --- | --- | --- |
| Unidad de trabajo | Llamada síncrona parse() del ParserProtocol, seguida de get_text, get_archive_path, get_page_count, etc. | OcrJob asíncrono: crear, consultar estado, obtener resultado | Crear el job, esperar o consultar, descargar artefactos y exponerlos con el contrato del parser |
| Identidad | Usuario Django, permisos por objeto (django-guardian) | Subject y scopes del token del IdP | El monolito se autentica con client credentials; la ACL envía el requester del legado como external_reference, no como identidad del IdP |
| Opciones | Settings globales (OCR_MODE, OCR_LANGUAGE, ARCHIVE_FILE_GENERATION) | DTO de opciones versionado | Mapear settings del legado a opciones del contrato |
| Errores | ParseError | error_code del contrato | Mapear códigos a ParseError con mensaje legible |
| Referencias | Ruta de archivo temporal en el filesystem del monolito | Referencia en object storage | Subir el archivo y devolver artefactos al directorio temporal del parser |

Regla innegociable: la ACL nunca escribe en la base de datos del legado; solo usa el contrato del parser o la API REST del monolito.

### 5.2 Opciones de despliegue

| Opción | Descripción | Ventajas | Desventajas |
| --- | --- | --- | --- |
| A. Plugin parser dentro del monolito | Paquete Python registrado en el entry point paperless_ngx.parsers que llama directamente a la API de OCR | Punto de extensión oficial; cubre ingesta y reproceso; sin despliegue nuevo; el score del parser permite rollout y rollback | La lógica de traducción vive en el código del legado y en Python; no coincide con el componente separado del diagrama; ocupa un worker de Celery durante el polling |
| B. Servicio ACL separado + plugin delgado | El plugin solo reenvía a un servicio ACL (NestJS); el servicio concentra traducción, mapeo de identidad, reintentos y escritura de vuelta vía API REST del legado | Coincide con los diagramas de fase 1 y 2; el modelo nuevo queda limpio; reutilizable en fase 2 para sincronizar documentos con búsqueda; la traducción se escribe en TypeScript | Un despliegue más y un salto de red adicional; sigue necesitando el plugin delgado porque el monolito tiene que invocar algo |
| C. Módulo ACL dentro del servicio de OCR | La API de OCR expone un endpoint con el contrato del legado | Sin despliegue nuevo | Introduce conceptos del legado en el servicio nuevo; no sirve como pieza compartida en fase 2 |
| D. Traducción en el API Gateway | Transformaciones de payload en el gateway de fase 2 | Centralizado | El gateway no debe tener lógica de dominio; no existe en fase 1 |

Nota sobre la restricción del PO: el plugin de las opciones A y B está escrito en Python, pero no hace OCR; solo es un cliente HTTP. Se considera compatible con la restricción, pero debe confirmarse con el PO.

### 5.3 Decisión de despliegue aceptada

Opción B: servicio ACL en NestJS más un plugin parser delgado en el monolito, sin lógica de negocio.

Aceptada el 2026-11-10 en [ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md). La ACL se aloja en el repositorio independiente acl-service y el plugin en paperless-legacy; la API y el Worker permanecen en ocr-service. La comparación anterior se conserva como justificación de las alternativas. Esta aceptación no resuelve las decisiones de IdP, proveedor de almacenamiento ni circuit breaker.

```text
Monolito (Celery)            ACL (NestJS)                    Servicio OCR
-----------------            ------------                    ------------
ConsumerPlugin
  -> registry elige
     RemoteOcrParser (plugin delgado)
        POST /acl/v1/parse  -->  valida token (client credentials)
                                 traduce opciones y referencias
                                 sube archivo a object storage
                                 POST /v1/ocr/jobs  ------------>  202 + job id
                                 espera con polling acotado <---  GET /v1/ocr/jobs/{id}
                                 GET /v1/ocr/jobs/{id}/result <-  texto + artefactos
        <-- texto, PDF de archivo, páginas, error_code traducido
  parse() termina y el monolito sigue con su pipeline (permisos, workflows, índice)
```

- En fase 1 la interacción es síncrona desde el punto de vista del parser, porque el ParserProtocol exige el resultado completo al terminar parse(). El polling queda encapsulado en la ACL con timeout global; si vence, el plugin lanza ParseError y Celery aplica su manejo de fallo.
- En fase 2 la ACL puede suscribirse a eventos de la cola (por ejemplo, documento listo para indexar) y traducirlos al modelo del servicio de búsqueda, que es justo el papel que el diagrama de fase 2 le asigna.
- Rollback: el score del plugin delgado controla si se usa el servicio nuevo o el parser original, lo que materializa el patrón Strangler Fig.

## 6. Resumen de recomendaciones

| Tema | Decisión o recomendación | Estado | Alternativa | Descartados |
| --- | --- | --- | --- | --- |
| Motor de OCR | Scribe.js detrás de un puerto OcrEngine | Aceptado ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) e implementado: scribe.js-ocr 0.16.1 en producción sobre la VM de Azure, pendiente de confirmación del PO | Plan B: PaddleOCR en ONNX (ppu-paddle-ocr) + pdfjs-dist + pdf-lib. Google Cloud Vision como adaptador secundario con feature flag | Pipeline del legado (OCRmyPDF, Tesseract CLI, Ghostscript, poppler, Azure DI), motores Python, tesseract.js, OCR.space, Gemini, Mistral OCR, Textract |
| Cola de mensajes | RabbitMQ con quorum queues y DLX | Aceptado ([ADR-0006](adr/0006-rabbitmq.md)) | BullMQ + Redis propio | Kafka, NATS (complejidad); pg-boss (no sirve en fase 2) |
| Mitigación de errores | Máquina de estados + idempotencia + outbox + reintentos con backoff + DLQ + timeouts + circuit breaker | Candidato | — | Reintentos infinitos, reencolado automático desde la DLQ |
| ACL | Servicio NestJS en el repositorio independiente acl-service + plugin delgado en paperless-legacy | Aceptado ([ADR-0007](adr/0007-acl-servicio-repositorio-independiente.md)) | Plugin parser con la traducción completa (opción A), no elegido | Traducción en el servicio de OCR o en el gateway |

## 7. Spikes propuestos

Cada spike debe terminar con evidencia reproducible (script, logs o capturas) antes de redactar el ADR correspondiente.

1. ~~Motor de OCR: worker NestJS con Scribe.js ([ADR-0005](adr/0005-scribe-js-motor-ocr.md)) en una imagen Docker sin Python ni herramientas del legado. Procesar PDF escaneado, PDF born-digital, PDF mixto, JPEG y PNG en español. Criterio de éxito: texto extraído, PDF buscable generado, carga correcta del módulo desde NestJS, OCR fuera del event loop principal, comprobación de que la imagen no contiene python3, tesseract, gs ni pdftotext, y tiempos por página registrados.~~ Ejecutado e integrado: el criterio de éxito se cumplió — Scribe.js corre en un proceso hijo aislado desde el worker NestJS, el pipeline completo procesa PDF e imágenes en español (verificados PDF born-digital y escaneados reales), el texto se extrae y el PDF buscable se genera cuando el legado lo pide, la imagen del worker no contiene Python ni binarios de OCR del sistema y los tiempos por documento se registran en ocr_scribe_recognition_duration_seconds. Pendiente solo la comparación formal contra el legado del spike 2.
2. Comparación contra el legado: mismo conjunto de documentos en el legado (línea base), en el candidato local y en Google Vision dentro de la capa gratuita, con las métricas de la sección 2.4.
3. Cola: RabbitMQ con quorum queue, cola de reintento con TTL y DLX desde NestJS. Criterio de éxito: un mensaje que falla siempre termina en la DLQ tras N intentos con backoff, y matar un worker a mitad de job no pierde el mensaje.
4. ACL: plugin parser delgado registrado en paperless_ngx.parsers que llama a un stub de la ACL. Criterio de éxito: un documento subido por la SPA del legado termina con el contenido devuelto por el stub, y al bajar el score vuelve a usarse el parser original.

## 8. Fuentes

Documentación del capstone y del legado:

- [Análisis de arquitectura de OCR](analisis-arquitectura-ocr.md) y [registro de decisiones](decisions.md).
- Diagramas del PO: [`diagrams/historicos/phase-1.png`](diagrams/historicos/phase-1.png), [`diagrams/historicos/phase-2.png`](diagrams/historicos/phase-2.png).
- Contrato de parsers: [`src/paperless/parsers/__init__.py`](../../paperless-ngx/src/paperless/parsers/__init__.py) (ParserProtocol), [`src/paperless/parsers/registry.py`](../../paperless-ngx/src/paperless/parsers/registry.py) (entry point paperless_ngx.parsers), [`src/paperless/parsers/remote.py`](../../paperless-ngx/src/paperless/parsers/remote.py) (parser remoto existente, solo motor azureai).

Referencias externas (consultadas el 2026-10-13):

- [tesseract.js en npm](https://www.npmjs.com/package/tesseract.js): no soporta PDF como entrada.
- [Scribe.js en npm](https://www.npmjs.com/package/scribe.js-ocr), [package.json del repositorio](https://github.com/scribeocr/scribe.js/blob/master/package.json) y [comparación Scribe.js vs Tesseract.js](https://github.com/scribeocr/scribe.js/blob/master/docs/scribe_vs_tesseract.md): soporte PDF, solo ESM, AGPL-3.0 o licencia comercial, modo quality entre 40 y 90 por ciento más lento.
- [ppu-paddle-ocr en npm](https://www.npmjs.com/package/ppu-paddle-ocr) y [@gutenye/ocr-node en npm](https://www.npmjs.com/package/@gutenye/ocr-node): PaddleOCR sobre ONNX Runtime para Node, licencia MIT.
- [mupdf en npm](https://www.npmjs.com/package/mupdf): MuPDF en WebAssembly, solo ESM, AGPL-3.0 o licencia comercial.
- [pdf.js: reemplazo de canvas por @napi-rs/canvas](https://github.com/mozilla/pdf.js/pull/19015): renderizado de páginas en Node.
- [Precios de Google Cloud Vision](https://cloud.google.com/vision/pricing) y [detección de texto en PDF/TIFF](https://docs.cloud.google.com/vision/docs/pdf): 1000 unidades gratis al mes, PDF solo desde Cloud Storage.
- [OCR.space API](https://ocr.space/OCRAPI): plan gratuito de 25 000 peticiones al mes, 1 MB y 3 páginas por PDF.
- [Precios de Gemini API](https://ai.google.dev/gemini-api/docs/pricing), [comprensión de documentos](https://ai.google.dev/gemini-api/docs/document-processing) y [términos adicionales](https://ai.google.dev/gemini-api/terms): uso del contenido de la capa gratuita para mejorar productos.
- [Mistral OCR](https://docs.mistral.ai/models/ocr-4-1): 4 USD por 1000 páginas.
- [Límites de Azure Document Intelligence](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/service-limits?view=doc-intel-4.0.0): F0 limitado a 2 páginas por análisis y 4 MB.
- [Precios de Amazon Textract](https://aws.amazon.com/textract/pricing/): free tier de 3 meses.
- [RabbitMQ quorum queues](https://www.rabbitmq.com/docs/quorum-queues) y [dead letter exchanges](https://www.rabbitmq.com/docs/dlx): delivery-limit por defecto de 20 desde 4.0, dead lettering at-least-once.
- [BullMQ: reintentos](https://docs.bullmq.io/guide/retrying-failing-jobs) y [NestJS queues](https://docs.nestjs.com/application/queues).
- [opossum](https://nodeshift.dev/opossum/): circuit breaker para Node.js.
