import { Body, Controller, Delete, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { errors } from '../http/errors';
import { IdempotencyKey, UserId } from '../http/request-headers';
import { type Answer, Idempotency, answer, identify } from '../idempotency/idempotency';
import { RateLimiter } from '../rate-limit/rate-limiter';
import { Releases } from '../releases/releases';
import { HoldsService } from './holds.service';

@Controller()
export class HoldsController {
  constructor(
    private readonly holds: HoldsService,
    private readonly idempotency: Idempotency,
    private readonly rateLimiter: RateLimiter,
    private readonly releases: Releases,
  ) {}

  @Post('events/:eventId/holds')
  async create(
    @UserId() userId: string,
    @IdempotencyKey() key: string | undefined,
    @Param('eventId') eventId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ) {
    const request = identify(userId, key, `/events/${eventId}/holds`, body);

    // 1. A replay is answered first: it does nothing new, so it does not count for the rate limit.
    const stored = await this.idempotency.findAnswer(request);
    if (stored) return this.send(response, stored);

    // 2. R8. If Redis is down we refuse: the limit has no exceptions.
    const limit = await this.rateLimiter.take(userId, key && `key:${key}`).catch(() => {
      throw errors.unavailable();
    });
    if (!limit.allowed) throw errors.rateLimited(limit.retryAfterSeconds);

    // 3. The user's previous hold may be past its time while no worker has processed it yet.
    await this.releases.expireOverdueHoldOf(userId, eventId);

    // 4. The hold and its stored answer, in one transaction.
    this.send(
      response,
      await this.idempotency.run(request, async (tx) => answer(201, await this.holds.create(tx, userId, eventId, body))),
    );
  }

  @Post('holds/:holdId/confirm')
  async confirm(
    @UserId() userId: string,
    @IdempotencyKey() key: string | undefined,
    @Param('holdId') holdId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ) {
    const request = identify(userId, key, `/holds/${holdId}/confirm`, body);
    this.send(
      response,
      await this.idempotency.run(request, async (tx) => answer(200, await this.holds.confirm(tx, userId, holdId))),
    );
  }

  @Delete('holds/:holdId')
  @HttpCode(204)
  cancel(@UserId() userId: string, @Param('holdId') holdId: string): Promise<void> {
    return this.holds.cancel(userId, holdId);
  }

  private send = (response: Response, { status, body }: Answer) =>
    response.status(status).type('application/json').send(body);
}
