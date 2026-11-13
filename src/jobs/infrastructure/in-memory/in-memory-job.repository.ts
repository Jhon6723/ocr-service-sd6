import type { OcrJob } from '../../domain/entities/ocr-job';
import type { JobRepository } from '../../domain/ports/job-repository.port';

export class InMemoryJobRepository implements JobRepository {
  private readonly jobs = new Map<string, OcrJob>();

  async findById(id: string): Promise<OcrJob | null> {
    return this.jobs.get(id) ?? null;
  }

  async save(job: OcrJob): Promise<void> {
    this.jobs.set(job.id, job);
  }
}
