export type OcrEngineKind = 'scribe' | 'mock';

export interface PocConfig {
  port: number;
  aclToken: string;
  ocrToken: string;
  ocrApiUrl: string;
  pollIntervalMs: number;
  aclTimeoutMs: number;
  ocrMockDelayMs: number;
  ocrMaxFileBytes: number;
  ocrEngine: OcrEngineKind;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PocConfig {
  const port = Number(env.PORT ?? 3010);
  const rawEngine = (env.OCR_ENGINE ?? 'scribe').toLowerCase();
  const ocrEngine: OcrEngineKind = rawEngine === 'mock' ? 'mock' : 'scribe';
  return {
    port,
    // PoC-only defaults. Real deployments get tokens from the IdP (client credentials).
    aclToken: env.ACL_BEARER_TOKEN ?? 'poc-acl-token',
    ocrToken: env.OCR_BEARER_TOKEN ?? 'poc-ocr-token',
    // The ACL calls the OCR service over real HTTP to prove the wire contract.
    // In this PoC both surfaces live in the same process, so the default points back to itself.
    ocrApiUrl: env.OCR_API_URL ?? `http://127.0.0.1:${port}`,
    pollIntervalMs: Number(env.ACL_POLL_INTERVAL_MS ?? 250),
    aclTimeoutMs: Number(env.ACL_TIMEOUT_MS ?? 60000),
    ocrMockDelayMs: Number(env.OCR_MOCK_DELAY_MS ?? 800),
    ocrMaxFileBytes: Number(env.OCR_MAX_FILE_BYTES ?? 10 * 1024 * 1024),
    ocrEngine,
  };
}
