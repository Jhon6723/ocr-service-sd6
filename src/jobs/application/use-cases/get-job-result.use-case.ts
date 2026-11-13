import type { JobStatus } from '../../domain/enums/job-status.enum';
import { JobStatus as JobStatusValues } from '../../domain/enums/job-status.enum';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { JobNotFoundError } from '../errors/job-not-found.error';
import { JobResultNotReadyError } from '../errors/job-result-not-ready.error';

export interface GetJobResultQuery {
  jobId: string;
}

export interface GetJobResultResult {
  jobId: string;
  status: JobStatus;
  resultRef: string;
  text: string;
  pageCount: number;
  warnings: readonly string[];
}

export class GetJobResultUseCase {
  constructor(private readonly jobRepository: JobRepository) {}

  async execute(query: GetJobResultQuery): Promise<GetJobResultResult> {
    const jobId = query.jobId.trim();

    if (jobId.length === 0) {
      throw new Error('GetJobResultQuery jobId must not be empty');
    }

    const job = await this.jobRepository.findById(jobId);

    if (job === null) {
      throw new JobNotFoundError(jobId);
    }

    if (job.status !== JobStatusValues.Succeeded || job.result === null) {
      throw new JobResultNotReadyError(job.id, job.status);
    }

    return {
      jobId: job.id,
      status: job.status,
      resultRef: job.result.resultRef,
      text: job.result.text,
      pageCount: job.result.pageCount,
      warnings: [...job.result.warnings],
    };
  }
}
