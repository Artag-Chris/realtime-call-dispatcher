import { Controller, Post, Body, Headers, Req, Res, Inject, HttpStatus } from '@nestjs/common';
import { Request, Response } from 'express';
import { CallDispatcherService } from '../application/call-dispatcher.service';

@Controller('api/webhooks')
export class WebhooksController {
  constructor(@Inject(CallDispatcherService) private readonly dispatcher: CallDispatcherService) {}

  @Post('simulator')
  async handleSimulatorWebhook(
    @Body() payload: Record<string, unknown>,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const result = await this.dispatcher.ingestWebhook('simulator', payload ?? {}, headers, url);
    return res
      .status(result.deduplicated ? HttpStatus.OK : HttpStatus.ACCEPTED)
      .json(result);
  }

  @Post('twilio')
  async handleTwilioWebhook(
    @Body() payload: Record<string, unknown>,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const url =
      process.env.TWILIO_WEBHOOK_URL ||
      `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const result = await this.dispatcher.ingestWebhook('twilio', payload ?? {}, headers, url);
    return res
      .status(result.deduplicated ? HttpStatus.OK : HttpStatus.ACCEPTED)
      .json(result);
  }
}
