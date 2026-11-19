import {
  rabbitmqManagementUrl,
  rabbitmqPassword,
  rabbitmqUser,
} from './env';
import { request } from './http';
import type { HttpResponse } from './http';
import { waitFor } from './wait';

export interface RabbitMessage {
  payload: string;
  json: unknown;
  messageId: string | null;
}

interface QueueInfo {
  messages?: number;
  messages_ready?: number;
}

const managementAuth = `Basic ${Buffer.from(
  `${rabbitmqUser}:${rabbitmqPassword}`,
).toString('base64')}`;

async function management(
  path: string,
  init: RequestInit = {},
): Promise<HttpResponse> {
  const headers = new Headers(init.headers);
  headers.set('authorization', managementAuth);
  headers.set('content-type', 'application/json');

  return request(`${rabbitmqManagementUrl}${path}`, {
    ...init,
    headers,
  });
}

export async function queueInfo(queue: string): Promise<QueueInfo> {
  const response = await management(
    `/api/queues/%2F/${encodeURIComponent(queue)}`,
  );

  if (response.status !== 200) {
    throw new Error(
      `RabbitMQ management API returned ${response.status} for ${queue}: ${response.body}`,
    );
  }

  return response.json as QueueInfo;
}

export async function queueMessages(
  queue: string,
  count = 100,
): Promise<RabbitMessage[]> {
  const response = await management(
    `/api/queues/%2F/${encodeURIComponent(queue)}/get`,
    {
      method: 'POST',
      body: JSON.stringify({
        count,
        ackmode: 'ack_requeue_true',
        encoding: 'auto',
        truncate: 50_000,
      }),
    },
  );

  if (response.status !== 200) {
    throw new Error(
      `RabbitMQ management API returned ${response.status} getting ${queue}: ${response.body}`,
    );
  }

  const rows = Array.isArray(response.json) ? response.json : [];

  return rows.map((row) => {
    const record = row as {
      payload?: unknown;
      encoding?: unknown;
      properties?: { message_id?: unknown };
    };
    const raw = typeof record.payload === 'string' ? record.payload : '';
    const payload =
      record.encoding === 'base64'
        ? Buffer.from(raw, 'base64').toString('utf8')
        : raw;

    return {
      payload,
      json: parseJson(payload),
      messageId:
        typeof record.properties?.message_id === 'string'
          ? record.properties.message_id
          : null,
    };
  });
}

export async function waitForDlqJob(
  jobId: string,
  timeoutMs = 60_000,
): Promise<RabbitMessage> {
  return waitFor(
    `DLQ message for job ${jobId}`,
    async () => {
      const info = await queueInfo('ocr.jobs.dlq');
      const total = info.messages ?? info.messages_ready ?? 0;
      const count = Math.min(Math.max(total + 10, 20), 5_000);
      const messages = await queueMessages('ocr.jobs.dlq', count);

      return messages.find((message) => jobIdOf(message.json) === jobId) ?? null;
    },
    timeoutMs,
    2_000,
  );
}

export async function declareProbeQueue(
  name: string,
  exchange: string,
  routingKey: string,
): Promise<string> {
  const queue = `${name}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}`;
  const created = await management(
    `/api/queues/%2F/${encodeURIComponent(queue)}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        durable: false,
        auto_delete: true,
        arguments: {},
      }),
    },
  );

  if (created.status !== 201 && created.status !== 204) {
    throw new Error(
      `RabbitMQ could not create probe queue ${queue}: ${created.status} ${created.body}`,
    );
  }

  const bound = await management(
    `/api/bindings/%2F/e/${encodeURIComponent(
      exchange,
    )}/q/${encodeURIComponent(queue)}`,
    {
      method: 'POST',
      body: JSON.stringify({ routing_key: routingKey, arguments: {} }),
    },
  );

  if (bound.status !== 201) {
    throw new Error(
      `RabbitMQ could not bind ${queue} to ${exchange}: ${bound.status} ${bound.body}`,
    );
  }

  return queue;
}

export async function deleteQueue(queue: string): Promise<void> {
  await management(
    `/api/queues/%2F/${encodeURIComponent(queue)}`,
    { method: 'DELETE' },
  );
}

export async function waitForQueueMessage(
  queue: string,
  predicate: (message: RabbitMessage) => boolean,
  timeoutMs = 60_000,
): Promise<RabbitMessage> {
  return waitFor(
    `message in ${queue}`,
    async () => {
      const messages = await queueMessages(queue, 100);
      return messages.find(predicate) ?? null;
    },
    timeoutMs,
    1_000,
  );
}

function jobIdOf(json: unknown): string | undefined {
  if (typeof json !== 'object' || json === null) {
    return undefined;
  }

  const jobId = (json as { job_id?: unknown }).job_id;
  return typeof jobId === 'string' ? jobId : undefined;
}

function parseJson(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
}
