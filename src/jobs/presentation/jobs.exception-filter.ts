import type {
  ArgumentsHost,
  ExceptionFilter,
} from '@nestjs/common';
import {
  BadRequestException,
  Catch,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { JobNotFoundError } from '../application/errors/job-not-found.error';
import { JobNotProcessableError } from '../application/errors/job-not-processable.error';
import { JobResultNotReadyError } from '../application/errors/job-result-not-ready.error';
import { JobStatus } from '../domain/enums/job-status.enum';
import type { ErrorResponse } from './dto/job-response.dto';
import { toPublicStatus } from './mappers/job-response.mapper';

@Catch()
export class JobsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof JobNotFoundError) {
      this.send(response, HttpStatus.NOT_FOUND, {
        statusCode: HttpStatus.NOT_FOUND,
        error_code: 'JOB_NOT_FOUND',
        message: exception.message,
      });
      return;
    }

    if (exception instanceof JobResultNotReadyError) {
      this.send(response, HttpStatus.CONFLICT, {
        statusCode: HttpStatus.CONFLICT,
        error_code: this.resultErrorCode(exception.status),
        message: exception.message,
        status: toPublicStatus(exception.status),
      });
      return;
    }

    if (exception instanceof JobNotProcessableError) {
      this.send(response, HttpStatus.CONFLICT, {
        statusCode: HttpStatus.CONFLICT,
        error_code: 'JOB_NOT_PROCESSABLE',
        message: exception.message,
        status: toPublicStatus(exception.status),
      });
      return;
    }

    if (exception instanceof BadRequestException) {
      this.send(response, HttpStatus.BAD_REQUEST, {
        statusCode: HttpStatus.BAD_REQUEST,
        error_code: 'INVALID_REQUEST',
        message: this.httpMessage(exception),
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      this.send(response, status, {
        statusCode: status,
        error_code: this.httpErrorCode(exception),
        message: this.httpMessage(exception),
      });
      return;
    }

    this.send(response, HttpStatus.INTERNAL_SERVER_ERROR, {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error_code: 'INTERNAL',
      message: 'Internal server error',
    });
  }

  private resultErrorCode(status: JobStatus): string {
    return status === JobStatus.Pending ||
      status === JobStatus.Queued ||
      status === JobStatus.Processing
      ? 'RESULT_NOT_READY'
      : 'RESULT_NOT_AVAILABLE';
  }

  private httpErrorCode(exception: HttpException): string {
    const response = exception.getResponse();

    if (typeof response === 'object' && response !== null) {
      const errorCode = (response as { error_code?: unknown }).error_code;

      if (typeof errorCode === 'string') {
        return errorCode;
      }
    }

    return 'HTTP_ERROR';
  }

  private httpMessage(exception: HttpException): string {
    const response = exception.getResponse();

    if (typeof response === 'string') {
      return response;
    }

    if (typeof response === 'object' && response !== null) {
      const message = (response as { message?: unknown }).message;

      if (Array.isArray(message)) {
        return message.map(String).join(', ');
      }

      if (typeof message === 'string') {
        return message;
      }
    }

    return exception.message;
  }

  private send(response: Response, status: number, body: ErrorResponse): void {
    response.status(status).json(body);
  }
}
