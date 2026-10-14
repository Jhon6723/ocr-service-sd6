# ADR-0006: RabbitMQ como broker de mensajería del servicio de OCR

- Estado: Aceptado
- Fecha de registro: 2026-10-13
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: cola de trabajos entre la API y los workers del servicio de OCR en la fase 1, y bus de mensajería entre servicios previsto en la fase 2

## Contexto

La API de OCR crea trabajos que deben procesar de forma asíncrona las réplicas del pool de workers, con entrega at-least-once, ack manual después de persistir el resultado, reintentos acotados y cola de mensajes muertos (DLQ). El diagrama de la fase 2 del PO añade una cola entre el pool de OCR y el pool de búsqueda, cuyo stack aún no está definido, por lo que el protocolo debería ser interoperable entre lenguajes.

La [evaluación de tecnologías](../evaluacion-tecnologias-pendientes.md) comparó RabbitMQ, BullMQ + Redis, pg-boss y Kafka / NATS JetStream.

## Decisión

Se acepta RabbitMQ como broker de mensajería del servicio de OCR, con quorum queues, mensajes persistentes y dead letter exchange (DLX) configurado en todas las colas.

Esta decisión no implica:

- Compartir el broker Redis/Valkey del legado ni interoperar con las tareas Celery del monolito.
- Elegir la librería de integración con NestJS (ver pendientes).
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
- Sin DLX configurado, los mensajes que superan el delivery-limit se descartan: la configuración de DLX es obligatoria en todas las colas.

## Aspectos pendientes / Fuera de alcance

- Librería de integración con NestJS: transporter RMQ de @nestjs/microservices, @golevelup/nestjs-rabbitmq o amqplib con amqp-connection-manager. Debe validarse en un spike que permita declarar exchanges, colas de reintento y DLX explícitamente.
- Topología concreta: exchanges, colas, routing keys, número máximo de intentos y tiempos de backoff.
- Contratos JSON versionados de los mensajes.
- Versión de RabbitMQ, despliegue en Docker Compose y credenciales.
- Uso del broker en la fase 2 entre OCR y búsqueda.

## Referencias

- [Evaluación de tecnologías pendientes](../evaluacion-tecnologias-pendientes.md) — secciones 3 y 4, comparación de brokers y mitigación de errores.
- [ADR-0002: PostgreSQL como base de datos del servicio de OCR](0002-postgresql.md) — base para el outbox y el estado de los trabajos.
- [Diagrama de la fase 2](../diagrams/phase-2.png) — cola entre los pools de OCR y búsqueda.
- [RabbitMQ quorum queues](https://www.rabbitmq.com/docs/quorum-queues) y [dead letter exchanges](https://www.rabbitmq.com/docs/dlx).
