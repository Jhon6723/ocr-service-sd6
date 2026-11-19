import { aclParse, legacyParseBody } from './helpers/acl';
import { aclClient } from './helpers/env';
import { fixtureBase64 } from './helpers/fixtures';
import { fetchToken } from './helpers/http';
import { newCorrelationId } from './helpers/jobs';
import { serviceLogs } from './helpers/docker';
import {
  declareProbeQueue,
  deleteQueue,
  waitForQueueMessage,
} from './helpers/rabbitmq';
import { waitFor } from './helpers/wait';

jest.setTimeout(300_000);

async function waitForCorrelatedLog(
  service: string,
  correlationId: string,
  jobId: string,
): Promise<void> {
  await waitFor(
    `${service} logs with correlation_id=${correlationId} and job_id=${jobId}`,
    async () => {
      const logs = serviceLogs(service);
      return logs.includes(`"correlation_id":"${correlationId}"`) &&
        logs.includes(`"job_id":"${jobId}"`)
        ? true
        : null;
    },
    60_000,
    1_000,
  );
}

describe('E2E Compose - camino feliz', () => {
  it('PDF -> texto + PDF buscable + OcrCompleted y correlación de punta a punta', async () => {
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
      expect(legacy.job_id).toEqual(expect.any(String));

      const jobId = legacy.job_id as string;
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
      expect(event.json).toMatchObject({
        job_id: jobId,
        correlation_id: externalReference,
      });

      await Promise.all([
        waitForCorrelatedLog('acl', externalReference, jobId),
        waitForCorrelatedLog('ocr-api', externalReference, jobId),
        waitForCorrelatedLog('ocr-worker', externalReference, jobId),
      ]);
    } finally {
      await deleteQueue(probeQueue);
    }
  });
});
