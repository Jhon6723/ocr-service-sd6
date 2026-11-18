import { randomUUID } from 'crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { KeyLike } from 'jose';

/**
 * Test helper for the local JWT validation mode (OCR_JWT_JWKS_JSON). It
 * generates an ephemeral RSA keypair, exposes the public key as an inline
 * JWKS and signs real RS256 tokens, so signature/issuer/audience/expiry/
 * scope checks run for real without a Keycloak container.
 */
export const TEST_ISSUER = 'http://keycloak.test/realms/paperless-ocr';
export const TEST_AUDIENCE = 'ocr-api';

export interface TestAuth {
  privateKey: KeyLike;
  jwksJson: string;
}

export interface TestTokenOptions {
  scope?: string;
  issuer?: string;
  audience?: string;
  expiresInSeconds?: number;
  sub?: string;
  azp?: string;
}

export async function createTestAuth(): Promise<TestAuth> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-key';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  return { privateKey, jwksJson: JSON.stringify({ keys: [jwk] }) };
}

export function applyTestAuthEnv(auth: TestAuth): void {
  process.env.OCR_JWT_ISSUER = TEST_ISSUER;
  process.env.OCR_JWT_AUDIENCE = TEST_AUDIENCE;
  process.env.OCR_JWT_JWKS_JSON = auth.jwksJson;
  delete process.env.OCR_JWT_JWKS_URL;
}

export function clearTestAuthEnv(): void {
  delete process.env.OCR_JWT_ISSUER;
  delete process.env.OCR_JWT_AUDIENCE;
  delete process.env.OCR_JWT_JWKS_JSON;
  delete process.env.OCR_JWT_JWKS_URL;
}

export async function signTestToken(
  auth: TestAuth,
  options: TestTokenOptions = {},
): Promise<string> {
  return new SignJWT({
    scope: options.scope ?? 'ocr',
    ...(options.azp ? { azp: options.azp } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(options.issuer ?? TEST_ISSUER)
    .setAudience(options.audience ?? TEST_AUDIENCE)
    .setSubject(options.sub ?? `service-account-${randomUUID()}`)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(
      Math.floor(Date.now() / 1000) + (options.expiresInSeconds ?? 300),
    )
    .sign(auth.privateKey);
}
