# PoC de RabbitMQ para OCR

Spike del [ADR-0006](../../docs/adr/0006-rabbitmq.md). Entorno validado con Node.js 20.19.3, npm 10.8.2 y RabbitMQ 4.4.0.

## Preparación

Ejecutar los comandos desde `pocs\rabbitmq-poc` en CMD de Windows. Crear el contenedor y el vhost una vez. Si ya existen, reutilizarlos.

```cmd
npm ci
docker run -d --name ocr-rabbitmq-spike -p 127.0.0.1:5672:5672 -p 127.0.0.1:15672:15672 rabbitmq:4.4.0-management
```

Cuando RabbitMQ esté listo, comprobar el estado y la versión.

```cmd
docker exec ocr-rabbitmq-spike rabbitmq-diagnostics -q ping
docker exec ocr-rabbitmq-spike rabbitmq-diagnostics -q server_version
```

Salida observada:

```text
Ping succeeded
4.4.0
```

Crear el vhost para las pruebas de la topología definitiva.

```cmd
docker exec ocr-rabbitmq-spike rabbitmqctl add_vhost ocr-spike
docker exec ocr-rabbitmq-spike rabbitmqctl set_permissions -p ocr-spike guest ".*" ".*" ".*"
```

## Comparativa

| Integración | Evidencia |
| --- | --- |
| Transporter RMQ de `@nestjs/microservices` | Consumo de una quorum queue, ACK/NACK manual y reentrega después de terminar el worker antes del ACK. Las pruebas de TTL, DLQ y eventos combinaron el transporter con acceso directo a AMQP. |
| `amqplib` + `amqp-connection-manager` | Declaración explícita de exchanges, bindings y quorum queues. Se probaron `prefetch=1`, confirmación de publicación, ACK/NACK manual, header de intento, reintento con TTL, DLX/DLQ y enrutamiento de `OcrCompleted` a una cola de prueba de Search. |

Se eligió `amqplib` + `amqp-connection-manager` porque permitió declarar y probar la topología completa con la misma integración. La decisión y los contratos JSON v1 están en el [ADR-0006](../../docs/adr/0006-rabbitmq.md).

## Pruebas y evidencia de ejecución

### 1. Reentrega tras cierre forzado del worker de NestJS

```cmd
set "SPIKE_MODE=crash"
set "SPIKE_SKIP_PUBLISH="
npm run start
```

Cuando aparezca `Trabajo recibido, pendiente de ACK`, ejecutar el siguiente comando desde otra ventana de CMD. Sustituir `PID_DEL_WORKER` por el PID que muestra el log de NestJS.

```cmd
taskkill /PID PID_DEL_WORKER /F
```

En la primera ventana, reiniciar el worker con la publicación automática desactivada.

```cmd
set "SPIKE_SKIP_PUBLISH=1"
npm run start
```

Fragmentos observados en el primer arranque, el cierre forzado y el segundo arranque:

```text
Prueba de caída: job-spike-001, redelivered=false
Trabajo recibido, pendiente de ACK
Correcto: se terminó el proceso con PID 3972.

Prueba de caída: job-spike-001, redelivered=true
ACK tras recuperar el trabajo: job-spike-001
```

Detener el worker con `Ctrl+C` antes de continuar.

### 2. NACK y reentrega inmediata con AMQP directo

```cmd
set "SPIKE_SKIP_PUBLISH="
set "SPIKE_MODE="
node amqp-direct.cjs
```

Salida observada:

```text
Exchange, cola y consumidor listos
job-direct-1794420556013 redelivered=false x-attempt=1
NACK con reencolado
job-direct-1794420556013 redelivered=true x-attempt=1
ACK tras reentrega
```

RabbitMQ volvió a entregar el mismo mensaje y el header `x-attempt` conservó el valor `1`.

### 3. Fallo temporal con reintento por TTL y envío a DLQ

```cmd
set "SPIKE_MODE="
node amqp-topology.cjs
```

Salida observada en el vhost `ocr-spike`:

```text
Exchange, cola y consumidor listos
2026-11-11T18:22:08.553Z job-direct-1794421328401 intento=1
Reintento confirmado en la cola TTL
2026-11-11T18:22:15.915Z job-direct-1794421328401 intento=2
NACK sin reencolado. RabbitMQ aplica el DLX
```

La cola de reintento tenía un TTL configurado de `5000 ms`. En esta corrida transcurrieron `7.362 s` entre los logs de ambos intentos.

### 4. Error permanente

```cmd
set "SPIKE_MODE=permanent"
node amqp-topology.cjs
```

Salida observada:

```text
Exchange, cola y consumidor listos
2026-11-11T18:22:25.923Z job-direct-1794421345865 intento=1
Error permanente: job-direct-1794421345865 enviado al DLX
```

El worker emitió un NACK sin reencolado en el primer intento y RabbitMQ enrutó el trabajo a la DLQ.

### 5. Publicación de OcrCompleted

```cmd
set "SPIKE_MODE=completed"
node amqp-topology.cjs
set "SPIKE_MODE="
```

Salida observada:

```text
Exchange, cola y consumidor listos
2026-11-11T18:25:07.745Z job-direct-1794421507608 intento=1
OcrCompleted publicado: job-direct-1794421507608 en ocr.events
```

El evento se publicó con la routing key `ocr.completed.v1`. La cola `search.ocr.completed.poc.queue` simula la suscripción del futuro servicio de búsqueda.

### 6. Estado final de las colas

Después de ejecutar una vez los tres escenarios de `amqp-topology.cjs` en un vhost de prueba limpio, consultar las colas.

```cmd
docker exec ocr-rabbitmq-spike rabbitmqctl list_queues -p ocr-spike name type messages_ready messages_unacknowledged
```

Salida observada:

```text
name                            type    messages_ready  messages_unacknowledged
ocr.jobs.retry.queue            quorum  0               0
ocr.jobs.queue                  quorum  0               0
search.ocr.completed.poc.queue  quorum  1               0
ocr.jobs.dlq                    quorum  2               0
```

La DLQ contiene los dos trabajos fallidos, uno temporal que agotó sus intentos y uno permanente. La cola de prueba de Search contiene el evento del caso exitoso. Los contadores de ambas colas se acumulan si se repiten las pruebas.
