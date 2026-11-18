/**
 * JWT/JWKS authentication configuration for the OCR HTTP surface (ADR-0012).
 *
 * Two key sources are supported so CI can validate real JWT signatures
 * without running a Keycloak container:
 *
 * - OCR_JWT_JWKS_URL: remote JWKS endpoint (Keycloak in compose/prod).
 * - OCR_JWT_JWKS_JSON: inline JWKS JSON document (local/test mode). The
 *   signature, issuer, audience, exp and scope checks still run for real;
 *   only the key material comes from the environment instead of HTTP.
 *
 * If neither is provided the configuration is considered absent and the
 * guard fails closed with 503 on every request — there is no
 * unauthenticated fallback.
 */
export interface AuthConfig {
  issuer: string;
  audience: string;
  jwksUrl?: string;
  jwksJson?: string;
}

export const DEFAULT_OCR_AUDIENCE = 'ocr-api';

export const AUTH_CONFIG = 'AUTH_CONFIG';

export function validateAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig | null {
  const issuer = env.OCR_JWT_ISSUER?.trim();
  const jwksUrl = env.OCR_JWT_JWKS_URL?.trim();
  const jwksJson = env.OCR_JWT_JWKS_JSON?.trim();

  if (!issuer && !jwksUrl && !jwksJson) {
    return null;
  }

  if (!issuer) {
    throw new Error(
      'OCR_JWT_ISSUER is required when OCR_JWT_JWKS_URL or OCR_JWT_JWKS_JSON is set',
    );
  }

  if (!jwksUrl && !jwksJson) {
    throw new Error(
      'OCR_JWT_JWKS_URL or OCR_JWT_JWKS_JSON is required when OCR_JWT_ISSUER is set',
    );
  }

  if (jwksJson) {
    try {
      const parsed: unknown = JSON.parse(jwksJson);
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        !Array.isArray((parsed as { keys?: unknown }).keys)
      ) {
        throw new Error('missing keys array');
      }
    } catch (error) {
      throw new Error(
        `OCR_JWT_JWKS_JSON must be a valid JWKS JSON document: ${(error as Error).message}`,
      );
    }
  }

  return {
    issuer,
    audience: env.OCR_JWT_AUDIENCE?.trim() || DEFAULT_OCR_AUDIENCE,
    jwksUrl: jwksUrl || undefined,
    jwksJson: jwksJson || undefined,
  };
}
