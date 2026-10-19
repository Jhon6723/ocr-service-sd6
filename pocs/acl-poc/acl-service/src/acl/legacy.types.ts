/**
 * Legacy-facing contract of the ACL — the "old model" side.
 * The thin parser plugin in the monolith only knows this shape; OCR-service
 * concepts (jobs, statuses, artifacts) never leak past this file.
 */

export interface LegacyParseRequest {
  filename: string;
  mime_type: string;
  /** Whole document, base64. A real deployment would pass an object-storage
   * reference; inlining keeps the PoC to a single call. */
  document_base64: string;
  options?: {
    ocr_mode?: string;
    language?: string;
    produce_archive?: boolean;
    [key: string]: unknown;
  };
}

export interface LegacyParseResponse {
  job_id: string;
  /** Extracted plain text for Document.content. */
  text: string;
  /** Searchable PDF for get_archive_path(), or null when not produced. */
  archive_base64: string | null;
  page_count: number | null;
  warnings: string[];
}

export interface LegacyErrorBody {
  error: {
    /** Stable machine-readable code mapped to ParseError by the plugin. */
    code: string;
    message: string;
  };
}
