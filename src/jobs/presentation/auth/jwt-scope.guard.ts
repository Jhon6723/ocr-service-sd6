import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
} from 'jose';
import type { JWTVerifyGetKey, JWTPayload } from 'jose';
import type { AuthConfig } from '../../../shared/config/auth.config';
import { AUTH_CONFIG } from '../../../shared/config/auth.config';
import { REQUIRED_SCOPE_KEY } from './required-scope.decorator';

interface AuthenticatedRequest extends Request {
  caller?: { sub?: string; clientId?: string };
}

/**
 * JWT/JWKS scope guard for the OCR HTTP surface (ADR-0012). Validates the
 * RS256 signature against the realm JWKS and checks issuer, audience,
 * expiry and the scope declared by @RequiredScope. Fails closed: missing
 * or invalid credentials get 401, a missing scope gets 403 and an
 * unconfigured key source gets 503 instead of an auth bypass.
 */
@Injectable()
export class JwtScopeGuard implements CanActivate {
  private jwks?: JWTVerifyGetKey;

  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig | null,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredScope = this.reflector.getAllAndOverride<string>(
      REQUIRED_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredScope) {
      throw new InternalServerErrorException(
        'route requires JwtScopeGuard but declares no required scope',
      );
    }

    if (!this.config) {
      throw new HttpException(
        {
          error_code: 'AUTH_NOT_CONFIGURED',
          message:
            'JWT key material is not configured (OCR_JWT_JWKS_URL or OCR_JWT_JWKS_JSON)',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.headers.authorization?.match(
      /^Bearer (\S+)$/i,
    )?.[1];

    if (!token) {
      throw this.unauthorized('missing or malformed bearer token');
    }

    const payload = await this.verify(token);
    const scopes =
      typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];

    if (!scopes.includes(requiredScope)) {
      throw new HttpException(
        {
          error_code: 'FORBIDDEN',
          message: `required scope '${requiredScope}' is missing`,
        },
        HttpStatus.FORBIDDEN,
      );
    }

    request.caller = {
      sub: payload.sub,
      clientId: this.clientId(payload),
    };

    return true;
  }

  private async verify(token: string): Promise<JWTPayload> {
    const config = this.config;
    if (!config) {
      throw new InternalServerErrorException('auth config missing');
    }

    try {
      const { payload } = await jwtVerify(token, this.resolveJwks(config), {
        algorithms: ['RS256'],
        issuer: config.issuer,
        audience: config.audience,
        requiredClaims: ['exp'],
      });
      return payload;
    } catch {
      throw this.unauthorized('invalid or expired access token');
    }
  }

  private resolveJwks(config: AuthConfig): JWTVerifyGetKey {
    if (!this.jwks) {
      this.jwks = config.jwksJson
        ? createLocalJWKSet(JSON.parse(config.jwksJson))
        : createRemoteJWKSet(new URL(config.jwksUrl as string));
    }
    return this.jwks;
  }

  private clientId(payload: JWTPayload): string | undefined {
    const azp = payload.azp;
    if (typeof azp === 'string') return azp;
    const clientId = (payload as { client_id?: unknown }).client_id;
    if (typeof clientId === 'string') return clientId;
    return payload.sub;
  }

  private unauthorized(message: string): HttpException {
    return new HttpException(
      { error_code: 'UNAUTHORIZED', message },
      HttpStatus.UNAUTHORIZED,
    );
  }
}
