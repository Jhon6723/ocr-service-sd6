import type { Channel } from 'amqplib';

export const AMQP_TOPOLOGY = {
  jobsExchange: 'ocr.jobs',
  jobsQueue: 'ocr.jobs.queue',
  jobQueuedRoutingKey: 'ocr.job.queued.v1',
  retryQueue: 'ocr.jobs.retry.queue',
  retryTtlMs: 5000,
  deadLetterExchange: 'ocr.jobs.dlx',
  deadLetterQueue: 'ocr.jobs.dlq',
  deadLetterRoutingKey: 'ocr.jobs.failed',
  eventsExchange: 'ocr.events',
  completedRoutingKey: 'ocr.completed.v1',
} as const;

export async function declareTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(AMQP_TOPOLOGY.jobsExchange, 'direct', {
    durable: true,
  });
  await channel.assertExchange(AMQP_TOPOLOGY.deadLetterExchange, 'direct', {
    durable: true,
  });
  await channel.assertQueue(AMQP_TOPOLOGY.deadLetterQueue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });
  await channel.bindQueue(
    AMQP_TOPOLOGY.deadLetterQueue,
    AMQP_TOPOLOGY.deadLetterExchange,
    AMQP_TOPOLOGY.deadLetterRoutingKey,
  );
  await channel.assertQueue(AMQP_TOPOLOGY.jobsQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': AMQP_TOPOLOGY.deadLetterExchange,
      'x-dead-letter-routing-key': AMQP_TOPOLOGY.deadLetterRoutingKey,
    },
  });
  await channel.bindQueue(
    AMQP_TOPOLOGY.jobsQueue,
    AMQP_TOPOLOGY.jobsExchange,
    AMQP_TOPOLOGY.jobQueuedRoutingKey,
  );
  await channel.assertQueue(AMQP_TOPOLOGY.retryQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': AMQP_TOPOLOGY.retryTtlMs,
      'x-dead-letter-exchange': AMQP_TOPOLOGY.jobsExchange,
      'x-dead-letter-routing-key': AMQP_TOPOLOGY.jobQueuedRoutingKey,
    },
  });
  await channel.assertExchange(AMQP_TOPOLOGY.eventsExchange, 'topic', {
    durable: true,
  });
}
