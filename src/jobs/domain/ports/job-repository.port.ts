import type { OcrJob } from '../entities/ocr-job';

export const JOB_REPOSITORY = Symbol('JOB_REPOSITORY');

export interface JobRepository {
  findById(id: string): Promise<OcrJob | null>;
  save(job: OcrJob): Promise<void>;
}
