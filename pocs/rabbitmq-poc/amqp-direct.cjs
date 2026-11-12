const { connect } = require('amqp-connection-manager');

async function main() {
  const connection = connect(['amqp://guest:guest@127.0.0.1:5672']);
  const exchange = 'ocr.jobs.direct-poc';
  const queue = 'ocr.jobs.direct-poc.queue';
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
            await channel.assertQueue(queue, {
              durable: true,
              arguments: { 'x-queue-type': 'quorum' },
            });
            await channel.bindQueue(queue, exchange, routingKey);
            await channel.prefetch(1);

            await channel.consume(queue, (message) => {
              if (!message) return;

              const data = JSON.parse(message.content.toString());
              const { redelivered } = message.fields;
              const attempt = message.properties.headers['x-attempt'];

              console.log(`${data.job_id} redelivered=${redelivered} x-attempt=${attempt}`);

              if (!redelivered) {
                channel.nack(message, false, true);
                console.log('NACK con reencolado');
                return;
              }

              channel.ack(message);
              console.log('ACK tras reentrega');
              if (data.job_id === job.job_id) resolveReceived();
            }, { noAck: false });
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
