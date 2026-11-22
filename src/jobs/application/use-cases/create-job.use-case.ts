import { randomUUID } from 'node:crypto';
import type { JobStatus } from '../../domain/enums/job-status.enum';
import { OcrJob } from '../../domain/entities/ocr-job';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { toJobQueuedMessage } from '../mappers/job-message.mapper';

export interface CreateJobCommand {
  artifactRef: string;
  options?: Readonly<Record<string, unknown>>;
  metadata?: Readonly<Record<string, unknown>> | null;
  externalReference: string | null;
  correlationId?: string;
  maxAttempts?: number;
}

export interface CreateJobResult {
  jobId: string;
  status: JobStatus;
}

export type JobIdGenerator = () => string;

export class CreateJobUseCase {
  constructor(
    private readonly jobRepository: JobRepository,
    private readonly generateJobId: JobIdGenerator = randomUUID,
  ) {}

  async execute(command: CreateJobCommand): Promise<CreateJobResult> {
    const artifactRef = command.artifactRef.trim();

    if (artifactRef.length === 0) {
      throw new Error('CreateJobCommand artifactRef must not be empty');
    }

    const externalReference =
      command.externalReference === null ? null : command.externalReference.trim();

    if (externalReference !== null && externalReference.length === 0) {
      throw new Error('CreateJobCommand externalReference must not be empty');
    }

    const jobId = this.generateJobId();
    const correlationId = this.resolveCorrelationId(command.correlationId);
    const options = command.options ?? {};

    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new Error('CreateJobCommand options must be an object');
    }

    const metadata = command.metadata ?? null;

    if (
      metadata !== null &&
      (typeof metadata !== 'object' || Array.isArray(metadata))
    ) {
      throw new Error('CreateJobCommand metadata must be an object or null');
    }

    const job = OcrJob.create({
      id: jobId,
      artifactRef,
      options,
      metadata,
      externalReference,
      correlationId,
      maxAttempts: command.maxAttempts,
    });

    job.markQueued();
    await this.jobRepository.createWithOutbox(job, {
      eventType: 'JobQueued',
      payload: toJobQueuedMessage(job),
    });

    return {
      jobId: job.id,
      status: job.status,
    };
  }

  private resolveCorrelationId(correlationId: string | undefined): string {
    if (correlationId === undefined) {
      return this.generateJobId();
    }

    const trimmedCorrelationId = correlationId.trim();

    if (trimmedCorrelationId.length === 0) {
      throw new Error('CreateJobCommand correlationId must not be empty');
    }

    return trimmedCorrelationId;
  }
}
