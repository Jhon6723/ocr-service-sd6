import {
  aclParse,
  errorCodeOf,
  legacyParseBody,
} from './helpers/acl';
import {
  restartService,
  serviceLogs,
  startService,
  stopService,
  waitForServiceHealthy,
  waitForServiceStopped,
} from './helpers/docker';
import { aclClient, ocrClient } from './helpers/env';
import { fixtureBase64 } from './helpers/fixtures';
import { fetchToken } from './helpers/http';
import {
  createJob,
  jobIdOf,
  newCorrelationId,
  waitForJobStatus,
} from './helpers/jobs';
import { findJobIdByCorrelation } from './helpers/postgres';
import { waitForDlqJob } from './helpers/rabbitmq';

jest.setTimeout(240_000);

describe('E2E Compose - resiliencia', () => {
  let ocrToken: string;
  let aclToken: string;

  beforeAll(async () => {
    [ocrToken, aclToken] = await Promise.all([
      fetchToken(ocrClient),
      fetchToken(aclClient),
    ]);
  });

  it('documento cifrado -> ENCRYPTED_PDF y mensaje en ocr.jobs.dlq', async () => {
    const externalReference = newCorrelationId('encrypted');
    const response = await aclParse(
      aclToken,
      legacyParseBody(fixtureBase64('encrypted.pdf'), externalReference),
    );

    expect(response.status).toBe(502);
    expect(errorCodeOf(response.json)).toBe('ENCRYPTED_PDF');

    const jobId = findJobIdByCorrelation(externalReference);
    expect(jobId).toEqual(expect.any(String));

    const message = await waitForDlqJob(jobId as string, 60_000);
    expect(message.messageId).toEqual(expect.any(String));
  });

  it('agota reintentos y deja el mensaje del job en ocr.jobs.dlq', async () => {
    // Ejercita el mismo camino real de DLQ con un artefacto que el Worker
    // no puede leer.
    const externalReference = newCorrelationId('dlq');
    const created = await createJob(ocrToken, {
      artifact_ref: `e2e/missing-${externalReference}.pdf`,
      external_reference: externalReference,
      correlation_id: externalReference,
    });

    expect(created.status).toBe(202);
    const jobId = jobIdOf(created.json);
    expect(jobId).toEqual(expect.any(String));

    const message = await waitForDlqJob(jobId as string, 90_000);
    expect(message.messageId).toEqual(expect.any(String));

    const status = await waitForJobStatus(
      ocrToken,
      jobId as string,
      'FAILED',
      30_000,
    );
    expect(status.error_code).toBe('INTERNAL');
  });

  it('el circuit breaker de la ACL se abre tras fallos consecutivos', async () => {
    const externalReference = newCorrelationId('breaker');
    const body = legacyParseBody(fixtureBase64('text.pdf'), externalReference);

    try {
      stopService('ocr-api');
      await waitForServiceStopped('ocr-api');

      const samples = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        samples.push(await aclParse(aclToken, body));
      }

      for (const sample of samples) {
        expect(sample.status).toBe(503);
        expect(errorCodeOf(sample.json)).toBe('ENGINE_UNAVAILABLE');
        expect(sample.ms).toBeLessThan(5_000);
      }

      const logs = serviceLogs('acl');
      expect(logs).toContain('circuit_breaker_open');
      expect(logs).toContain('circuit_breaker_rejected');
      expect(logs).toContain(`"correlation_id":"${externalReference}"`);
    } finally {
      startService('ocr-api');
      await waitForServiceHealthy('ocr-api', 180_000);
      // El breaker vive en memoria del proceso; reiniciar la ACL restaura
      // el estado cerrado para las suites siguientes.
      restartService('acl');
      await waitForServiceHealthy('acl', 180_000);
    }
  });
});
