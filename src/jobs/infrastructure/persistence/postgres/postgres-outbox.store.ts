import { In } from 'typeorm';
import type { DataSource } from 'typeorm';
import type { JobQueuedMessage } from '../../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../../domain/messages/ocr-completed.message';
import type {
  OutboxBatchResult,
  OutboxStore,
  PendingOutboxMessage,
  PublishPendingBatchOptions,
  PublishPendingMessage,
} from '../../../domain/ports/outbox-store.port';
import { OcrJobEntity } from './entities/ocr-job.entity';
import { OutboxMessageEntity } from './entities/outbox-message.entity';

const PENDING = 'PENDING';
const PUBLISHED = 'PUBLISHED';
const FAILED = 'FAILED';

export class PostgresOutboxStore implements OutboxStore {
  constructor(private readonly dataSource: DataSource) {}

  async publishPendingBatch(
    options: PublishPendingBatchOptions,
    publish: PublishPendingMessage,
  ): Promise<OutboxBatchResult> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager
        .createQueryBuilder(OutboxMessageEntity, 'outbox')
        .where('outbox.status = :status', { status: PENDING })
        .orderBy('outbox.createdAt', 'ASC')
        .limit(options.limit)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();

      if (rows.length === 0) {
        return { published: 0, failed: 0 };
      }

      const jobIds = [...new Set(rows.map((row) => row.aggregateId))];
      const jobs = await manager.getRepository(OcrJobEntity).find({
        where: { id: In(jobIds) },
        select: { id: true, attempts: true },
      });
      const jobAttempts = new Map(
        jobs.map((job) => [job.id, job.attempts] as const),
      );

      let published = 0;
      let failed = 0;

      for (const row of rows) {
        const message = toPendingOutboxMessage(
          row,
          jobAttempts.get(row.aggregateId) ?? 0,
        );

        try {
          await publish(message);
        } catch {
          const attempts = row.attempts + 1;
          const status = attempts >= options.maxAttempts ? FAILED : PENDING;

          await manager.update(
            OutboxMessageEntity,
            { id: row.id },
            { attempts, status },
          );
          failed += 1;
          break;
        }

        await manager.update(
          OutboxMessageEntity,
          { id: row.id },
          { status: PUBLISHED, publishedAt: new Date() },
        );
        published += 1;
      }

      return { published, failed };
    });
  }
}

function toPendingOutboxMessage(
  row: OutboxMessageEntity,
  jobAttempts: number,
): PendingOutboxMessage {
  if (row.eventType === 'JobQueued') {
    return {
      id: row.id,
      eventType: 'JobQueued',
      payload: row.payload as unknown as JobQueuedMessage,
      ...(row.traceContext ? { traceContext: row.traceContext } : {}),
      attempt: jobAttempts + 1,
    };
  }

  if (row.eventType === 'OcrCompleted') {
    return {
      id: row.id,
      eventType: 'OcrCompleted',
      payload: row.payload as unknown as OcrCompletedMessage,
      ...(row.traceContext ? { traceContext: row.traceContext } : {}),
    };
  }

  throw new Error(`Unsupported outbox_message event_type: ${row.eventType}`);
}
