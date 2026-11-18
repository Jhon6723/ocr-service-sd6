import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  readCorrelationIdHeader,
  resolveCorrelationId,
} from './correlation-id';
import { runWithLogContext } from './log-context';

@Injectable()
export class LoggingMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    const correlationId = resolveCorrelationId(
      readCorrelationIdHeader(req.headers),
    );

    runWithLogContext({ correlationId }, next);
  }
}
