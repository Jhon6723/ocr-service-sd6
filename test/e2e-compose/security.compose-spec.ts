import {
  aclParse,
  errorCodeOf,
  legacyParseBody,
} from './helpers/acl';
import { aclClient, apiUrl, ocrClient } from './helpers/env';
import { fixtureBase64 } from './helpers/fixtures';
import { fetchToken, request } from './helpers/http';
import { createJob, jobIdOf, newCorrelationId } from './helpers/jobs';

interface ErrorBody {
  error_code?: string;
}

describe('E2E Compose - seguridad con Keycloak real', () => {
  let ocrToken: string;
  let aclToken: string;

  beforeAll(async () => {
    [ocrToken, aclToken] = await Promise.all([
      fetchToken(ocrClient),
      fetchToken(aclClient),
    ]);
  });

  it('rechaza un token inválido en la API OCR', async () => {
    const response = await request(`${apiUrl}/v1/ocr/jobs`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer definitely-not-a-jwt',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        artifact_ref: 'e2e/invalid-token.pdf',
        external_reference: 'e2e-invalid-token',
      }),
    });

    expect(response.status).toBe(401);
    expect((response.json as ErrorBody).error_code).toBe('UNAUTHORIZED');
  });

  it('rechaza en la API OCR un token emitido para la superficie ACL', async () => {
    const response = await request(`${apiUrl}/v1/ocr/jobs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${aclToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        artifact_ref: 'e2e/cross-acl.pdf',
        external_reference: 'e2e-cross-acl',
      }),
    });

    expect([401, 403]).toContain(response.status);
    expect(['UNAUTHORIZED', 'FORBIDDEN']).toContain(
      (response.json as ErrorBody).error_code,
    );
  });

  it('rechaza en la ACL un token emitido para la superficie OCR', async () => {
    const response = await aclParse(
      ocrToken,
      legacyParseBody(fixtureBase64('text.pdf'), newCorrelationId('cross-ocr')),
    );

    expect([401, 403]).toContain(response.status);
    expect(['UNAUTHORIZED', 'FORBIDDEN']).toContain(
      errorCodeOf(response.json) ?? '',
    );
  });

  it('acepta un token válido de la superficie OCR y responde 202', async () => {
    const externalReference = newCorrelationId('security-valid');
    const response = await createJob(ocrToken, {
      artifact_ref: `e2e/${externalReference}.pdf`,
      external_reference: externalReference,
      correlation_id: externalReference,
    });

    expect(response.status).toBe(202);
    expect(jobIdOf(response.json)).toEqual(expect.any(String));
  });

  it('acepta un token válido de la ACL (hoy falla en el almacenamiento por B1)', async () => {
    const response = await aclParse(
      aclToken,
      legacyParseBody(fixtureBase64('text.pdf'), newCorrelationId('acl-valid')),
    );

    expect([200, 503]).toContain(response.status);
    if (response.status === 503) {
      expect(errorCodeOf(response.json)).toBe('ENGINE_UNAVAILABLE');
    }
  });
});
