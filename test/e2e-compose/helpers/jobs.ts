import { randomUUID } from 'node:crypto';
import { apiUrl } from './env';
import { request } from './http';
import type { HttpResponse } from './http';
import { waitFor } from './wait';

export interface CreateJobInput {
  artifact_ref: string;
  external_reference: string;
  correlation_id?: string;
  options?: Record<string, unknown>;
}

export interface JobStatusBody {
  job_id?: string;
  status?: string;
  error_code?: string | null;
}

export function newCorrelationId(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomUUID()}`;
}

export async function createJob(
  token: string,
  input: CreateJobInput,
): Promise<HttpResponse> {
  return request(`${apiUrl}/v1/ocr/jobs`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
  });
}

export async function getJob(
  token: string,
  jobId: string,
): Promise<HttpResponse> {
  return request(`${apiUrl}/v1/ocr/jobs/${encodeURIComponent(jobId)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

export async function waitForJobStatus(
  token: string,
  jobId: string,
  status: string,
  timeoutMs = 60_000,
): Promise<JobStatusBody> {
  return waitFor(
    `job ${jobId} to reach ${status}`,
    async () => {
      const response = await getJob(token, jobId);
      if (response.status !== 200) {
        return null;
      }

      const body = response.json as JobStatusBody | undefined;
      return body?.status === status ? body : null;
    },
    timeoutMs,
    1_000,
  );
}

export function jobIdOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }

  const jobId = (body as { job_id?: unknown }).job_id;
  return typeof jobId === 'string' ? jobId : undefined;
}
