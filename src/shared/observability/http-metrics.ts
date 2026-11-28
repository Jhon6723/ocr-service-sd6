import type { Express } from 'express';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import { apiJobTransitions } from './api-job-metrics';

export function registerHttpMetrics(server: Express): void {
  const registry = new Registry();
  registry.setDefaultLabels({ service: 'ocr-api' });
  registry.registerMetric(apiJobTransitions);
  collectDefaultMetrics({ register: registry });

  const labelNames = ['method', 'route', 'status_code'] as const;

  const requests = new Counter({
    name: 'http_requests_total',
    help: 'Total de peticiones HTTP completadas',
    labelNames,
    registers: [registry],
  });

  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duración de peticiones HTTP en segundos',
    labelNames,
    registers: [registry],
  });

  server.get('/metrics', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', registry.contentType);
      response.send(await registry.metrics());
    } catch (error) {
      next(error);
    }
  });

  server.use((request, response, next) => {
    const stopTimer = duration.startTimer();

    response.once('finish', () => {
      const route = request.route?.path;
      const labels = {
        method: request.method,
        route: typeof route === 'string' ? route : 'unmatched',
        status_code: String(response.statusCode),
      };

      requests.inc(labels);
      stopTimer(labels);
    });

    next();
  });
}
