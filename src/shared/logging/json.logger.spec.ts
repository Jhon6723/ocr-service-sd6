import { runWithLogContext } from './log-context';
import { JsonLogger } from './json.logger';

interface JsonEntry {
  timestamp: string;
  level: string;
  service: string;
  correlation_id: string | null;
  job_id: string | null;
  message: unknown;
  context?: string;
  trace?: string;
}

function firstEntry(write: jest.SpyInstance): JsonEntry {
  expect(write).toHaveBeenCalledTimes(1);
  return JSON.parse(String(write.mock.calls[0][0])) as JsonEntry;
}

describe('JsonLogger', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('emits service, correlation_id and job_id from the async context', () => {
    const write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    runWithLogContext(
      { correlationId: 'correlation-1', jobId: 'job-1' },
      () => new JsonLogger('ocr-api').log('job created', 'JobsController'),
    );

    expect(firstEntry(write)).toMatchObject({
      level: 'info',
      service: 'ocr-api',
      correlation_id: 'correlation-1',
      job_id: 'job-1',
      message: 'job created',
      context: 'JobsController',
    });
    expect(firstEntry(write).timestamp).toEqual(expect.any(String));
  });

  it('keeps both keys present when there is no correlation context', () => {
    const write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    new JsonLogger('ocr-worker').log('worker started');

    expect(firstEntry(write)).toMatchObject({
      service: 'ocr-worker',
      correlation_id: null,
      job_id: null,
    });
  });

  it('writes errors to stderr with trace and context', () => {
    const write = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    new JsonLogger('ocr-relay').error('publish failed', 'stack', 'OutboxRelay');

    expect(firstEntry(write)).toMatchObject({
      level: 'error',
      service: 'ocr-relay',
      message: 'publish failed',
      trace: 'stack',
      context: 'OutboxRelay',
    });
  });
});
