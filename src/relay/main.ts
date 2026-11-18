import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { OutboxRelay } from '../jobs/application/services/outbox-relay';
import { validateOutboxRelayConfig } from '../shared/config/outbox-relay.config';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';
import { RelayModule } from './relay.module';

async function bootstrap(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error('DATABASE_URL is required to run the outbox relay');
    process.exitCode = 1;
    return;
  }

  validateOutboxRelayConfig();
  validateRabbitMqConfig();

  const app = await NestFactory.createApplicationContext(RelayModule);
  const relay = app.get(OutboxRelay);
  let shuttingDown = false;

  relay.start();

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;

    try {
      await relay.stop();
    } finally {
      await app.close();
    }
  };

  const handleSignal = (): void => {
    void shutdown().catch((error: unknown) => {
      console.error(
        error instanceof Error ? error.message : String(error),
      );
      process.exitCode = 1;
    });
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
