import { JobStatus } from './job-status.enum';

describe('JobStatus', () => {
  it('defines the six internal states approved for the domain', () => {
    expect(Object.values(JobStatus)).toEqual([
      'PENDING',
      'QUEUED',
      'PROCESSING',
      'SUCCEEDED',
      'FAILED',
      'DEAD_LETTERED',
    ]);
  });
});
