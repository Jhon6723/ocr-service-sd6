import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { RequireScope, ScopeGuard } from '../auth/scope.guard';
import { AclService, AclTranslationError } from './acl.service';
import { LegacyParseRequest } from './legacy.types';
import { OcrApiError } from './ocr-client';

/**
 * Legacy-facing surface of the ACL.
 * The thin parser plugin in the monolith calls POST /acl/v1/parse and gets a
 * synchronous-looking result; all async job mechanics stay behind the ACL.
 */
@Controller('acl/v1')
@UseGuards(ScopeGuard)
@RequireScope('acl')
export class AclController {
  constructor(private readonly acl: AclService) {}

  @Post('parse')
  @HttpCode(200)
  async parse(@Body() body: LegacyParseRequest) {
    try {
      return await this.acl.parse(body);
    } catch (e) {
      if (e instanceof AclTranslationError) {
        throw new HttpException(
          { error: { code: e.code, message: e.message } },
          e.httpStatus,
        );
      }
      if (e instanceof OcrApiError) {
        throw new HttpException(
          { error: { code: e.code, message: e.message } },
          e.httpStatus,
        );
      }
      throw e;
    }
  }
}
