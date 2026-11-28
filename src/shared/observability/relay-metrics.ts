import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';

const registry = new Registry();
registry.setDefaultLabels({ service: 'ocr-relay' });

export const outboxPublishDuration = new Histogram({
  name: 'ocr_outbox_publish_duration_seconds',
  help: 'Duración de la publicación AMQP hasta su confirmación o fallo',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export function startRelayMetricsServer(): Promise<Server> {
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
    server.listen(9464, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}
