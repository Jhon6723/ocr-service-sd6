import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { collectDefaultMetrics, Histogram, Registry, Counter } from 'prom-client';

const registry = new Registry();
registry.setDefaultLabels({ service: 'ocr-worker' });

export const scribeRecognitionDuration = new Histogram({
  name: 'ocr_scribe_recognition_duration_seconds',
  help: 'Duración de la ejecución de Scribe.js en segundos',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export const ocrJobTransitions = new Counter({
  name: 'ocr_job_transitions_total',
  help: 'Total de transiciones de jobs OCR',
  labelNames: ['transition', 'error_code'] as const,
  registers: [registry],
});

export function startWorkerMetricsServer(): Promise<Server> {
  collectDefaultMetrics({ register: registry });

  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }

    void registry.metrics().then(
      (metrics) => {
        response.writeHead(200, { 'Content-Type': registry.contentType });
        response.end(metrics);
      },
      () => {
        response.writeHead(500).end();
      },
    );
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(9465, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
