import { execInService } from './docker';

export interface AclResponse {
  status: number;
  body: string;
  json: unknown;
  ms: number;
}

export interface LegacyParseBody {
  filename: string;
  mime_type: string;
  document_base64: string;
  external_reference: string;
  correlation_id: string;
  /** Bloque opaco reenviado al job OCR y luego a OcrCompleted.metadata. */
  metadata?: Record<string, unknown>;
}

const ACL_PARSE_SCRIPT = [
  "const token = process.env.E2E_TOKEN || '';",
  "const body = process.env.E2E_BODY || '{}';",
  'const started = Date.now();',
  "fetch('http://localhost:3000/acl/v1/parse', {",
  "  method: 'POST',",
  "  headers: {",
  "    'content-type': 'application/json',",
  "    authorization: 'Bearer ' + token,",
  '  },',
  '  body,',
  '})',
  '  .then(async (response) => {',
  '    const text = await response.text();',
  '    process.stdout.write(',
  '      JSON.stringify({',
  '        status: response.status,',
  '        body: text,',
  '        ms: Date.now() - started,',
  '      }),',
  '    );',
  '  })',
  '  .catch((error) => {',
  '    process.stdout.write(',
  '      JSON.stringify({',
  '        status: 0,',
  '        body: String(error),',
  '        ms: Date.now() - started,',
  '      }),',
  '    );',
  '    process.exitCode = 1;',
  '  });',
].join('\n');

export function legacyParseBody(
  documentBase64: string,
  externalReference: string,
): LegacyParseBody {
  return {
    filename: `${externalReference}.pdf`,
    mime_type: 'application/pdf',
    document_base64: documentBase64,
    external_reference: externalReference,
    correlation_id: externalReference,
  };
}

export function errorCodeOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }

  const record = body as {
    error_code?: unknown;
    error?: { code?: unknown };
  };

  if (typeof record.error_code === 'string') {
    return record.error_code;
  }

  return typeof record.error?.code === 'string'
    ? record.error.code
    : undefined;
}

export function aclParse(
  token: string,
  body: LegacyParseBody,
): AclResponse {
  const output = execInService(
    'acl',
    ['node', '-e', ACL_PARSE_SCRIPT],
    {
      E2E_TOKEN: token,
      E2E_BODY: JSON.stringify(body),
    },
  );
  const parsed = JSON.parse(output) as {
    status?: unknown;
    body?: unknown;
    ms?: unknown;
  };

  if (
    typeof parsed.status !== 'number' ||
    typeof parsed.body !== 'string' ||
    typeof parsed.ms !== 'number'
  ) {
    throw new Error(`Unexpected ACL exec response: ${output}`);
  }

  return {
    status: parsed.status,
    body: parsed.body,
    json: parseJson(parsed.body),
    ms: parsed.ms,
  };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}
