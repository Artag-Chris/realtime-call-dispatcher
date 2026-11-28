import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import { CallDispatcherService } from '../application/call-dispatcher.service';

@Controller('api/calls')
export class CallsController {
  constructor(@Inject(CallDispatcherService) private readonly dispatcher: CallDispatcherService) {}

  @Get()
  async findAll(@Query('limit') limit?: string) {
    const parsed = limit ? Math.min(Math.max(Number(limit), 1), 1000) : 100;
    return this.dispatcher.listCalls(parsed);
  }

  @Post('simulate-burst')
  async simulateBurst(
    @Body() body: { count?: number; campaign?: string; vertical?: string },
  ) {
    return this.dispatcher.simulateBurst(body ?? {});
  }

  @Post('reset')
  async resetCalls() {
    return this.dispatcher.resetDemoCalls();
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.dispatcher.getCallDetails(id);
  }

  @Post(':id/accept')
  async accept(@Param('id') id: string, @Body() body: { agentId: string }) {
    if (!body?.agentId) {
      throw new BadRequestException('agentId is required');
    }
    return this.dispatcher.claimCall(id, body.agentId);
  }

  @Post(':id/reject')
  async reject(@Param('id') id: string, @Body() body: { agentId: string }) {
    if (!body?.agentId) {
      throw new BadRequestException('agentId is required');
    }
    return this.dispatcher.rejectCall(id, body.agentId);
  }

  @Post(':id/bridge')
  async bridge(@Param('id') id: string) {
    return this.dispatcher.bridgeCall(id);
  }

  @Post(':id/complete')
  async complete(@Param('id') id: string) {
    return this.dispatcher.completeCall(id);
  }

  @Post(':id/hangup')
  async hangup(@Param('id') id: string) {
    return this.dispatcher.hangupCall(id);
  }

  @Post(':id/simulate-race')
  async simulateRace(@Param('id') id: string, @Body() body: { agentIds: string[] }) {
    if (!Array.isArray(body?.agentIds) || body.agentIds.length < 2) {
      throw new BadRequestException('Provide at least 2 agentIds to simulate a race condition');
    }
    return this.dispatcher.simulateRace(id, body.agentIds);
  }
}
