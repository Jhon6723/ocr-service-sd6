import {
  aclParse,
  errorCodeOf,
  legacyParseBody,
} from './helpers/acl';
import {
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

  it.skip('documento cifrado -> ENCRYPTED_PDF y mensaje en ocr.jobs.dlq (B1)', async () => {
    // B1: el Worker usa InMemoryArtifactStorage (por proceso) y la ACL usa
    // UnconfiguredArtifactStorage, que responde 503 antes de crear el job.
    // Sin almacenamiento compartido no se puede llegar al motor Scribe ni
    // publicar el fallo permanente ENCRYPTED_PDF en la DLQ. Este test queda
    // listo para ejecutarse cuando #45 enlace S3/MinIO en OCR y ACL.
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
    // B1 impide el caso cifrado; este test ejercita el mismo camino real de
    // DLQ con un artefacto que el Worker no puede leer.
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

  it('la ACL falla rápido con ENGINE_UNAVAILABLE cuando ocr-api está detenido (breaker enmascarado por B1)', async () => {
    // B1 enmascara ADR-0008: la ACL falla en UnconfiguredArtifactStorage
    // antes de llamar a OcrApiClient, así que este test verifica el contrato
    // público de fallo rápido, no la apertura del circuito.
    const body = legacyParseBody(
      fixtureBase64('text.pdf'),
      newCorrelationId('breaker'),
    );

    try {
      stopService('ocr-api');
      await waitForServiceStopped('ocr-api');

      const samples = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        samples.push(await aclParse(aclToken, body));
      }

      for (const sample of samples) {
        expect(sample.status).toBe(503);
        expect(errorCodeOf(sample.json)).toBe('ENGINE_UNAVAILABLE');
        expect(sample.ms).toBeLessThan(5_000);
      }
    } finally {
      startService('ocr-api');
      await waitForServiceHealthy('ocr-api', 180_000);
    }
  });

  it.skip('el circuit breaker de la ACL se abre tras fallos consecutivos (B1)', async () => {
    // Requiere B1 resuelto para que parse() supere el almacenamiento y llegue
    // a OcrApiClient. Con ocr-api detenido, tras ACL_CB_VOLUME_THRESHOLD
    // fallos el breaker debe abrirse y las llamadas siguientes deben fallar
    // con ENGINE_UNAVAILABLE sin agotar ACL_TIMEOUT_MS. Además hay que
    // comprobar en los logs de la ACL que el rechazo proviene del breaker.
  });
});
