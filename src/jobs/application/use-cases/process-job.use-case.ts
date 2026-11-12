import type { JobStatus } from '../../domain/enums/job-status.enum';
import { JobStatus as JobStatusValues } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import type { ArtifactStorage } from '../../domain/ports/artifact-storage.port';
import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type { JobRepository } from '../../domain/ports/job-repository.port';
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
  | 'dead_lettered';

export interface ProcessJobCommand {
  jobId: string;
  attempt: number;
}

export interface ProcessJobResult {
  jobId: string;
  status: JobStatus;
  outcome: ProcessJobOutcome;
  resultRef: string | null;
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
    private readonly jobPublisher: JobPublisher,
  ) {}

  async execute(command: ProcessJobCommand): Promise<ProcessJobResult> {
    const jobId = command.jobId.trim();

    if (jobId.length === 0) {
      throw new Error('ProcessJobCommand jobId must not be empty');
    }

    if (!Number.isInteger(command.attempt) || command.attempt < 1) {
      throw new Error('ProcessJobCommand attempt must be a positive integer');
    }

    const job = await this.jobRepository.findById(jobId);

    if (job === null) {
      throw new JobNotFoundError(jobId);
    }

    if (job.status === JobStatusValues.Succeeded) {
      await this.jobPublisher.publishOcrCompleted(toOcrCompletedMessage(job));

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

    if (job.artifactRef === null || job.artifactRef.trim().length === 0) {
      job.markFailedPermanently(
        OcrErrorCode.InvalidRequest,
        'OcrJob artifactRef is required to process the job',
      );
      await this.jobRepository.save(job);

      return {
        jobId: job.id,
        status: job.status,
        outcome: 'failed',
        resultRef: null,
      };
    }

    try {
      const document = await this.artifactStorage.get(job.artifactRef);
      const engineResult = await this.ocrEngine.recognize({
        document,
        options: job.options,
      });
      const resultRef = await this.artifactStorage.put(
        engineResult.searchablePdf,
        'application/pdf',
      );

      job.markSucceeded({
        resultRef,
        text: engineResult.text,
        pageCount: engineResult.pageCount,
        warnings: engineResult.warnings,
      });
      await this.jobRepository.save(job);
    } catch (error) {
      const failure = toProcessingFailure(error);

      if (failure.permanent) {
        job.markFailedPermanently(failure.code, failure.message);
        await this.jobRepository.save(job);

        return {
          jobId: job.id,
          status: job.status,
          outcome: 'failed',
          resultRef: null,
        };
      }

      job.markTransientFailure(failure.code, failure.message);
      await this.jobRepository.save(job);

      if (job.status === JobStatusValues.Queued) {
        await this.jobPublisher.publishJobRetry(
          toJobQueuedMessage(job),
          command.attempt + 1,
        );

        return {
          jobId: job.id,
          status: job.status,
          outcome: 'retry',
          resultRef: null,
        };
      }

      return {
        jobId: job.id,
        status: job.status,
        outcome: 'dead_lettered',
        resultRef: null,
      };
    }

    await this.jobPublisher.publishOcrCompleted(toOcrCompletedMessage(job));

    return {
      jobId: job.id,
      status: job.status,
      outcome: 'succeeded',
      resultRef: job.resultRef,
    };
  }
}
