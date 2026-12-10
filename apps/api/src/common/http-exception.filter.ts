import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { InvalidTransitionError } from '../orders/domain/order-state-machine';
import { DomainError } from './errors';

interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/** Maps every error to one response shape: { error: { code, message, details? } }. */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const [status, body] = this.toResponse(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(status).json(body);
  }

  private toResponse(exception: unknown): [number, ErrorBody] {
    if (exception instanceof DomainError) {
      return [exception.httpStatus, { error: { code: exception.code, message: exception.message, details: exception.details } }];
    }
    // Defence in depth: services check transitions explicitly, but an unchecked one must
    // still surface as a conflict, never as a 500.
    if (exception instanceof InvalidTransitionError) {
      return [
        HttpStatus.CONFLICT,
        { error: { code: 'INVALID_STATE', message: exception.message, details: { event: exception.event, paymentStatus: exception.from } } },
      ];
    }
    if (exception instanceof ZodError) {
      return [
        HttpStatus.BAD_REQUEST,
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
        },
      ];
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return [status, { error: { code: HttpStatus[status] ?? 'HTTP_ERROR', message: exception.message } }];
    }
    return [HttpStatus.INTERNAL_SERVER_ERROR, { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } }];
  }
}
