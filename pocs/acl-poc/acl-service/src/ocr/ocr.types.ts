/**
 * Contract of the (mock) OCR service — the "new model" side of the ACL.
 * Mirrors the candidate contract in docs/analisis-arquitectura-ocr.md sec. 6:
 *   POST /v1/ocr/jobs            -> 202 + job id
 *   GET  /v1/ocr/jobs/{id}       -> job status
 *   GET  /v1/ocr/jobs/{id}/result -> text + artifacts once SUCCEEDED
 */

export enum JobStatus {
  Queued = 'QUEUED',
  Processing = 'PROCESSING',
  Succeeded = 'SUCCEEDED',
  Failed = 'FAILED',
}

/** Stable error codes, per docs/evaluacion-tecnologias-pendientes.md sec. 4.2. */
export enum OcrErrorCode {
  UnsupportedMediaType = 'UNSUPPORTED_MEDIA_TYPE',
  FileTooLarge = 'FILE_TOO_LARGE',
  EncryptedPdf = 'ENCRYPTED_PDF',
  OcrTimeout = 'OCR_TIMEOUT',
  EngineUnavailable = 'ENGINE_UNAVAILABLE',
  Internal = 'INTERNAL',
}

export interface OcrJobOptions {
  ocr_mode?: string;
  language?: string;
  produce_archive?: boolean;
  /** Test hooks: force a deterministic outcome. */
  simulate_error?: keyof typeof OcrErrorCode | string;
  simulate_delay_ms?: number;
}

export interface CreateJobRequest {
  filename: string;
  mime_type: string;
  content_base64: string;
  options?: OcrJobOptions;
}

export interface OcrJob {
  id: string;
  status: JobStatus;
  filename: string;
  mimeType: string;
  options: OcrJobOptions;
  contentBase64: string;
  errorCode: OcrErrorCode | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  result: OcrJobResult | null;
}

export interface OcrJobResult {
  text: string;
  page_count: number;
  artifacts: { kind: 'searchable_pdf' | 'sidecar_text'; content_base64: string }[];
  warnings: string[];
}

/** Wire shape of GET /v1/ocr/jobs/{id}. */
export interface JobStatusView {
  job_id: string;
  status: JobStatus;
  error_code: OcrErrorCode | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

/** Wire shape of GET /v1/ocr/jobs/{id}/result. */
export interface JobResultView extends OcrJobResult {
  job_id: string;
  status: JobStatus;
}

/** Wire shape of POST /v1/ocr/jobs -> 202. */
export interface CreateJobResponse {
  job_id: string;
  status: JobStatus;
}

/** Error envelope shared by both surfaces: { error: { code, message } }. */
export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}
