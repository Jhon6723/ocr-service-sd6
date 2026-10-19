import { Inject, Injectable } from '@nestjs/common';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';
import { JobStatus } from '../ocr/ocr.types';
import { LegacyParseRequest, LegacyParseResponse } from './legacy.types';
import { OcrClient } from './ocr-client';

export class AclTranslationError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Anti-corruption layer (option B from docs/evaluacion-tecnologias-pendientes.md
 * sec. 5.2): exposes the synchronous contract the monolith's parser protocol
 * expects, and translates it to the OCR service's async job model.
 *
 * Translations performed here:
 *   sync parse() call          -> create job + bounded poll + fetch result
 *   legacy options/settings    -> versioned options DTO of the new contract
 *   OCR error_code             -> stable error codes the plugin maps to ParseError
 *   artifact results           -> inline archive_base64 the parser stores locally
 */
@Injectable()
export class AclService {
  constructor(
    private readonly ocrClient: OcrClient,
    @Inject(POC_CONFIG) private readonly config: PocConfig,
  ) {}

  async parse(request: LegacyParseRequest): Promise<LegacyParseResponse> {
    this.validate(request);

    const { job_id } = await this.ocrClient.createJob({
      filename: request.filename,
      mime_type: request.mime_type,
      content_base64: request.document_base64,
      options: {
        ocr_mode: request.options?.ocr_mode ?? 'auto',
        language: request.options?.language ?? 'spa',
        produce_archive: request.options?.produce_archive ?? true,
        ...(request.options ?? {}),
      },
    });

    const deadline = Date.now() + this.config.aclTimeoutMs;
    for (;;) {
      const status = await this.ocrClient.getJobStatus(job_id);
      if (status.status === JobStatus.Failed) {
        throw new AclTranslationError(
          502,
          status.error_code ?? 'INTERNAL',
          status.error_message ?? `OCR job ${job_id} failed`,
        );
      }
      if (status.status === JobStatus.Succeeded) {
        break;
      }
      if (Date.now() > deadline) {
        throw new AclTranslationError(
          504,
          'OCR_TIMEOUT',
          `OCR job ${job_id} did not finish within ${this.config.aclTimeoutMs} ms`,
        );
      }
      await sleep(this.config.pollIntervalMs);
    }

    const result = await this.ocrClient.getJobResult(job_id);
    const archive = result.artifacts.find(
      (a) => a.kind === 'searchable_pdf',
    );
    return {
      job_id,
      text: result.text ?? '',
      archive_base64: archive?.content_base64 ?? null,
      page_count: result.page_count ?? null,
      warnings: result.warnings ?? [],
    };
  }

  private validate(request: LegacyParseRequest): void {
    if (!request?.filename || !request?.mime_type || !request?.document_base64) {
      throw new AclTranslationError(
        400,
        'INVALID_REQUEST',
        'filename, mime_type and document_base64 are required',
      );
    }
  }
}
