const { connect } = require('amqp-connection-manager');

async function main() {
  const connection = connect(['amqp://guest:guest@127.0.0.1:5672']);
  const exchange = 'ocr.jobs.direct-retry-v2';
const queue = 'ocr.jobs.direct-retry-v2.queue';
const retryQueue = 'ocr.jobs.direct-retry-v2.retry.queue';
const dlx = 'ocr.jobs.direct-retry-v2.dlx';
const dlq = 'ocr.jobs.direct-retry-v2.dlq';
  const failureKey = 'ocr.jobs.failed';
  const routingKey = 'ocr.job.queued.v1';
  const job = {
    job_id: `job-direct-${Date.now()}`,
    artifact_ref: 'documents/sample.pdf',
    options: {},
    external_reference: 'paperless-demo-001',
    correlation_id: 'spike-direct-001',
  };

  try {
    const publisher = connection.createChannel({ confirm: true });
    const consumer = connection.createChannel();

    publisher.on('error', (error) => {
      console.error('Error del canal productor:', error.message);
    });
    consumer.on('error', (error) => {
      console.error('Error del canal consumidor:', error.message);
    });

    let resolveReceived;
    let rejectReceived;
    const received = new Promise((resolve, reject) => {
      resolveReceived = resolve;
      rejectReceived = reject;
    });

    const timeout = setTimeout(() => {
      rejectReceived(new Error('No se recibió la reentrega en 15 segundos'));
    }, 15000);

    try {
      await Promise.all([
        received,
        (async () => {
          await consumer.addSetup(async (channel) => {
            await channel.assertExchange(exchange, 'direct', { durable: true });
            await channel.assertExchange(dlx, 'direct', { durable: true });

            await channel.assertQueue(dlq, {
              durable: true,
              arguments: { 'x-queue-type': 'quorum' },
            });
            await channel.bindQueue(dlq, dlx, failureKey);

            await channel.assertQueue(queue, {
              durable: true,
              arguments: {
                'x-queue-type': 'quorum',
                'x-dead-letter-exchange': dlx,
                'x-dead-letter-routing-key': failureKey,
              },
            });
            await channel.bindQueue(queue, exchange, routingKey);

            await channel.assertQueue(retryQueue, {
              durable: true,
              arguments: {
                'x-queue-type': 'quorum',
                'x-message-ttl': 5000,
                'x-dead-letter-exchange': exchange,
                'x-dead-letter-routing-key': routingKey,
              },
            });

            await channel.prefetch(1);

            await channel.consume(
            queue,
            async (message) => {
              if (!message) return;

              try {
                const data = JSON.parse(message.content.toString());
                const attempt = message.properties.headers['x-attempt'];

                console.log(
                  `${new Date().toISOString()} ${data.job_id} intento=${attempt}`,
                );

                if (attempt === 1) {
                  await publisher.sendToQueue(retryQueue, message.content, {
                    contentType: 'application/json',
                    persistent: true,
                    headers: { 'x-attempt': 2 },
                    timeout: 5000,
                  });

                  channel.ack(message);
                  console.log('Reintento confirmado en la cola TTL');
                  return;
                }

                channel.nack(message, false, false);
                await channel.checkQueue(queue);
                console.log('NACK sin reencolado. RabbitMQ aplica el DLX');

                if (data.job_id === job.job_id) resolveReceived();
              } catch (error) {
                rejectReceived(error);
              }
            },
            { noAck: false },
          );
          });

          await consumer.waitForConnect();
          console.log('Exchange, cola y consumidor listos');

          await publisher.publish(exchange, routingKey, Buffer.from(JSON.stringify(job)), {
            contentType: 'application/json',
            persistent: true,
            headers: { 'x-attempt': 1 },
            timeout: 5000,
          });
        })(),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    await connection.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
