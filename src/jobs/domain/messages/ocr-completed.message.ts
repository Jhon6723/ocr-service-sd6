export interface OcrCompletedMessage {
  job_id: string;
  artifact_ref: string;
  options: Readonly<Record<string, unknown>>;
  external_reference: string;
  correlation_id: string;
}
