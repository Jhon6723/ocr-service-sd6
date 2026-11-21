export interface OcrCompletedMessage {
  job_id: string;
  artifact_ref: string;
  result_ref: string;
  options: Readonly<Record<string, unknown>>;
  external_reference: string;
  correlation_id: string;
  text: string;
  page_count: number;
  language: string;
  created_at?: string;
  metadata?: Readonly<Record<string, unknown>>;
}
