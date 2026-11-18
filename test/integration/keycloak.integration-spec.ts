import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';

/**
 * Real Keycloak integration for the JWT/JWKS guard (ADR-0012). The suite is
 * skipped unless the environment points at a running IdP:
 *
 *   KEYCLOAK_ISSUER            e.g. http://localhost:8081/realms/paperless-ocr
 *   KEYCLOAK_OCR_CLIENT_ID     confidential client allowed to call this API
 *   KEYCLOAK_OCR_CLIENT_SECRET
 *   KEYCLOAK_ACL_CLIENT_ID     confidential client of the OTHER surface
 *   KEYCLOAK_ACL_CLIENT_SECRET (used to prove cross-surface rejection)
 *
 * Tokens are fetched through the real client-credentials grant and the JWKS
 * comes from the real realm endpoint — nothing is mocked or pre-signed.
 */

const issuer = process.env.KEYCLOAK_ISSUER?.trim() ?? '';
const ocrClient = {
  id: process.env.KEYCLOAK_OCR_CLIENT_ID?.trim() ?? '',
  secret: process.env.KEYCLOAK_OCR_CLIENT_SECRET?.trim() ?? '',
};
const aclClient = {
  id: process.env.KEYCLOAK_ACL_CLIENT_ID?.trim() ?? '',
  secret: process.env.KEYCLOAK_ACL_CLIENT_SECRET?.trim() ?? '',
};

const ready =
  issuer.length > 0 &&
  ocrClient.id.length > 0 &&
  ocrClient.secret.length > 0 &&
  aclClient.id.length > 0 &&
  aclClient.secret.length > 0;

const maybeDescribe = ready ? describe : describe.skip;

async function fetchToken(client: {
  id: string;
  secret: string;
}): Promise<string> {
  const response = await fetch(
    `${issuer}/protocol/openid-connect/token`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: client.id,
        client_secret: client.secret,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Keycloak token endpoint rejected ${client.id}: HTTP ${response.status}. ` +
        'Check the client credentials and that the realm was imported.',
    );
  }

  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) {
    throw new Error('Keycloak returned no access_token');
  }
  return body.access_token;
}

maybeDescribe('Keycloak JWT/JWKS integration (real IdP)', () => {
  let app: INestApplication;
  let saved: NodeJS.ProcessEnv;

  beforeAll(async () => {
    saved = { ...process.env };
    process.env.OCR_JWT_ISSUER = issuer;
    process.env.OCR_JWT_AUDIENCE =
      process.env.OCR_JWT_AUDIENCE || 'ocr-api';
    process.env.OCR_JWT_JWKS_URL = `${issuer}/protocol/openid-connect/certs`;
    delete process.env.OCR_JWT_JWKS_JSON;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, saved);
  });

  it('accepts a real token issued for the ocr surface', async () => {
    const token = await fetchToken(ocrClient);

    const response = await request(app.getHttpServer())
      .post('/v1/ocr/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({
        artifact_ref: 'documents/sample.pdf',
        external_reference: 'keycloak-it',
      });

    expect(response.status).toBe(202);
    expect(response.body.status).toBe('QUEUED');
  });

  it('rejects a real token issued for the acl surface (defense in depth)', async () => {
    const aclToken = await fetchToken(aclClient);

    const response = await request(app.getHttpServer())
      .get('/v1/ocr/jobs/any-job')
      .set('Authorization', `Bearer ${aclToken}`);

    expect(response.status).toBe(401);
    expect(response.body.error_code).toBe('UNAUTHORIZED');
  });

  it('rejects requests without a token', async () => {
    const response = await request(app.getHttpServer()).get(
      '/v1/ocr/jobs/any-job',
    );

    expect(response.status).toBe(401);
    expect(response.body.error_code).toBe('UNAUTHORIZED');
  });
});
