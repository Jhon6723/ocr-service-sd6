import { randomUUID } from 'node:crypto';
import * as amqp from 'amqplib';
import { DataSource } from 'typeorm';
import {
  toJobQueuedMessage,
} from '../../src/jobs/application/mappers/job-message.mapper';
import { OutboxRelay } from '../../src/jobs/application/services/outbox-relay';
import { ProcessJobUseCase } from '../../src/jobs/application/use-cases/process-job.use-case';
import { OcrJob } from '../../src/jobs/domain/entities/ocr-job';
import type { ArtifactStorage } from '../../src/jobs/domain/ports/artifact-storage.port';
import type { OcrEngine } from '../../src/jobs/domain/ports/ocr-engine.port';
import { AMQP_TOPOLOGY, declareTopology } from '../../src/jobs/infrastructure/amqp/amqp-topology';
import { AmqpJobPublisher } from '../../src/jobs/infrastructure/amqp/amqp-job.publisher';
import { AmqpTopologyInitializer } from '../../src/jobs/infrastructure/amqp/amqp-topology.initializer';
import { PostgresJobRepository } from '../../src/jobs/infrastructure/persistence/postgres/postgres-job.repository';
import { PostgresOutboxStore } from '../../src/jobs/infrastructure/persistence/postgres/postgres-outbox.store';
import { buildDataSourceOptions } from '../../src/shared/config/database-options';
import { AmqpConsumer } from '../../src/worker/amqp-consumer';

const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';
const rabbitMqUrl = process.env.RABBITMQ_URL?.trim() ?? '';
const describeIntegration =
  databaseUrl.length === 0 || rabbitMqUrl.length === 0
    ? describe.skip
    : describe;

const relayConfig = {
  pollIntervalMs: 60000,
  batchSize: 10,
  maxAttempts: 3,
};

class GatedConfirmChannel {
  readonly published: Promise<void>;
  private started!: () => void;
  private release: (() => void) | null = null;

  constructor(private readonly channel: amqp.ConfirmChannel) {
    this.published = new Promise<void>((resolve) => {
      this.started = resolve;
    });
  }

  publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: amqp.Options.Publish,
    callback: (error: unknown, ok: amqp.Replies.Empty) => void,
  ): boolean {
    return this.channel.publish(
      exchange,
      routingKey,
      content,
      options,
      (error, ok) => {
        this.release = () => callback(error, ok);
        this.started();
      },
    );
  }

  sendToQueue(
    queue: string,
    content: Buffer,
    options: amqp.Options.Publish,
    callback: (error: unknown, ok: amqp.Replies.Empty) => void,
  ): boolean {
    return this.channel.sendToQueue(queue, content, options, (error, ok) => {
      this.release = () => callback(error, ok);
      this.started();
    });
  }

  close(): Promise<void> {
    return this.channel.close();
  }

  releaseConfirmation(): void {
    if (this.release === null) {
      throw new Error('No broker confirmation is pending');
    }

    const release = this.release;
    this.release = null;
    release();
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withTimeout<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('operation timed out'));
    }, milliseconds);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function waitFor(
  condition: () => Promise<boolean>,
  milliseconds = 5000,
): Promise<void> {
  const deadline = Date.now() + milliseconds;

  while (Date.now() < deadline) {
    if (await condition()) {
      return;
    }

    await delay(25);
  }

  throw new Error('condition was not met before the timeout');
}

describeIntegration('AMQP relay and worker (integration)', () => {
  let dataSource: DataSource;
  let jobRepository: PostgresJobRepository;
  let store: PostgresOutboxStore;
  let connection: amqp.ChannelModel;
  let channel: amqp.Channel;

  beforeAll(async () => {
    dataSource = new DataSource(buildDataSourceOptions(databaseUrl));
    await dataSource.initialize();

    const [tables] = await dataSource.query(
      `SELECT
         to_regclass('public.ocr_job') AS ocr_job,
         to_regclass('public.outbox_message') AS outbox_message,
         to_regclass('public.processed_message') AS processed_message`,
    );

    if (
      tables.ocr_job === null ||
      tables.outbox_message === null ||
      tables.processed_message === null
    ) {
      throw new Error(
        'Integration tables are missing; run migration:run against DATABASE_URL first',
      );
    }

    jobRepository = new PostgresJobRepository(dataSource);
    store = new PostgresOutboxStore(dataSource);
    connection = await amqp.connect(rabbitMqUrl);
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE "processed_message", "outbox_message", "ocr_job" CASCADE',
    );
    await resetQueues();
    channel = await connection.createChannel();
  });

  afterEach(async () => {
    await channel.close().catch(() => undefined);
  });

  afterAll(async () => {
    await connection.close().catch(() => undefined);
    await dataSource.destroy();
  });

  async function resetQueues(): Promise<void> {
    for (const queue of [
      AMQP_TOPOLOGY.jobsQueue,
      AMQP_TOPOLOGY.retryQueue,
      AMQP_TOPOLOGY.deadLetterQueue,
    ]) {
      const resetChannel = await connection.createChannel();

      try {
        await resetChannel.deleteQueue(queue);
      } catch (error) {
        if ((error as { code?: number }).code !== 404) {
          throw error;
        }
      } finally {
        await resetChannel.close().catch(() => undefined);
      }
    }
  }

  async function createQueuedJob(
    artifactRef: string,
  ): Promise<{ jobId: string; outboxId: string }> {
    const job = OcrJob.create({
      id: randomUUID(),
      artifactRef,
      externalReference: null,
      correlationId: `correlation-${artifactRef}`,
    });
    job.markQueued();
    await jobRepository.createWithOutbox(job, {
      eventType: 'JobQueued',
      payload: toJobQueuedMessage(job),
    });

    const rows = await dataSource.query(
      `SELECT "id" FROM "outbox_message"
       WHERE "aggregate_id" = $1 AND "event_type" = 'JobQueued'`,
      [job.id],
    );

    return { jobId: job.id, outboxId: rows[0].id as string };
  }

  async function outboxRow(outboxId: string): Promise<{
    status: string;
    attempts: number;
    published_at: Date | null;
  }> {
    const rows = await dataSource.query(
      `SELECT "status", "attempts", "published_at"
       FROM "outbox_message" WHERE "id" = $1`,
      [outboxId],
    );

    return rows[0] as {
      status: string;
      attempts: number;
      published_at: Date | null;
    };
  }

  async function readMessage(
    queue: string,
    milliseconds = 3000,
  ): Promise<amqp.Message> {
    const deadline = Date.now() + milliseconds;

    while (Date.now() < deadline) {
      const message = await channel.get(queue, { noAck: false });

      if (message !== false) {
        return message;
      }

      await delay(25);
    }

    throw new Error(`No message arrived on ${queue}`);
  }

  it('marks PUBLISHED only after the real broker confirms', async () => {
    const { outboxId } = await createQueuedJob(
      'documents/amqp-confirm.pdf',
    );
    const publisherConnection = await amqp.connect(rabbitMqUrl);
    const publisherChannel = await publisherConnection.createConfirmChannel();
    await declareTopology(publisherChannel);
    const gatedChannel = new GatedConfirmChannel(publisherChannel);
    const publisher = new AmqpJobPublisher(
      gatedChannel as unknown as amqp.ConfirmChannel,
      publisherConnection,
    );

    try {
      const relay = new OutboxRelay(store, publisher, relayConfig);
      const run = relay.runOnce();

      await withTimeout(gatedChannel.published, 3000);
      expect(await outboxRow(outboxId)).toMatchObject({
        status: 'PENDING',
        attempts: 0,
        published_at: null,
      });

      const message = await readMessage(AMQP_TOPOLOGY.jobsQueue);
      expect(message.properties.messageId).toBe(outboxId);
      expect(message.properties.headers?.['x-attempt']).toBe(1);
      channel.ack(message);

      gatedChannel.releaseConfirmation();
      await run;

      expect(await outboxRow(outboxId)).toMatchObject({
        status: 'PUBLISHED',
        attempts: 0,
      });
    } finally {
      await publisher.onApplicationShutdown();
    }
  });

  it('publishes messageId and x-attempt to the canonical queue', async () => {
    const { outboxId } = await createQueuedJob(
      'documents/amqp-envelope.pdf',
    );
    const publisher = await AmqpJobPublisher.connect(rabbitMqUrl);
    const relay = new OutboxRelay(store, publisher, relayConfig);

    try {
      await relay.runOnce();

      const message = await readMessage(AMQP_TOPOLOGY.jobsQueue);
      const content = JSON.parse(message.content.toString()) as {
        job_id: string;
      };

      expect(message.properties.messageId).toBe(outboxId);
      expect(message.properties.headers?.['x-attempt']).toBe(1);
      expect(content.job_id).toBeTruthy();
      expect(await outboxRow(outboxId)).toMatchObject({
        status: 'PUBLISHED',
      });
      channel.ack(message);
    } finally {
      await publisher.onApplicationShutdown();
    }
  });

  it('redeclares the topology after a restart without manual changes', async () => {
    const firstPublisher = await AmqpJobPublisher.connect(rabbitMqUrl);
    await firstPublisher.onApplicationShutdown();

    const secondPublisher = await AmqpJobPublisher.connect(rabbitMqUrl);

    try {
      const jobsQueue = await channel.checkQueue(AMQP_TOPOLOGY.jobsQueue);
      const retryQueue = await channel.checkQueue(AMQP_TOPOLOGY.retryQueue);
      expect(jobsQueue.messageCount).toBe(0);
      expect(retryQueue.messageCount).toBe(0);

      const { outboxId } = await createQueuedJob(
        'documents/amqp-restart.pdf',
      );
      const relay = new OutboxRelay(store, secondPublisher, relayConfig);
      await relay.runOnce();

      const message = await readMessage(AMQP_TOPOLOGY.jobsQueue);
      expect(message.properties.messageId).toBe(outboxId);
      channel.ack(message);
    } finally {
      await secondPublisher.onApplicationShutdown();
    }
  });

  it(
    'routes attempt > 1 through the 5000 ms retry queue',
    async () => {
      const { jobId, outboxId } = await createQueuedJob(
        'documents/amqp-retry.pdf',
      );
      await dataSource.query(
        'UPDATE "ocr_job" SET "attempts" = 1 WHERE "id" = $1',
        [jobId],
      );
      const publisher = await AmqpJobPublisher.connect(rabbitMqUrl);
      const relay = new OutboxRelay(store, publisher, relayConfig);

      try {
        await relay.runOnce();

        const retryQueue = await channel.checkQueue(
          AMQP_TOPOLOGY.retryQueue,
        );
        expect(retryQueue.messageCount).toBe(1);
        expect(await outboxRow(outboxId)).toMatchObject({
          status: 'PUBLISHED',
        });

        const message = await readMessage(AMQP_TOPOLOGY.jobsQueue, 8000);
        expect(message.properties.messageId).toBe(outboxId);
        expect(message.properties.headers?.['x-attempt']).toBe(2);
        channel.ack(message);
      } finally {
        await publisher.onApplicationShutdown();
      }
    },
    15000,
  );

  it('increments attempts and leaves the row PENDING when publishing fails', async () => {
    const { outboxId } = await createQueuedJob(
      'documents/amqp-broker-down.pdf',
    );
    const publisher = await AmqpJobPublisher.connect(rabbitMqUrl);
    await publisher.onApplicationShutdown();
    const relay = new OutboxRelay(store, publisher, relayConfig);

    await expect(relay.runOnce()).resolves.toEqual({
      published: 0,
      failed: 1,
    });

    expect(await outboxRow(outboxId)).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      published_at: null,
    });
  });

  it('runs OCR once for duplicate messageIds and does not dead-letter them', async () => {
    const { jobId } = await createQueuedJob(
      'documents/amqp-duplicate.pdf',
    );
    const recognize = jest.fn().mockResolvedValue({
      text: 'synthetic text',
      searchablePdf: Buffer.from('synthetic pdf'),
      pageCount: 1,
      warnings: [],
    });
    const storage: ArtifactStorage = {
      get: jest.fn().mockResolvedValue(Buffer.from('synthetic source')),
      put: jest.fn().mockResolvedValue('results/amqp-duplicate.pdf'),
    };
    const engine = { recognize } as unknown as OcrEngine;
    const useCase = new ProcessJobUseCase(jobRepository, storage, engine);
    const consumerConnection = await amqp.connect(rabbitMqUrl);
    const consumerChannel = await consumerConnection.createChannel();
    const initializer = new AmqpTopologyInitializer(consumerChannel);
    const consumer = new AmqpConsumer(
      consumerChannel,
      useCase,
      initializer,
      consumerConnection,
    );
    const publisher = await AmqpJobPublisher.connect(rabbitMqUrl);
    const messageId = randomUUID();

    try {
      await consumer.onModuleInit();

      const job = await jobRepository.findById(jobId);

      if (job === null) {
        throw new Error('Job was not created');
      }

      const message = toJobQueuedMessage(job);
      await publisher.publishJobQueued(message, {
        messageId,
        attempt: 1,
      });
      await publisher.publishJobQueued(message, {
        messageId,
        attempt: 1,
      });

      await waitFor(async () => {
        const rows = await dataSource.query(
          `SELECT count(*)::int AS "count" FROM "processed_message"
           WHERE "message_id" = $1`,
          [messageId],
        );

        return rows[0].count === 1;
      });
      await waitFor(async () => {
        const queue = await channel.checkQueue(AMQP_TOPOLOGY.jobsQueue);
        return queue.messageCount === 0;
      });

      expect(recognize).toHaveBeenCalledTimes(1);
      const deadLetters = await channel.checkQueue(
        AMQP_TOPOLOGY.deadLetterQueue,
      );
      expect(deadLetters.messageCount).toBe(0);
    } finally {
      await consumer.onApplicationShutdown();
      await publisher.onApplicationShutdown();
    }
  });
});
