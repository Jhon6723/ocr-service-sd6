import type {
  DataSource,
  EntityManager,
  QueryDeepPartialEntity,
} from 'typeorm';
import type {
  JobRepository,
  OutboxEvent,
  ProcessCommit,
} from '../../../domain/ports/job-repository.port';
import type { OcrJob } from '../../../domain/entities/ocr-job';
import { OcrJobEntity } from './entities/ocr-job.entity';
import { OutboxMessageEntity } from './entities/outbox-message.entity';
import { ProcessedMessageEntity } from './entities/processed-message.entity';
import {
  toOcrJob,
  toOcrJobPersistence,
} from './mappers/ocr-job.mapper';
import { apiJobTransitions } from '../../../../shared/observability/api-job-metrics';
import { context, propagation } from '@opentelemetry/api';

export class PostgresJobRepository implements JobRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findById(id: string): Promise<OcrJob | null> {
    const row = await this.dataSource
      .getRepository(OcrJobEntity)
      .findOneBy({ id });

    return row === null ? null : toOcrJob(row);
  }

  async save(job: OcrJob): Promise<void> {
    await this.dataSource
      .getRepository(OcrJobEntity)
      .save(toOcrJobPersistence(job));
  }

  async createWithOutbox(job: OcrJob, outbox: OutboxEvent): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.insert(
        OcrJobEntity,
        toOcrJobPersistence(job) as QueryDeepPartialEntity<OcrJobEntity>,
      );
      await this.insertOutbox(manager, job, outbox);
    });

    apiJobTransitions.inc({
      transition: 'queued',
      error_code: 'none',
    });
  }

  async isProcessed(messageId: string): Promise<boolean> {
    const count = await this.dataSource
      .getRepository(ProcessedMessageEntity)
      .countBy({ messageId });

    return count > 0;
  }

  async commitProcessed(
    commit: ProcessCommit,
  ): Promise<'applied' | 'duplicate'> {
    return this.dataSource.transaction(async (manager) => {
      const inserted = await manager.query(
        `INSERT INTO "processed_message" ("message_id", "job_id", "processed_at")
         VALUES ($1, $2, now())
         ON CONFLICT ("message_id") DO NOTHING
         RETURNING "message_id"`,
        [commit.messageId, commit.job.id],
      );

      if (inserted.length === 0) {
        return 'duplicate';
      }

      const update = await manager.update(
        OcrJobEntity,
        { id: commit.job.id },
        toOcrJobPersistence(commit.job) as QueryDeepPartialEntity<OcrJobEntity>,
      );

      if (update.affected === 0) {
        throw new Error(`OcrJob not found: ${commit.job.id}`);
      }

      if (commit.outbox !== null) {
        await this.insertOutbox(manager, commit.job, commit.outbox);
      }

      return 'applied';
    });
  }

  private async insertOutbox(
    manager: EntityManager,
    job: OcrJob,
    outbox: OutboxEvent,
  ): Promise<void> {
    const traceHeaders: Record<string, string> = {};
    propagation.inject(context.active(), traceHeaders);

    await manager.insert(OutboxMessageEntity, {
      aggregateId: job.id,
      eventType: outbox.eventType,
      payload: outbox.payload,
      traceContext: traceHeaders.traceparent
        ? {
            traceparent: traceHeaders.traceparent,
            ...(traceHeaders.tracestate
              ? { tracestate: traceHeaders.tracestate }
              : {}),
          }
        : null,
      status: 'PENDING',
      attempts: 0,
      createdAt: new Date(),
      publishedAt: null,
    } as unknown as QueryDeepPartialEntity<OutboxMessageEntity>);
  }
}
