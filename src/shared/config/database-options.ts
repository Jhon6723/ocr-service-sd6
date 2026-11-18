import type { DataSourceOptions } from 'typeorm';
import { OcrJobEntity } from '../../jobs/infrastructure/persistence/postgres/entities/ocr-job.entity';
import { OutboxMessageEntity } from '../../jobs/infrastructure/persistence/postgres/entities/outbox-message.entity';
import { ProcessedMessageEntity } from '../../jobs/infrastructure/persistence/postgres/entities/processed-message.entity';

export const DATABASE_ENTITIES = [
  OcrJobEntity,
  OutboxMessageEntity,
  ProcessedMessageEntity,
];

export function buildDataSourceOptions(databaseUrl: string): DataSourceOptions {
  return {
    type: 'postgres',
    url: databaseUrl,
    entities: DATABASE_ENTITIES,
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
  };
}
