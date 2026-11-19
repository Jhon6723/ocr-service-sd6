import type { ClientCredentials } from './env';
import { keycloakTokenUrl } from './env';

export interface HttpResponse {
  status: number;
  body: string;
  json: unknown;
  ms: number;
}

export async function request(
  url: string,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<HttpResponse> {
  const started = Date.now();
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  const json = parseJson(body);

  return {
    status: response.status,
    body,
    json,
    ms: Date.now() - started,
  };
}

export async function fetchToken(
  client: ClientCredentials,
): Promise<string> {
  const response = await request(keycloakTokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: client.id,
      client_secret: client.secret,
      scope: client.scope,
    }).toString(),
  });

  if (response.status !== 200) {
    throw new Error(
      `Keycloak rejected ${client.id} with HTTP ${response.status}: ${response.body}`,
    );
  }

  const body = response.json as { access_token?: unknown } | undefined;
  if (typeof body?.access_token !== 'string') {
    throw new Error(
      `Keycloak returned no access_token for ${client.id}`,
    );
  }

  return body.access_token;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}
