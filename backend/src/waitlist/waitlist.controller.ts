import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import { UserId } from '../http/request-headers';
import { WaitlistService } from './waitlist.service';

@Controller()
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Post('events/:eventId/waitlist')
  join(@UserId() userId: string, @Param('eventId') eventId: string, @Body() body: unknown) {
    return this.waitlist.join(userId, eventId, body);
  }

  @Delete('waitlist/:entryId')
  @HttpCode(204)
  leave(@UserId() userId: string, @Param('entryId') entryId: string): Promise<void> {
    return this.waitlist.leave(userId, entryId);
  }
}
