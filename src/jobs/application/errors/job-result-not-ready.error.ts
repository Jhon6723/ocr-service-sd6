import type { JobStatus } from '../../domain/enums/job-status.enum';

export class JobResultNotReadyError extends Error {
  constructor(
    readonly jobId: string,
    readonly status: JobStatus,
  ) {
    super(`OcrJob result is not available while the job is ${status}: ${jobId}`);
    this.name = 'JobResultNotReadyError';
  }
}
