import { OcrJob } from '../../domain/entities/ocr-job';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import { toOcrCompletedMessage } from './job-message.mapper';

/**
 * Contract compatibility spec (ADR-0015): OcrCompleted is consumed by
 * search-service, whose validator requires text (string), result_ref and
 * language (non-empty strings) and page_count (non-negative integer).
 * metadata is optional and passes through untouched.
 */
function succeededJob(
  overrides: Partial<Parameters<typeof OcrJob.create>[0]> = {},
): OcrJob {
  const job = OcrJob.create({
    id: 'job-1',
    artifactRef: 'inbox/job-1.pdf',
    options: { language: 'spa' },
    externalReference: 'external-1',
    correlationId: 'correlation-1',
    ...overrides,
  });
  job.markQueued();
  job.markProcessing();
  job.markSucceeded({
    resultRef: 'outputs/job-1/archive.pdf',
    text: 'recognized text',
    pageCount: 2,
    warnings: [],
  });
  return job;
}

describe('toOcrCompletedMessage', () => {
  it('emits the enriched ADR-0015 payload', () => {
    const job = succeededJob({
      metadata: {
        title: 'Factura FE-2026',
        permissions: { owner_user_id: 7, viewer_user_ids: [7, 12] },
      },
    });

    const message = toOcrCompletedMessage(job);

    expect(message).toEqual<OcrCompletedMessage>({
      job_id: 'job-1',
      artifact_ref: 'inbox/job-1.pdf',
      result_ref: 'outputs/job-1/archive.pdf',
      options: { language: 'spa' },
      external_reference: 'external-1',
      correlation_id: 'correlation-1',
      text: 'recognized text',
      page_count: 2,
      language: 'spa',
      created_at: job.createdAt.toISOString(),
      metadata: {
        title: 'Factura FE-2026',
        permissions: { owner_user_id: 7, viewer_user_ids: [7, 12] },
      },
    });
  });

  it('omits the metadata key when the job carries none', () => {
    const message = toOcrCompletedMessage(succeededJob());

    expect('metadata' in message).toBe(false);
  });

  it('maps a null external_reference to an empty string', () => {
    const message = toOcrCompletedMessage(
      succeededJob({ externalReference: null }),
    );

    expect(message.external_reference).toBe('');
  });

  it('falls back to und when options carry no usable language', () => {
    const message = toOcrCompletedMessage(
      succeededJob({ options: { ocr_mode: 'auto' } }),
    );

    expect(message.language).toBe('und');
  });

  it('treats a blank language option as undetermined too', () => {
    const message = toOcrCompletedMessage(
      succeededJob({ options: { language: '   ' } }),
    );

    expect(message.language).toBe('und');
  });
});
