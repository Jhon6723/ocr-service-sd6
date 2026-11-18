import {
  getLogContext,
  runWithLogContext,
  updateLogContext,
} from './log-context';

describe('log context', () => {
  it('starts without a context', () => {
    expect(getLogContext()).toBeUndefined();
  });

  it('keeps a context scoped to the callback', async () => {
    await runWithLogContext({ correlationId: 'correlation-1' }, async () => {
      expect(getLogContext()).toEqual({ correlationId: 'correlation-1' });

      updateLogContext({ jobId: 'job-1' });

      expect(getLogContext()).toEqual({
        correlationId: 'correlation-1',
        jobId: 'job-1',
      });

      await Promise.resolve();

      expect(getLogContext()?.jobId).toBe('job-1');
    });

    expect(getLogContext()).toBeUndefined();
  });

  it('merges a nested context over the current values', () => {
    runWithLogContext(
      { correlationId: 'correlation-1', jobId: 'job-1' },
      () => {
        runWithLogContext({ correlationId: 'correlation-2' }, () => {
          expect(getLogContext()).toEqual({
            correlationId: 'correlation-2',
            jobId: 'job-1',
          });
        });

        expect(getLogContext()?.correlationId).toBe('correlation-1');
      },
    );
  });
});
