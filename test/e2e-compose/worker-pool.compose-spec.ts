import {
  compose,
  getContainerLogs,
  getServiceContainerIds,
} from './helpers/docker';
import { ocrClient } from './helpers/env';
import { fetchToken } from './helpers/http';
import { createJob, newCorrelationId } from './helpers/jobs';
import { waitFor } from './helpers/wait';

jest.setTimeout(420_000);

describe('E2E Compose - pool de workers', () => {
  afterAll(() => {
    compose(
      ['up', '-d', '--no-build', '--scale', 'ocr-worker=1', '--wait'],
      { timeoutMs: 300_000 },
    );
  });

  it('dos réplicas con prefetch 1 consumen jobs de la quorum queue', async () => {
    compose(
      [
        'up',
        '-d',
        '--no-build',
        '--scale',
        'ocr-worker=2',
        '--wait',
        '--wait-timeout',
        '300',
      ],
      { timeoutMs: 360_000 },
    );

    const workers = getServiceContainerIds('ocr-worker');
    expect(workers).toHaveLength(2);

    for (const worker of workers) {
      const logs = getContainerLogs(worker);
      expect(logs).toContain('with prefetch 1');
      expect(logs).toContain('"service":"ocr-worker"');
    }

    const token = await fetchToken(ocrClient);
    const jobIds: string[] = [];

    for (let index = 0; index < 8; index += 1) {
      const correlationId = newCorrelationId(`pool-${index}`);
      const created = await createJob(token, {
        artifact_ref: `e2e/missing-${correlationId}.pdf`,
        external_reference: correlationId,
        correlation_id: correlationId,
      });
      expect(created.status).toBe(202);
      const jobId = (created.json as { job_id?: unknown }).job_id;
      expect(jobId).toEqual(expect.any(String));
      jobIds.push(jobId as string);
    }

    await waitFor(
      'both worker replicas to consume at least one job',
      async () => {
        const consumed = workers.map((worker) => {
          const logs = getContainerLogs(worker);
          return jobIds.some((jobId) =>
            logs.includes(`"job_id":"${jobId}"`),
          );
        });

        return consumed.every(Boolean) ? true : null;
      },
      120_000,
      2_000,
    );
  });
});
