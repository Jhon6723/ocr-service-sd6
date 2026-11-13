import type { JobStatus } from '../../domain/enums/job-status.enum';

export class JobNotProcessableError extends Error {
  constructor(
    readonly jobId: string,
    readonly status: JobStatus,
  ) {
    super(`OcrJob cannot be processed while it is ${status}: ${jobId}`);
    this.name = 'JobNotProcessableError';
  }
}
