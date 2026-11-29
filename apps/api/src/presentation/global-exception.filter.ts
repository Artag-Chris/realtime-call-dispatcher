import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';

/**
 * Translates PostgreSQL constraint/syntax errors into clean HTTP responses
 * so malformed IDs or duplicate unique keys never leak raw 500 errors.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      response.status(status).json(
        typeof body === 'string' ? { statusCode: status, message: body } : body,
      );
      return;
    }

    const pgErr = exception as { code?: string; detail?: string; message?: string };

    // PostgreSQL 22P02: invalid_text_representation (e.g. malformed UUID)
    if (pgErr?.code === '22P02') {
      response.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        error: 'Bad Request',
        message: 'Invalid identifier format (expected UUID)',
      });
      return;
    }

    // PostgreSQL 23505: unique_violation (e.g. duplicate agent email)
    if (pgErr?.code === '23505') {
      response.status(HttpStatus.CONFLICT).json({
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: pgErr.detail || 'Resource already exists (unique constraint violation)',
      });
      return;
    }

    this.logger.error(`Unhandled exception: ${pgErr?.message || String(exception)}`);
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'Internal Server Error',
      message: 'Unexpected server error',
    });
  }
}
