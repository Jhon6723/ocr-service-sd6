# El contenedor Outbox Relay: cómo funciona y por qué existe

Este documento explica el contenedor ocr-relay del microservicio OCR: qué problema resuelve, cómo funciona por dentro, cómo se comporta ante fallos y cómo operarlo. Está dirigido al equipo y asume familiaridad general con el pipeline OCR (ver `docs/diagrams/vigentes/c2-contenedores-actual.png` para el contexto de contenedores).

Fuentes de verdad: `src/relay/main.ts`, `src/jobs/application/services/outbox-relay.ts`, `src/jobs/infrastructure/persistence/postgres/postgres-outbox.store.ts`, `src/shared/config/outbox-relay.config.ts` y [ADR-0006](adr/0006-rabbitmq.md).

## 1. El problema que resuelve: la doble escritura

Cuando la API OCR recibe un POST /v1/ocr/jobs tiene que hacer dos cosas: persistir el job en PostgreSQL y avisar al worker (vía RabbitMQ) de que hay trabajo. Si esas fueran dos operaciones independientes, no existiría manera de hacerlas atómicas, porque PostgreSQL y RabbitMQ no comparten transacciones. Los escenarios de fallo serían inevitables:

- Si el proceso cae después del INSERT pero antes del publish, el job existe en la base pero el mensaje nunca salió: el worker jamás lo procesa y el job queda zombie.
- Si cae después del publish pero antes del commit, el worker procesa un job que no existe o que se revirtió: mensaje fantasma.
- Si RabbitMQ está caído en ese instante, la API no tiene respuesta buena: rechazar la petición aunque el INSERT ya ocurrió, o aceptarla perdiendo el evento.

La solución es el patrón transactional outbox, exigido por ADR-0006: en vez de publicar directamente, la API escribe el evento como una fila más en la tabla outbox_message dentro de la misma transacción del job. Una sola escritura atómica que PostgreSQL garantiza: el job y su evento existen juntos o no existen.

El relay es la otra mitad del patrón: un proceso separado, pequeño y sin estado, que traslada esas filas desde la tabla hacia RabbitMQ. La analogía es la bandeja de salida de un escritorio: la API deposita la carta y el relay es el cartero que pasa a recogerla. Si el cartero no viene, las cartas esperan sanas en la bandeja.

Una consecuencia visible en los diagramas: la OCR API no tiene ninguna flecha hacia RabbitMQ. El relay es el único publicador del servicio.

## 2. Qué es el contenedor ocr-relay

Es un tercer proceso del mismo codebase de ocr-service (junto a la API y el worker), con su propio entrypoint `src/relay/main.ts`:

- No expone API HTTP de negocio: solo un servidor de métricas en el puerto 9464.
- No tiene estado propio: toda su verdad vive en la tabla outbox_message, así que puede reiniciarse en cualquier momento sin pérdida.
- Arranca solo si DATABASE_URL está definida; valida su configuración y la de RabbitMQ al inicio y falla rápido si falta algo.
- Maneja SIGINT y SIGTERM con apagado ordenado: deja de programar ciclos nuevos, espera el lote en curso y cierra.

## 3. El ciclo de trabajo, paso a paso

El relay ejecuta un bucle de polling con esta cadencia:

```
 cada OUTBOX_RELAY_POLL_INTERVAL_MS (por defecto 1000 ms):
   1. Abrir transacción en PostgreSQL
   2. Seleccionar hasta OUTBOX_RELAY_BATCH_SIZE (10) filas con status PENDING,
      las más antiguas primero, con bloqueo FOR UPDATE SKIP LOCKED
   3. Si no hay filas: commit y dormir hasta el próximo ciclo
   4. Para cada fila, en orden:
        - Publicar el evento en RabbitMQ con publisher confirms
        - Marcar la fila PUBLISHED con published_at
      Si una publicación falla: incrementar attempts, marcar FAILED si llegó
      a OUTBOX_RELAY_MAX_ATTEMPTS (5), y detener el lote
   5. Commit de la transacción y dormir hasta el próximo ciclo
```

Detalles importantes de cada paso:

- FOR UPDATE SKIP LOCKED: las filas seleccionadas quedan bloqueadas dentro de la transacción, y si otra instancia del relay ya las tiene bloqueadas, se saltan en vez de esperar. Esto permite escalar el relay a varias réplicas sin que dos procesos publiquen la misma fila a la vez (aunque hoy corre una sola réplica).
- Publicación y marcado ocurren dentro de la misma transacción de base de datos, pero la publicación a RabbitMQ es externa: si el proceso muere justo después de publicar y antes del commit, el evento podría publicarse dos veces. Por eso el sistema entero asume at-least-once y la deduplicación vive del lado de los consumidores (tabla processed_message en el worker, índice processed-events en el indexer).
- El batch se detiene ante el primer fallo (break en el código): preserva el orden de publicación y evita martillear un RabbitMQ degradado. Las filas restantes esperan al siguiente ciclo, un segundo después.
- Publisher confirms: el cliente AMQP espera el ack del broker antes de considerar la publicación exitosa, así que un mensaje confirmado ya persiste en la quorum queue.

## 4. La tabla outbox_message

| Columna | Rol |
| --- | --- |
| id | UUID de la fila; además se usa como messageId del evento y como event_id en OcrCompleted, base de la deduplicación extremo a extremo. |
| aggregate_id | UUID del job al que pertenece el evento. |
| event_type | JobQueued (trabajo nuevo para el worker) u OcrCompleted (resultado para el indexer de búsqueda). |
| payload | Cuerpo completo del evento en jsonb, incluidos metadata y permissions enriquecidos según ADR-0015. |
| trace_context | Contexto W3C traceparent capturado al escribir la fila; el relay lo reinserta en los headers AMQP para que la traza distribuida continúe en worker e indexer. |
| status | PENDING, PUBLISHED o FAILED. |
| attempts | Contador de intentos de publicación fallidos. |
| created_at / published_at | Timestamps de creación y publicación efectiva. |

## 5. Los dos eventos que publica

- JobQueued: lo escribe CreateJobUseCase al crear el job y va al exchange ocr.jobs con routing key ocr.job.queued.v1; lo consume el OCR worker desde ocr.jobs.queue. Este evento lleva además un contador de intento calculado a partir de los attempts del job, que alimenta el backoff de reintentos del worker.
- OcrCompleted: lo escribe ProcessJobUseCase al terminar el procesamiento (en la transacción que marca el job SUCCEEDED) y va al exchange ocr.events con routing key ocr.completed.v1; lo consume el indexer de búsqueda desde search.indexing, y también el publicador del fallback del legado usa este mismo contrato.

## 6. Comportamiento ante fallos

- RabbitMQ caído: la publicación falla, la fila queda PENDING con attempts incrementado y el relay reintenta en el siguiente ciclo. La API sigue aceptando jobs con normalidad porque no depende del broker; los eventos se acumulan sanos en la tabla y se drenan cuando RabbitMQ vuelve. Este escenario está verificado en las simulaciones de `docs/troubleshooting.md`.
- PostgreSQL caído: el batch completo falla, el error se registra en el log y el relay sigue vivo esperando el próximo ciclo; la reconexión perezosa la resuelve el driver (issue #59).
- Una fila venenosa que no logra publicarse: tras 5 intentos queda en status FAILED y deja de reintentarse; no bloquea el ciclo siguiente porque ya no entra en la selección de PENDING. La intervención operativa se hace por SQL o re-armando el evento (ver sección 8).
- Apagado: ante SIGTERM (lo que envía docker stop) el relay termina el lote en curso antes de salir, así que nunca deja una transacción a medio camino.

## 7. Observabilidad

- Métricas en el puerto 9464 (target ocr-relay en Prometheus): contadores de batches, mensajes publicados y fallidos.
- Logs JSON con correlation_id y job_id extraídos del payload de cada evento, correlacionables en Loki con el resto del pipeline.
- Trazas: el relay no crea spans propios de negocio, pero propaga el traceparent almacenado en trace_context hacia los headers AMQP, y ese es el eslabón que permite que en Tempo el span del worker aparezca como hijo del request HTTP original de la ACL.

## 8. Operación y consultas útiles

Conteo de pendientes y fallidos (contenedor ocr-service-postgres en local, capstone-postgres-1 en la VM):

```bash
docker exec ocr-service-postgres psql -U ocr -d ocr -c \
  "SELECT status, event_type, count(*) FROM outbox_message GROUP BY 1, 2 ORDER BY 1, 2;"
```

Las preguntas operativas típicas y su lectura:

- ¿El relay está atrasado? Un count de PENDING creciente sostenido indica que el relay está caído, lento o que RabbitMQ no acepta mensajes; revisar el contenedor ocr-relay y el broker.
- ¿Hay eventos muertos? Filas en FAILED: no se reintentan solas. Antes de rearmarlas conviene entender por qué fallaron (logs del relay filtrando por correlation_id en Loki).
- ¿El documento X salió hacia el worker o hacia search? Buscar por aggregate_id igual al job_id del documento: una fila JobQueued PUBLISHED confirma la ida al worker; una OcrCompleted PUBLISHED confirma la ida al indexer.

Comandos administrativos relacionados (entrypoint npm run admin de ocr-service): reconcile-search y reemit-search-events reconstruyen eventos OcrCompleted desde la fuente de verdad ocr_job cuando el índice de búsqueda diverge, reemitiendo por el espejo HTTP de search-service en vez de republicar en RabbitMQ (ver `docs/decisions.md`, actualización 2026-11-21).

## 9. Configuración

| Variable | Defecto | Efecto |
| --- | --- | --- |
| OUTBOX_RELAY_POLL_INTERVAL_MS | 1000 | Pausa entre ciclos de polling. Valores menores reducen latencia a costa de más consultas. |
| OUTBOX_RELAY_BATCH_SIZE | 10 | Máximo de filas por ciclo; acota el tiempo de cada transacción. |
| OUTBOX_RELAY_MAX_ATTEMPTS | 5 | Intentos antes de marcar una fila como FAILED. |

El déficit de latencia que introduce el polling es de un segundo en el peor caso por salto, precio aceptado a cambio de la garantía at-least-once extremo a extremo.

## 10. Referencias

- [ADR-0006: RabbitMQ como broker](adr/0006-rabbitmq.md) — exige el transactional outbox y define la topología de exchanges y colas.
- `docs/decisions.md` — clasificación de errores del worker (2026-11-18) y reconciliación del índice (2026-11-21).
- `docs/troubleshooting.md` — simulaciones de caída de RabbitMQ y PostgreSQL donde el outbox es la pieza que evita la pérdida.
- `docs/diagrams/vigentes/c3-ocr.puml` — el relay dentro de la arquitectura de componentes del microservicio.
- `docs/diagrams/vigentes/c2-contenedores-actual.puml` — la cadena numerada [1]-[8] del ciclo de vida de un documento.
