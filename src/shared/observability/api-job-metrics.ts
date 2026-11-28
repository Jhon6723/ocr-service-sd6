import { Counter } from 'prom-client';

export const apiJobTransitions = new Counter({
  name: 'ocr_job_transitions_total',
  help: 'Total de transiciones de jobs OCR',
  labelNames: ['transition', 'error_code'] as const,
  registers: [],
});
