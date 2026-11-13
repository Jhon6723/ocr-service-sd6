import { JobStatus } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import {
  toCreateJobResponse,
  toJobResultResponse,
  toJobStatusResponse,
  toPublicStatus,
} from './job-response.mapper';

describe('job response mapper', () => {
  it.each([
    [JobStatus.Pending, 'PENDING'],
    [JobStatus.Queued, 'QUEUED'],
    [JobStatus.Processing, 'PROCESSING'],
    [JobStatus.Succeeded, 'SUCCEEDED'],
    [JobStatus.Failed, 'FAILED'],
    [JobStatus.DeadLettered, 'FAILED'],
  ])('maps %s to %s', (status, expected) => {
    expect(toPublicStatus(status)).toBe(expected);
  });

  it('maps a create result', () => {
    expect(
      toCreateJobResponse({
        jobId: 'job-1',
        status: JobStatus.Queued,
      }),
    ).toEqual({
      job_id: 'job-1',
      status: 'QUEUED',
    });
  });

  it('maps a status result and preserves the error code', () => {
    const createdAt = new Date('2026-11-11T00:00:00.000Z');
    const updatedAt = new Date('2026-11-11T00:01:00.000Z');

    expect(
      toJobStatusResponse({
        jobId: 'job-1',
        status: JobStatus.DeadLettered,
        attempts: 3,
        errorCode: OcrErrorCode.OcrTimeout,
        createdAt,
        updatedAt,
      }),
    ).toEqual({
      job_id: 'job-1',
      status: 'FAILED',
      attempts: 3,
      error_code: 'OCR_TIMEOUT',
      created_at: createdAt.toISOString(),
      updated_at: updatedAt.toISOString(),
    });
  });

  it('maps a result', () => {
    expect(
      toJobResultResponse({
        jobId: 'job-1',
        status: JobStatus.Succeeded,
        resultRef: 'results/job-1.pdf',
        text: 'recognized text',
        pageCount: 2,
        warnings: ['low confidence'],
      }),
    ).toEqual({
      job_id: 'job-1',
      status: 'SUCCEEDED',
      result_ref: 'results/job-1.pdf',
      text: 'recognized text',
      page_count: 2,
      warnings: ['low confidence'],
    });
  });
});
