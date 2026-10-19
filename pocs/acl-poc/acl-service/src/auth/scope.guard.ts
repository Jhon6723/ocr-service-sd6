import {
    CanActivate,
    ExecutionContext,
    Inject,
    Injectable,
    SetMetadata,
    UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';

export type TokenScope = 'acl' | 'ocr';

export const RequireScope = (scope: TokenScope) =>
  SetMetadata('tokenScope', scope);

/**
 * PoC stand-in for client-credentials authentication.
 *
 * Each surface expects a static bearer token instead of a JWT issued by an
 * IdP: `Authorization: Bearer <ACL_BEARER_TOKEN | OCR_BEARER_TOKEN>`.
 * The scope decorator decides which token a route accepts, so a token valid
 * for the legacy-facing ACL is not valid for the OCR service API.
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(POC_CONFIG) private readonly config: PocConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const scope = this.reflector.getAllAndOverride<TokenScope>('tokenScope', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!scope) {
      return true;
    }
    const request = context.switchToHttp().getRequest();
    const header: string | undefined = request.headers['authorization'];
    const expected =
      scope === 'acl' ? this.config.aclToken : this.config.ocrToken;
    if (header !== `Bearer ${expected}`) {
      throw new UnauthorizedException({
        error: {
          code: 'UNAUTHORIZED',
          message: `Missing or invalid ${scope} bearer token`,
        },
      });
    }
    return true;
  }
}
