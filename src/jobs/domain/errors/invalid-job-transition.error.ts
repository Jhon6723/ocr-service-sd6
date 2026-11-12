import { JobStatus } from '../enums/job-status.enum';

export class InvalidJobTransitionError extends Error {
  constructor(
    readonly currentStatus: JobStatus,
    readonly targetStatus: JobStatus,
    readonly method: string,
  ) {
    super(
      `Cannot transition OcrJob from ${currentStatus} to ${targetStatus} using ${method}()`,
    );
    this.name = 'InvalidJobTransitionError';
  }
}
