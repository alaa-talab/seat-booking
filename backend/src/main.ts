import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { ApiModule } from './api.module';
import { env } from './config';
import { ErrorFilter } from './http/error.filter';

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule);
  app.useGlobalFilters(new ErrorFilter());
  app.disable('x-powered-by');
  app.disable('etag');
  // The web page runs on another port, so the browser needs CORS. Without `exposedHeaders`
  // the page could not read Retry-After.
  app.enableCors({
    origin: true,
    allowedHeaders: ['Content-Type', 'X-User-Id', 'Idempotency-Key'],
    exposedHeaders: ['Retry-After', 'X-Instance'],
    maxAge: 7200,
  });
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.set({ 'X-Instance': env.instance(), 'Cache-Control': 'no-store' });
    next();
  });
  app.enableShutdownHooks();
  // nginx keeps connections open for 60 s. This must be longer, or the API could close a connection
  // at the moment nginx uses it again, and the user would see a 502.
  app.getHttpServer().keepAliveTimeout = 75_000;
  await app.listen(env.port(), '0.0.0.0');
}

void main();
