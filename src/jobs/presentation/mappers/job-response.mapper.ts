import { JobStatus } from '../../domain/enums/job-status.enum';
import type { CreateJobResult } from '../../application/use-cases/create-job.use-case';
import type { GetJobResultResult } from '../../application/use-cases/get-job-result.use-case';
import type { GetJobStatusResult } from '../../application/use-cases/get-job-status.use-case';
import type {
  CreateJobResponse,
  JobResultResponse,
  JobStatusResponse,
  PublicJobStatus,
} from '../dto/job-response.dto';

export function toPublicStatus(status: JobStatus): PublicJobStatus {
  switch (status) {
    case JobStatus.Pending:
      return 'PENDING';
    case JobStatus.Queued:
      return 'QUEUED';
    case JobStatus.Processing:
      return 'PROCESSING';
    case JobStatus.Succeeded:
      return 'SUCCEEDED';
    case JobStatus.Failed:
      return 'FAILED';
    case JobStatus.DeadLettered:
      return 'FAILED';
  }
}

export function toCreateJobResponse(result: CreateJobResult): CreateJobResponse {
  return {
    job_id: result.jobId,
    status: toPublicStatus(result.status),
  };
}

export function toJobStatusResponse(
  result: GetJobStatusResult,
): JobStatusResponse {
  return {
    job_id: result.jobId,
    status: toPublicStatus(result.status),
    attempts: result.attempts,
    error_code: result.errorCode,
    created_at: result.createdAt.toISOString(),
    updated_at: result.updatedAt.toISOString(),
  };
}

export function toJobResultResponse(
  result: GetJobResultResult,
): JobResultResponse {
  return {
    job_id: result.jobId,
    status: 'SUCCEEDED',
    result_ref: result.resultRef,
    text: result.text,
    page_count: result.pageCount,
    warnings: [...result.warnings],
  };
}
