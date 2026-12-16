import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { errors } from './errors';

/**
 * HTTP headers cannot carry Arabic letters, so the web page sends the name percent-encoded
 * and it is decoded here. A plain name passes through unchanged.
 */
export function parseUserId(header: string | undefined): string {
  let name = header ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not valid percent-encoding, for example "100%": use the name as it is.
  }
  name = name.trim();
  if (!name) throw errors.invalidRequest('The X-User-Id header is required');
  if ([...name].length > 50) throw errors.invalidRequest('X-User-Id can have at most 50 characters');
  if (/\p{Cc}/u.test(name)) throw errors.invalidRequest('X-User-Id has characters that are not allowed');
  return name;
}

export const UserId = createParamDecorator((_: unknown, context: ExecutionContext) =>
  parseUserId(context.switchToHttp().getRequest<Request>().header('X-User-Id')),
);

export const IdempotencyKey = createParamDecorator((_: unknown, context: ExecutionContext): string | undefined => {
  const key = context.switchToHttp().getRequest<Request>().header('Idempotency-Key');
  if (key !== undefined && (key.length === 0 || key.length > 255)) {
    throw errors.invalidRequest('Idempotency-Key must have 1 to 255 characters');
  }
  return key;
});
