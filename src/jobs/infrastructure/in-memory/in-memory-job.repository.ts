import { randomUUID } from 'node:crypto';
import type { OcrJob } from '../../domain/entities/ocr-job';
import type {
  JobRepository,
  OutboxEvent,
  ProcessCommit,
} from '../../domain/ports/job-repository.port';

interface InMemoryOutboxMessage {
  id: string;
  aggregateId: string;
  eventType: OutboxEvent['eventType'];
  payload: OutboxEvent['payload'];
  status: 'PENDING';
  attempts: number;
  createdAt: Date;
}

export class InMemoryJobRepository implements JobRepository {
  private readonly jobs = new Map<string, OcrJob>();
  private readonly processed = new Set<string>();
  readonly outbox: InMemoryOutboxMessage[] = [];

  async findById(id: string): Promise<OcrJob | null> {
    return this.jobs.get(id) ?? null;
  }

  async save(job: OcrJob): Promise<void> {
    this.jobs.set(job.id, job);
  }

  async createWithOutbox(job: OcrJob, outbox: OutboxEvent): Promise<void> {
    this.jobs.set(job.id, job);
    this.appendOutbox(job, outbox);
  }

  async isProcessed(messageId: string): Promise<boolean> {
    return this.processed.has(messageId);
  }

  async commitProcessed(commit: ProcessCommit): Promise<'applied' | 'duplicate'> {
    if (this.processed.has(commit.messageId)) {
      return 'duplicate';
    }

    this.processed.add(commit.messageId);
    this.jobs.set(commit.job.id, commit.job);

    if (commit.outbox !== null) {
      this.appendOutbox(commit.job, commit.outbox);
    }

    return 'applied';
  }

  private appendOutbox(job: OcrJob, outbox: OutboxEvent): void {
    this.outbox.push({
      id: randomUUID(),
      aggregateId: job.id,
      eventType: outbox.eventType,
      payload: outbox.payload,
      status: 'PENDING',
      attempts: 0,
      createdAt: new Date(),
    });
  }
}
