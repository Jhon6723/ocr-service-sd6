import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { OcrJob } from '../src/jobs/domain/entities/ocr-job';
import { JobStatus } from '../src/jobs/domain/enums/job-status.enum';
import { OcrErrorCode } from '../src/jobs/domain/enums/ocr-error-code.enum';
import { JOB_REPOSITORY } from '../src/jobs/domain/ports/job-repository.port';
import type { JobRepository } from '../src/jobs/domain/ports/job-repository.port';
import {
  applyTestAuthEnv,
  clearTestAuthEnv,
  createTestAuth,
  signTestToken,
} from './helpers/test-auth';
import type { TestAuth } from './helpers/test-auth';

function createJob(id: string): OcrJob {
  return OcrJob.create({
    id,
    artifactRef: 'documents/sample.pdf',
    externalReference: null,
    correlationId: `correlation-${id}`,
  });
}

describe('OCR jobs endpoints (e2e)', () => {
  let app: INestApplication;
  let repository: JobRepository;
  let auth: TestAuth;
  let token: string;

  beforeAll(async () => {
    auth = await createTestAuth();
    applyTestAuthEnv(auth);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    repository = app.get<JobRepository>(JOB_REPOSITORY);
    token = await signTestToken(auth);
  });

  afterAll(async () => {
    await app.close();
    clearTestAuthEnv();
  });

  const authed = (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  it('creates a job and exposes its status', async () => {
    const createResponse = await authed(request(app.getHttpServer()).post('/v1/ocr/jobs'))
      .send({
        artifact_ref: 'documents/sample.pdf',
        options: { language: 'spa' },
        external_reference: null,
      });

    expect(createResponse.status).toBe(202);
    expect(createResponse.body).toEqual({
      job_id: expect.any(String),
      status: 'QUEUED',
    });

    const statusResponse = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${createResponse.body.job_id}`,
    ));

    expect(statusResponse.status).toBe(200);
    expect(statusResponse.body).toEqual({
      job_id: createResponse.body.job_id,
      status: 'QUEUED',
      attempts: 0,
      error_code: null,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
  });

  it('accepts the optional opaque metadata block', async () => {
    const createResponse = await authed(request(app.getHttpServer()).post('/v1/ocr/jobs'))
      .send({
        artifact_ref: 'documents/sample.pdf',
        external_reference: null,
        metadata: {
          title: 'Factura FE-2026',
          permissions: { owner_user_id: 7 },
        },
      });

    expect(createResponse.status).toBe(202);
    expect(createResponse.body).toEqual({
      job_id: expect.any(String),
      status: 'QUEUED',
    });
  });

  it('rejects a non-object metadata block', async () => {
    const response = await authed(request(app.getHttpServer()).post('/v1/ocr/jobs'))
      .send({
        artifact_ref: 'documents/sample.pdf',
        external_reference: null,
        metadata: 'not-an-object',
      });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      error_code: 'INVALID_REQUEST',
    });
  });

  it('rejects an invalid create request', async () => {
    const response = await authed(request(app.getHttpServer()).post('/v1/ocr/jobs'))
      .send({ artifact_ref: 'documents/sample.pdf' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      statusCode: 400,
      error_code: 'INVALID_REQUEST',
      message: 'external_reference is required and must be a string or null',
    });
  });

  it('returns 404 for an unknown job', async () => {
    const unknownJobId = randomUUID();
    const response = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${unknownJobId}`,
    ));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      statusCode: 404,
      error_code: 'JOB_NOT_FOUND',
      message: `OcrJob not found: ${unknownJobId}`,
    });
  });

  it('returns 404 for a malformed job id without reaching the repository', async () => {
    const response = await authed(request(app.getHttpServer()).get(
      '/v1/ocr/jobs/not-a-uuid',
    ));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      statusCode: 404,
      error_code: 'JOB_NOT_FOUND',
      message: 'OcrJob not found: not-a-uuid',
    });
  });

  it('returns 409 while the result is not available', async () => {
    const createResponse = await authed(request(app.getHttpServer()).post('/v1/ocr/jobs'))
      .send({
        artifact_ref: 'documents/sample.pdf',
        external_reference: null,
      });

    const response = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${createResponse.body.job_id}/result`,
    ));

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      statusCode: 409,
      error_code: 'RESULT_NOT_READY',
      message: expect.any(String),
      status: 'QUEUED',
    });
  });

  it('returns the result of a SUCCEEDED job', async () => {
    const jobId = randomUUID();
    const job = createJob(jobId);
    job.markQueued();
    job.markProcessing();
    job.markSucceeded({
      resultRef: `results/${jobId}.pdf`,
      text: 'recognized text',
      pageCount: 2,
      warnings: ['low confidence'],
    });
    await repository.save(job);

    const response = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${jobId}/result`,
    ));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      job_id: jobId,
      status: 'SUCCEEDED',
      result_ref: `results/${jobId}.pdf`,
      text: 'recognized text',
      page_count: 2,
      warnings: ['low confidence'],
    });
  });

  it('returns 409 when the job finished without a result', async () => {
    const jobId = randomUUID();
    const job = createJob(jobId);
    job.markQueued();
    job.markProcessing();
    job.markFailedPermanently(OcrErrorCode.EncryptedPdf, 'encrypted pdf');
    await repository.save(job);

    const response = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${jobId}/result`,
    ));

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      statusCode: 409,
      error_code: 'RESULT_NOT_AVAILABLE',
      message: expect.any(String),
      status: 'FAILED',
    });
  });

  it('maps DEAD_LETTERED to FAILED while preserving the error code', async () => {
    const jobId = randomUUID();
    const job = createJob(jobId);
    job.markQueued();
    job.markDeadLetteredFromQueue(OcrErrorCode.OcrTimeout, 'exhausted');
    await repository.save(job);

    const response = await authed(request(app.getHttpServer()).get(
      `/v1/ocr/jobs/${jobId}`,
    ));

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        job_id: jobId,
        status: 'FAILED',
        error_code: 'OCR_TIMEOUT',
      }),
    );
    expect(response.body.status).not.toBe(JobStatus.DeadLettered);
  });

  describe('JWT scope guard (ADR-0012)', () => {
    it('rejects requests without a bearer token', async () => {
      const response = await request(app.getHttpServer()).get(
        '/v1/ocr/jobs/any-job',
      );

      expect(response.status).toBe(401);
      expect(response.body.error_code).toBe('UNAUTHORIZED');
    });

    it('rejects an expired token', async () => {
      const expired = await signTestToken(auth, { expiresInSeconds: -60 });

      const response = await request(app.getHttpServer())
        .get('/v1/ocr/jobs/any-job')
        .set('Authorization', `Bearer ${expired}`);

      expect(response.status).toBe(401);
      expect(response.body.error_code).toBe('UNAUTHORIZED');
    });

    it('rejects a token signed by an unknown key', async () => {
      const otherAuth = await createTestAuth();
      const forged = await signTestToken(otherAuth);

      const response = await request(app.getHttpServer())
        .get('/v1/ocr/jobs/any-job')
        .set('Authorization', `Bearer ${forged}`);

      expect(response.status).toBe(401);
      expect(response.body.error_code).toBe('UNAUTHORIZED');
    });

    it('rejects a token issued for the ACL surface (defense in depth)', async () => {
      const aclToken = await signTestToken(auth, {
        scope: 'acl',
        audience: 'acl-api',
      });

      const response = await request(app.getHttpServer())
        .post('/v1/ocr/jobs')
        .set('Authorization', `Bearer ${aclToken}`)
        .send({
          artifact_ref: 'documents/sample.pdf',
          external_reference: null,
        });

      expect(response.status).toBe(401);
      expect(response.body.error_code).toBe('UNAUTHORIZED');
    });

    it('rejects a token missing the ocr scope', async () => {
      const noScope = await signTestToken(auth, { scope: 'profile' });

      const response = await request(app.getHttpServer())
        .get('/v1/ocr/jobs/any-job')
        .set('Authorization', `Bearer ${noScope}`);

      expect(response.status).toBe(403);
      expect(response.body.error_code).toBe('FORBIDDEN');
    });
  });
});
