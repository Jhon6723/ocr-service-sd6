# ADR-0006: RabbitMQ como broker de mensajería del servicio de OCR

- Estado: Aceptado
- Fecha de registro: 2026-10-13
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: cola de trabajos entre la API y los workers del servicio de OCR en la fase 1, y bus de mensajería entre servicios previsto en la fase 2

## Contexto

La API de OCR crea trabajos que deben procesar de forma asíncrona las réplicas del pool de workers, con entrega at-least-once, ack manual después de persistir el resultado, reintentos acotados y cola de mensajes muertos (DLQ). El diagrama de la fase 2 del PO añade una cola entre el pool de OCR y el pool de búsqueda, cuyo stack aún no está definido, por lo que el protocolo debería ser interoperable entre lenguajes.

La [evaluación de tecnologías](../evaluacion-tecnologias-pendientes.md) comparó RabbitMQ, BullMQ + Redis, pg-boss y Kafka / NATS JetStream.

## Decisión

Se acepta RabbitMQ como broker de mensajería del servicio de OCR, con quorum queues y mensajes persistentes. La cola principal usa un DLX para enrutar fallos definitivos a la DLQ. La cola de reintentos usa dead lettering para devolver los trabajos a la cola principal al vencer el TTL.

Se elige `amqplib` con `amqp-connection-manager` para la integración AMQP del servicio OCR en NestJS. En el spike se validó la declaración explícita de exchanges, bindings y quorum queues, el control manual de ACK/NACK y la confirmación de publicaciones.

El transporter RMQ de `@nestjs/microservices` también consumió una quorum queue y permitió ACK/NACK manual y reentrega. En sus pruebas de TTL, DLQ y eventos se complementó con acceso directo a AMQP. La implementación elegida reunió esos mecanismos en una sola integración. Los comandos y resultados están en el [README del PoC](../../pocs/rabbitmq-poc/README.md).

Esta decisión no implica:

- Compartir el broker Redis/Valkey del legado ni interoperar con las tareas Celery del monolito.
- Transportar binarios por la cola: los mensajes solo llevan ids de trabajo y referencias a artefactos.

## Justificación

- Sirve a la vez como cola de trabajo en la fase 1 y como bus interoperable en la fase 2: AMQP es un protocolo estándar con clientes en todos los lenguajes, y admite enrutamiento pub/sub (fanout y topic).
- DLQ nativa mediante dead letter exchanges; desde RabbitMQ 4.0 las quorum queues aplican un delivery-limit de 20 por defecto, que evita reentregas infinitas de mensajes venenosos.
- Ack manual y prefetch limitado, coherentes con la estrategia de mitigación de errores de la evaluación.
- Consola de gestión incluida, útil para demostrar el comportamiento ante fallos.

## Alternativas consideradas

- BullMQ + Redis propio: reintentos con backoff nativos e integración oficial con NestJS, pero formato propio poco interoperable y orientado a colas de trabajo; en la fase 2 probablemente obligaría a añadir otro broker.
- pg-boss: reutiliza PostgreSQL y permite encolar en la misma transacción que el trabajo, pero es limitado fuera de Node y no resuelve la fase 2.
- Kafka / NATS JetStream: interoperables, pero de complejidad desproporcionada para el capstone.

## Consecuencias

Positivas:

- Un solo broker para las dos fases del capstone.
- Contratos de mensajes independientes del lenguaje de cada servicio.
- Mecanismos de fiabilidad (persistencia, confirmaciones, DLX) provistos por el broker.

Compromisos:

- Un contenedor de infraestructura adicional que operar en desarrollo y despliegue.
- Publicar en RabbitMQ no es transaccional con PostgreSQL: se requiere el patrón transactional outbox para no perder ni duplicar publicaciones.
- Los reintentos con backoff no son nativos: deben construirse con colas de espera con TTL que devuelven el mensaje a la cola principal, o con el delivery-limit de las quorum queues.
- La cola principal configura `ocr.jobs.dlx` para enrutar a la DLQ los mensajes rechazados sin reencolado y los que superen el límite de reentregas.

## Topología validada

| Elemento | Configuración |
| --- | --- |
| `ocr.jobs` | Exchange `direct` durable. Enruta `ocr.job.queued.v1` a `ocr.jobs.queue`. |
| `ocr.jobs.queue` | Quorum queue durable. Recibe mensajes persistentes. El consumidor usa `prefetch=1` y ACK/NACK manual. Su DLX es `ocr.jobs.dlx`. |
| `ocr.jobs.retry.queue` | Quorum queue durable con TTL de 5000 ms en el PoC. Al expirar, devuelve el trabajo a `ocr.jobs` con la routing key `ocr.job.queued.v1`. |
| `ocr.jobs.dlx` | Exchange `direct` durable. Enruta `ocr.jobs.failed` a `ocr.jobs.dlq`. |
| `ocr.jobs.dlq` | Quorum queue durable para trabajos con error permanente o que agotan sus intentos. |
| `ocr.events` | Exchange `topic` durable. En el PoC, `ocr.completed.v1` se enruta a `search.ocr.completed.poc.queue`, que simula al futuro consumidor de Search. |

Un trabajo tiene hasta dos intentos en el PoC. Si el primer fallo es temporal, el worker publica el mensaje en la cola TTL con `x-attempt: 2` y confirma el original después de que RabbitMQ confirme esa publicación. Si el segundo intento falla, o si el error es permanente, el worker emite un NACK sin reencolado y RabbitMQ lo enruta a la DLQ.

## Contratos JSON v1

Los dos mensajes tienen cinco campos obligatorios. `job_id`, `artifact_ref`, `external_reference` y `correlation_id` son cadenas. `options` es un objeto JSON. El contenido binario se almacena fuera del mensaje.

### JobQueued

Routing key `ocr.job.queued.v1`. El header `x-attempt` empieza en `1` y pasa a `2` al publicar el reintento. `artifact_ref` identifica el documento de entrada.

```json
{
  "job_id": "job-spike-001",
  "artifact_ref": "documents/sample.pdf",
  "options": {},
  "external_reference": "paperless-demo-001",
  "correlation_id": "spike-001"
}
```

### OcrCompleted

Routing key `ocr.completed.v1`, propiedad AMQP `type=OcrCompleted` y header `x-schema-version: 1`. `artifact_ref` identifica el PDF de salida.

```json
{
  "job_id": "job-spike-001",
  "artifact_ref": "results/job-spike-001.pdf",
  "options": {},
  "external_reference": "paperless-demo-001",
  "correlation_id": "spike-001"
}
```

## Aspectos pendientes / Fuera de alcance

- Definir la versión de RabbitMQ, el despliegue y las credenciales para los entornos del proyecto. El PoC se validó con RabbitMQ 4.4.0.
- Integrar el consumidor real de Search en la Fase 2. El spike validó el enrutamiento con una cola de prueba.

## Referencias

- [Evaluación de tecnologías pendientes](../evaluacion-tecnologias-pendientes.md) — secciones 3 y 4, comparación de brokers y mitigación de errores.
- [ADR-0002: PostgreSQL como base de datos del servicio de OCR](0002-postgresql.md) — base para el outbox y el estado de los trabajos.
- [Diagrama de la fase 2](../diagrams/historicos/phase-2.png) — cola entre los pools de OCR y búsqueda.
- [RabbitMQ quorum queues](https://www.rabbitmq.com/docs/quorum-queues) y [dead letter exchanges](https://www.rabbitmq.com/docs/dlx).
