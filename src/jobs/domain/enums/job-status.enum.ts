export enum JobStatus {
  Pending = 'PENDING',
  Queued = 'QUEUED',
  Processing = 'PROCESSING',
  Succeeded = 'SUCCEEDED',
  Failed = 'FAILED',
  DeadLettered = 'DEAD_LETTERED',
}
