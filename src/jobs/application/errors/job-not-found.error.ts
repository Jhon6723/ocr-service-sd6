export class JobNotFoundError extends Error {
  constructor(readonly jobId: string) {
    super(`OcrJob not found: ${jobId}`);
    this.name = 'JobNotFoundError';
  }
}
