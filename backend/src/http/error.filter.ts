import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, errors } from './errors';

/** Gives every error the same shape, including the ones NestJS throws itself. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const apiError = this.toApiError(error);
    response.status(apiError.status).set(apiError.headers).json(apiError.body);
  }

  private toApiError(error: unknown): ApiError {
    if (error instanceof ApiError) return error;
    if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status === 404) return new ApiError(404, 'NOT_FOUND', 'This path does not exist');
      if (status < 500) return new ApiError(status, 'INVALID_REQUEST', error.message);
    }
    const { statusCode, code } = error as { statusCode?: number; code?: string };
    // Express refuses some requests itself, for example a body that is too large (413).
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return new ApiError(statusCode, 'INVALID_REQUEST', (error as Error).message);
    }
    // PostgreSQL cannot store the NUL character. Only a client can send one.
    if (code === '22021') return errors.invalidRequest('The request has characters that are not allowed');
    this.log.error(error instanceof Error ? error.stack : error);
    return new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side');
  }
}
