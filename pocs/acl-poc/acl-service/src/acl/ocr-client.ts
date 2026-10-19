import { Inject, Injectable } from '@nestjs/common';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';
import {
  ApiErrorBody,
  CreateJobRequest,
  CreateJobResponse,
  JobResultView,
  JobStatusView,
} from '../ocr/ocr.types';

export class OcrApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * HTTP client for the mock OCR service API.
 *
 * The ACL deliberately talks to the OCR service over real HTTP (OCR_API_URL)
 * instead of importing its module: the wire contract is what the PoC exists
 * to validate, and in the target architecture these are separate deployments.
 */
@Injectable()
export class OcrClient {
  constructor(@Inject(POC_CONFIG) private readonly config: PocConfig) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.config.ocrApiUrl}${path}`, {
        ...init,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.ocrToken}`,
          ...(init?.headers ?? {}),
        },
      });
    } catch (e) {
      throw new OcrApiError(
        503,
        'ENGINE_UNAVAILABLE',
        `OCR service unreachable at ${this.config.ocrApiUrl}: ${(e as Error).message}`,
      );
    }
    const body: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = (body as ApiErrorBody)?.error;
      throw new OcrApiError(
        response.status,
        err?.code ?? 'INTERNAL',
        err?.message ?? `OCR service returned ${response.status}`,
      );
    }
    return body as T;
  }

  createJob(request: CreateJobRequest): Promise<CreateJobResponse> {
    return this.request<CreateJobResponse>('/v1/ocr/jobs', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  getJobStatus(jobId: string): Promise<JobStatusView> {
    return this.request<JobStatusView>(`/v1/ocr/jobs/${jobId}`);
  }

  getJobResult(jobId: string): Promise<JobResultView> {
    return this.request<JobResultView>(`/v1/ocr/jobs/${jobId}/result`);
  }
}
