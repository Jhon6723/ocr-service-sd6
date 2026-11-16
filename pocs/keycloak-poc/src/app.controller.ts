import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { AppService } from './app.service';

const issuer = 'http://localhost:8081/realms/paperless-ocr';
const jwks = createRemoteJWKSet(
  new URL(`${issuer}/protocol/openid-connect/certs`),
);

async function verifyAccess(
  authorization: string | undefined,
  audience: string,
  requiredScope: string,
) {
  const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];

  if (!token) {
    throw new UnauthorizedException('Bearer token required');
  }

  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ['RS256'],
    issuer,
    audience,
    requiredClaims: ['exp'],
  }).catch(() => {
    throw new UnauthorizedException('Invalid or expired access token');
  });

  const scopes =
    typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];

  if (!scopes.includes(requiredScope)) {
    throw new ForbiddenException('Required scope is missing');
  }

  return { allowed: true, audience, scope: requiredScope };
}

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('acl/check')
  checkAcl(@Headers('authorization') authorization?: string) {
    return verifyAccess(authorization, 'acl-api', 'acl');
  }

  @Get('ocr/check')
  checkOcr(@Headers('authorization') authorization?: string) {
    return verifyAccess(authorization, 'ocr-api', 'ocr');
  }
}
