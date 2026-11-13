export const OCR_ENGINE = Symbol('OCR_ENGINE');

export interface OcrEngineInput {
  document: Uint8Array;
  mimeType?: string;
  options?: Readonly<Record<string, unknown>>;
}

export interface OcrEngineResult {
  text: string;
  searchablePdf: Uint8Array;
  pageCount: number;
  warnings: string[];
}

export interface OcrEngine {
  recognize(input: OcrEngineInput): Promise<OcrEngineResult>;
}
