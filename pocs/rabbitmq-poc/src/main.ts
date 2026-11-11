import { Controller, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ClientProxyFactory,
  Ctx,
  EventPattern,
  MicroserviceOptions,
  Payload,
  RmqContext,
  Transport,
} from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { connect } from 'amqp-connection-manager';

const rabbitmqOptions = {
  urls: ['amqp://guest:guest@127.0.0.1:5672'],
  queue: 'ocr.jobs.ttl-test.queue',
  queueOptions: {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': 'ocr.jobs.ttl-test.retry',
      'x-dead-letter-routing-key': 'retry',
    },
  },
};

@Controller()
class OcrWorkerController {
  @EventPattern('ocr.job.queued.v1')
  async handleJob(
    @Payload() job: { job_id: string },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const message = context.getMessage();

    if (process.env.SPIKE_MODE === 'completed') {
      const eventExchange = 'ocr.events';
      const routingKey = 'ocr.completed.v1';
      const searchQueue = 'search.ocr.completed.poc.queue';

      await channel.assertExchange(eventExchange, 'topic', { durable: true });
      await channel.assertQueue(searchQueue, {
        durable: true,
        arguments: { 'x-queue-type': 'quorum' },
      });
      await channel.bindQueue(searchQueue, eventExchange, routingKey);

      const completed = {
        job_id: job.job_id,
        artifact_ref: `results/${job.job_id}.pdf`,
        options: {},
        external_reference: 'paperless-demo-001',
        correlation_id: 'spike-001',
      };

      const connection = connect(rabbitmqOptions.urls);
      const publisher = connection.createChannel({ confirm: true });

      try {
        await publisher.publish(
          eventExchange,
          routingKey,
          Buffer.from(JSON.stringify(completed)),
          {
            contentType: 'application/json',
            persistent: true,
            type: 'OcrCompleted',
            headers: { 'x-schema-version': 1 },
            timeout: 5000,
          },
        );

        channel.ack(message);
        console.log(`OcrCompleted publicado: ${job.job_id} en ${eventExchange}`);
      } finally {
        await connection.close();
      }

      return;
    }

    if (process.env.SPIKE_MODE === 'crash') {
      console.log(
        `Prueba de caída: ${job.job_id}, redelivered=${message.fields.redelivered}`,
      );

      if (!message.fields.redelivered) {
        console.log('Trabajo recibido, pendiente de ACK');
        return;
      }

      channel.ack(message);
      console.log(`ACK tras recuperar el trabajo: ${job.job_id}`);
      return;
    }

    const deaths = message.properties.headers?.['x-death'] ?? [];

    const returnedFromRetry = deaths.some(
      (entry: { queue: string; reason: string }) =>
        entry.queue === 'ocr.jobs.ttl-test.retry.queue' &&
        entry.reason === 'expired',
    );

    if (returnedFromRetry) {
      const connection = connect(rabbitmqOptions.urls);
      const deadLetterPublisher = connection.createChannel({
        confirm: true,
        setup: async (setupChannel) => {
          await setupChannel.assertExchange('ocr.jobs.dlx', 'direct', {
            durable: true,
          });
          await setupChannel.assertQueue('ocr.jobs.dlq', {
            durable: true,
            arguments: { 'x-queue-type': 'quorum' },
          });
          await setupChannel.bindQueue(
            'ocr.jobs.dlq',
            'ocr.jobs.dlx',
            'ocr.jobs.failed',
          );
        },
      });

      try {
        await deadLetterPublisher.publish(
          'ocr.jobs.dlx',
          'ocr.jobs.failed',
          message.content,
          {
            persistent: true,
            headers: { 'x-attempts': 2 },
            timeout: 5000,
          },
        );

        channel.ack(message);
        console.log(`${new Date().toISOString()} DLQ confirmada: ${job.job_id}`);
      } catch (error) {
        console.error('Falló la publicación a la DLQ', error);
        channel.nack(message, false, true);
      } finally {
        await connection.close();
      }

      return;
    }

    await channel.assertExchange('ocr.jobs.ttl-test.retry', 'direct', {
      durable: true,
    });
    await channel.assertQueue('ocr.jobs.ttl-test.retry.queue', {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-message-ttl': 5000,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': 'ocr.jobs.ttl-test.queue',
      },
    });
    await channel.bindQueue(
      'ocr.jobs.ttl-test.retry.queue',
      'ocr.jobs.ttl-test.retry',
      'retry',
    );

    console.log(`${new Date().toISOString()} NACK hacia cola TTL: ${job.job_id}`);
    channel.nack(message, false, false);
  }
}

@Module({ controllers: [OcrWorkerController] })
class SpikeModule {}

async function bootstrap() {
  const worker = await NestFactory.createMicroservice<MicroserviceOptions>(
    SpikeModule,
    {
      transport: Transport.RMQ,
      options: {
        ...rabbitmqOptions,
        noAck: false,
        prefetchCount: 1,
      },
    },
  );

  await worker.listen();

  if (process.env.SPIKE_SKIP_PUBLISH === '1') return;

  const publisher = ClientProxyFactory.create({
    transport: Transport.RMQ,
    options: { ...rabbitmqOptions, persistent: true },
  });

  try {
    await lastValueFrom(
      publisher.emit('ocr.job.queued.v1', {
        job_id: 'job-spike-001',
        artifact_ref: 'documents/sample.pdf',
        options: {},
        external_reference: 'paperless-demo-001',
        correlation_id: 'spike-001',
      }),
    );
  } finally {
    await publisher.close();
  }
}

void bootstrap();
