import { Module } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { OutboxRelay } from '../jobs/application/services/outbox-relay';
import type { JobPublisher } from '../jobs/domain/ports/job-publisher.port';
import { OUTBOX_STORE } from '../jobs/domain/ports/outbox-store.port';
import type { OutboxStore } from '../jobs/domain/ports/outbox-store.port';
import { AmqpJobPublisher } from '../jobs/infrastructure/amqp/amqp-job.publisher';
import { PostgresOutboxStore } from '../jobs/infrastructure/persistence/postgres/postgres-outbox.store';
import { JobsModule } from '../jobs/jobs.module';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';
import { validateOutboxRelayConfig } from '../shared/config/outbox-relay.config';
import { JsonLogger } from '../shared/logging/json.logger';

export const OUTBOX_RELAY_PUBLISHER = Symbol('OUTBOX_RELAY_PUBLISHER');

@Module({
  imports: [JobsModule],
  providers: [
    {
      provide: OUTBOX_STORE,
      useFactory: (dataSource?: DataSource): OutboxStore => {
        if (!dataSource) {
          throw new Error('DATABASE_URL is required to run the outbox relay');
        }

        return new PostgresOutboxStore(dataSource);
      },
      inject: [{ token: getDataSourceToken(), optional: true }],
    },
    {
      provide: OUTBOX_RELAY_PUBLISHER,
      useFactory: async (): Promise<JobPublisher> => {
        const config = validateRabbitMqConfig();
        const logger = new JsonLogger('ocr-relay');

        return AmqpJobPublisher.connect(
          config.url,
          config.publishTimeoutMs,
          {
            ...config.connectRetry,
            onRetry: (attempt, maxAttempts, delayMs, error) => {
              const reason =
                error instanceof Error ? error.message : String(error);
              logger.warn(
                `RabbitMQ connection attempt ${attempt}/${maxAttempts} failed (${reason}); retrying in ${delayMs}ms`,
                'AmqpJobPublisher',
              );
            },
          },
          (warning) => logger.warn(warning, 'AmqpJobPublisher'),
        );
      },
    },
    {
      provide: OutboxRelay,
      useFactory: (
        store: OutboxStore,
        publisher: JobPublisher,
      ): OutboxRelay =>
        new OutboxRelay(
          store,
          publisher,
          validateOutboxRelayConfig(),
          new JsonLogger('ocr-relay'),
        ),
      inject: [OUTBOX_STORE, OUTBOX_RELAY_PUBLISHER],
    },
  ],
  exports: [OutboxRelay],
})
export class RelayModule {}
