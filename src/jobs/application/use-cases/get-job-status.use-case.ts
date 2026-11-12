import type { JobStatus } from '../../domain/enums/job-status.enum';
import type { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { JobNotFoundError } from '../errors/job-not-found.error';

export interface GetJobStatusQuery {
  jobId: string;
}

export interface GetJobStatusResult {
  jobId: string;
  status: JobStatus;
  attempts: number;
  errorCode: OcrErrorCode | null;
  createdAt: Date;
  updatedAt: Date;
}

export class GetJobStatusUseCase {
  constructor(private readonly jobRepository: JobRepository) {}

  async execute(query: GetJobStatusQuery): Promise<GetJobStatusResult> {
    const jobId = query.jobId.trim();

    if (jobId.length === 0) {
      throw new Error('GetJobStatusQuery jobId must not be empty');
    }

    const job = await this.jobRepository.findById(jobId);

    if (job === null) {
      throw new JobNotFoundError(jobId);
    }

    return {
      jobId: job.id,
      status: job.status,
      attempts: job.attempts,
      errorCode: job.errorCode,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }
}
