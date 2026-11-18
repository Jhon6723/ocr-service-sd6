import { aclParse, legacyParseBody } from './helpers/acl';
import { aclClient } from './helpers/env';
import { fixtureBase64 } from './helpers/fixtures';
import { fetchToken } from './helpers/http';
import { newCorrelationId } from './helpers/jobs';
import {
  declareProbeQueue,
  deleteQueue,
  waitForQueueMessage,
} from './helpers/rabbitmq';

jest.setTimeout(300_000);

describe('E2E Compose - camino feliz', () => {
  it.skip('PDF -> texto + PDF buscable + OcrCompleted en RabbitMQ (B1/B2)', async () => {
    // B1: no hay adaptador S3/MinIO en OCR ni en ACL. La ACL falla en
    // UnconfiguredArtifactStorage y el Worker no comparte el artefacto
    // (InMemoryArtifactStorage es por proceso), por lo que no puede producir
    // ni recuperar el PDF buscable.
    // B2: el texto OCR no se persiste en PostgreSQL; el resultado de
    // GET /v1/ocr/jobs/{id}/result queda limitado al adaptador in-memory.
    // El test queda escrito contra los endpoints reales, sin mocks ni S3
    // simulado, y se habilitará cuando #45 y la persistencia de B2 estén.
    const token = await fetchToken(aclClient);
    const externalReference = newCorrelationId('happy');
    const probeQueue = await declareProbeQueue(
      'e2e.ocr.completed.probe',
      'ocr.events',
      'ocr.completed.v1',
    );

    try {
      const response = await aclParse(
        token,
        legacyParseBody(fixtureBase64('text.pdf'), externalReference),
      );

      expect(response.status).toBe(200);
      const legacy = response.json as {
        text?: unknown;
        archive_base64?: unknown;
        page_count?: unknown;
        job_id?: unknown;
      };

      expect(legacy.text).toEqual(expect.stringContaining('Hola OCR E2E'));
      expect(typeof legacy.archive_base64).toBe('string');

      const archive = Buffer.from(
        legacy.archive_base64 as string,
        'base64',
      );
      expect(archive.subarray(0, 4).toString()).toBe('%PDF');

      const event = await waitForQueueMessage(
        probeQueue,
        (message) => {
          const payload = message.json as {
            external_reference?: unknown;
          };
          return payload?.external_reference === externalReference;
        },
        60_000,
      );

      expect(event.messageId).toEqual(expect.any(String));
    } finally {
      await deleteQueue(probeQueue);
    }
  });
});
