import type { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';

export type PublicJobStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED';

export interface CreateJobResponse {
  job_id: string;
  status: PublicJobStatus;
}

export interface JobStatusResponse {
  job_id: string;
  status: PublicJobStatus;
  attempts: number;
  error_code: OcrErrorCode | null;
  created_at: string;
  updated_at: string;
}

export interface JobResultResponse {
  job_id: string;
  status: 'SUCCEEDED';
  result_ref: string;
  text: string;
  page_count: number;
  warnings: string[];
}

export interface ErrorResponse {
  statusCode: number;
  error_code: string;
  message: string;
  status?: PublicJobStatus;
}
