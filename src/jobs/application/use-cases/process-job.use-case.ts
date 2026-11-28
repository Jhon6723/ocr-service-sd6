import type { JobStatus } from '../../domain/enums/job-status.enum';
import { JobStatus as JobStatusValues } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import type { ArtifactStorage } from '../../domain/ports/artifact-storage.port';
import type {
  JobRepository,
  OutboxEvent,
} from '../../domain/ports/job-repository.port';
import type { OcrEngine } from '../../domain/ports/ocr-engine.port';
import { JobNotFoundError } from '../errors/job-not-found.error';
import { JobNotProcessableError } from '../errors/job-not-processable.error';
import {
  toJobQueuedMessage,
  toOcrCompletedMessage,
} from '../mappers/job-message.mapper';

export type ProcessJobOutcome =
  | 'succeeded'
  | 'already_succeeded'
  | 'retry'
  | 'failed'
  | 'dead_lettered'
  | 'duplicate';

export interface ProcessJobCommand {
  jobId: string;
  attempt: number;
  messageId: string;
}

export interface ProcessJobResult {
  jobId: string;
  status: JobStatus;
  outcome: ProcessJobOutcome;
  resultRef: string | null;
  errorCode?: OcrErrorCode;
}

interface ProcessingFailure {
  code: OcrErrorCode;
  message: string;
  permanent: boolean;
}

function toProcessingFailure(error: unknown): ProcessingFailure {
  if (error instanceof OcrEngineFailure) {
    return {
      code: error.code,
      message: error.message,
      permanent: !error.retryable,
    };
  }

  return {
    code: OcrErrorCode.Internal,
    message: error instanceof Error ? error.message : String(error),
    permanent: false,
  };
}

export class ProcessJobUseCase {
  constructor(
    private readonly jobRepository: JobRepository,
    private readonly artifactStorage: ArtifactStorage,
    private readonly ocrEngine: OcrEngine,
  ) {}

  async execute(command: ProcessJobCommand): Promise<ProcessJobResult> {
    const jobId = command.jobId.trim();

    if (jobId.length === 0) {
      throw new Error('ProcessJobCommand jobId must not be empty');
    }

    if (!Number.isInteger(command.attempt) || command.attempt < 1) {
      throw new Error('ProcessJobCommand attempt must be a positive integer');
    }

    const messageId = command.messageId.trim();

    if (messageId.length === 0) {
      throw new Error('ProcessJobCommand messageId must not be empty');
    }

    const job = await this.jobRepository.findById(jobId);

    if (job === null) {
      throw new JobNotFoundError(jobId);
    }

    if (await this.jobRepository.isProcessed(messageId)) {
      return this.toDuplicateResult(job);
    }

    if (job.status === JobStatusValues.Succeeded) {
      const commitResult = await this.jobRepository.commitProcessed({
        job,
        messageId,
        outbox: {
          eventType: 'OcrCompleted',
          payload: toOcrCompletedMessage(job),
        },
      });

      if (commitResult === 'duplicate') {
        return this.toDuplicateResult(await this.currentJobOr(job));
      }

      return {
        jobId: job.id,
        status: job.status,
        outcome: 'already_succeeded',
        resultRef: job.resultRef,
      };
    }

    if (job.status !== JobStatusValues.Queued) {
      throw new JobNotProcessableError(job.id, job.status);
    }

    job.markProcessing();

    let outcome: ProcessJobOutcome;
    let outbox: OutboxEvent | null = null;
    let errorCode: OcrErrorCode | undefined;

    if (job.artifactRef === null || job.artifactRef.trim().length === 0) {
      job.markFailedPermanently(
        OcrErrorCode.InvalidRequest,
        'OcrJob artifactRef is required to process the job',
      );
      outcome = 'failed';
    } else {
      try {
        const document = await this.artifactStorage.get(job.artifactRef);
        const engineResult = await this.ocrEngine.recognize({
          document,
          options: job.options,
        });
        const resultRef = await this.artifactStorage.put(
          engineResult.searchablePdf,
          'application/pdf',
          `outputs/${job.id}/archive.pdf`,
        );

        job.markSucceeded({
          resultRef,
          text: engineResult.text,
          pageCount: engineResult.pageCount,
          warnings: engineResult.warnings,
        });
        outcome = 'succeeded';
        outbox = {
          eventType: 'OcrCompleted',
          payload: toOcrCompletedMessage(job),
        };
      } catch (error) {
        const failure = toProcessingFailure(error);

        errorCode = failure.code;

        if (failure.permanent) {
          job.markFailedPermanently(failure.code, failure.message);
          outcome = 'failed';
        } else {
          job.markTransientFailure(failure.code, failure.message);

          if (job.status === JobStatusValues.Queued) {
            outcome = 'retry';
            outbox = {
              eventType: 'JobQueued',
              payload: toJobQueuedMessage(job),
            };
          } else {
            outcome = 'dead_lettered';
          }
        }
      }
    }

    const commitResult = await this.jobRepository.commitProcessed({
      job,
      messageId,
      outbox,
    });

    if (commitResult === 'duplicate') {
      return this.toDuplicateResult(await this.currentJobOr(job));
    }

    return {
      jobId: job.id,
      status: job.status,
      outcome,
      resultRef: job.resultRef,
      ...(errorCode !== undefined ? { errorCode } : {}),
    };
  }

  private toDuplicateResult(job: {
    id: string;
    status: JobStatus;
    resultRef: string | null;
  }): ProcessJobResult {
    return {
      jobId: job.id,
      status: job.status,
      outcome: 'duplicate',
      resultRef: job.resultRef,
    };
  }

  private async currentJobOr(fallback: {
    id: string;
    status: JobStatus;
    resultRef: string | null;
  }): Promise<{ id: string; status: JobStatus; resultRef: string | null }> {
    return (
      (await this.jobRepository.findById(fallback.id)) ?? fallback
    );
  }
}
