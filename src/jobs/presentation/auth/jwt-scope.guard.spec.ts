import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthConfig } from '../../../shared/config/auth.config';
import {
  TEST_AUDIENCE,
  TEST_ISSUER,
  createTestAuth,
  signTestToken,
} from '../../../../test/helpers/test-auth';
import { JwtScopeGuard } from './jwt-scope.guard';

function httpContext(authorization?: string): ExecutionContext {
  const request = { headers: { authorization } } as Request;
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function reflectorWithScope(scope: string | undefined): Reflector {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockReturnValue(scope as string);
  return reflector;
}

describe('JwtScopeGuard', () => {
  const config = (jwksJson: string): AuthConfig => ({
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
    jwksJson,
  });

  it('allows a valid token with the required scope and exposes the caller', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope('ocr'),
      config(auth.jwksJson),
    );
    const context = httpContext(
      `Bearer ${await signTestToken(auth, { azp: 'acl-service' })}`,
    );

    await expect(guard.canActivate(context)).resolves.toBe(true);

    const request = context.switchToHttp().getRequest<Request & {
      caller?: { clientId?: string };
    }>();
    expect(request.caller?.clientId).toBe('acl-service');
  });

  it('rejects a missing or malformed bearer token with 401', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope('ocr'),
      config(auth.jwksJson),
    );

    for (const context of [
      httpContext(),
      httpContext('Basic abc'),
      httpContext('Bearer '),
    ]) {
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        status: 401,
        response: { error_code: 'UNAUTHORIZED' },
      });
    }
  });

  it('rejects an expired token with 401', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope('ocr'),
      config(auth.jwksJson),
    );
    const token = await signTestToken(auth, { expiresInSeconds: -60 });

    await expect(
      guard.canActivate(httpContext(`Bearer ${token}`)),
    ).rejects.toMatchObject({
      status: 401,
      response: { error_code: 'UNAUTHORIZED' },
    });
  });

  it('rejects a token with wrong issuer or audience with 401', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope('ocr'),
      config(auth.jwksJson),
    );

    for (const token of [
      await signTestToken(auth, { issuer: 'http://evil/realms/x' }),
      await signTestToken(auth, { audience: 'acl-api' }),
    ]) {
      await expect(
        guard.canActivate(httpContext(`Bearer ${token}`)),
      ).rejects.toMatchObject({ status: 401 });
    }
  });

  it('rejects a token missing the required scope with 403', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope('ocr'),
      config(auth.jwksJson),
    );
    const token = await signTestToken(auth, { scope: 'acl' });

    await expect(
      guard.canActivate(httpContext(`Bearer ${token}`)),
    ).rejects.toMatchObject({
      status: 403,
      response: { error_code: 'FORBIDDEN' },
    });
  });

  it('fails closed with 503 when no key material is configured', async () => {
    const guard = new JwtScopeGuard(reflectorWithScope('ocr'), null);

    await expect(
      guard.canActivate(httpContext('Bearer whatever')),
    ).rejects.toMatchObject({
      status: 503,
      response: { error_code: 'AUTH_NOT_CONFIGURED' },
    });
  });

  it('fails when the route declares no required scope', async () => {
    const auth = await createTestAuth();
    const guard = new JwtScopeGuard(
      reflectorWithScope(undefined),
      config(auth.jwksJson),
    );

    await expect(
      guard.canActivate(httpContext('Bearer whatever')),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
