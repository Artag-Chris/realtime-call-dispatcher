import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import { AgentManagementService } from '../application/agent-management.service';
import { CallDispatcherService } from '../application/call-dispatcher.service';
import { AgentStatus } from '../domain/enums/call-status.enum';

@Controller('api/agents')
export class AgentsController {
  constructor(
    @Inject(AgentManagementService) private readonly agentsService: AgentManagementService,
    @Inject(CallDispatcherService) private readonly dispatcher: CallDispatcherService,
  ) {}

  @Get()
  async findAll() {
    return this.agentsService.findAll();
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.agentsService.findById(id);
  }

  @Post()
  async create(
    @Body()
    body: {
      name: string;
      email: string;
      status?: AgentStatus;
      campaigns: string[];
      verticals: string[];
    },
  ) {
    if (!body?.name || !body?.email) {
      throw new BadRequestException('name and email are required');
    }
    return this.agentsService.create({
      name: body.name.trim(),
      email: body.email.trim().toLowerCase(),
      status: body.status ?? AgentStatus.AVAILABLE,
      campaigns: Array.isArray(body.campaigns) ? body.campaigns : [],
      verticals: Array.isArray(body.verticals) ? body.verticals : [],
    });
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      status?: AgentStatus;
      campaigns?: string[];
      verticals?: string[];
    },
  ) {
    return this.agentsService.update(id, body);
  }

  @Patch(':id/status')
  async setStatus(@Param('id') id: string, @Body() body: { status: AgentStatus }) {
    if (!body?.status || !Object.values(AgentStatus).includes(body.status)) {
      throw new BadRequestException('Valid status (AVAILABLE | BUSY | OFFLINE) is required');
    }
    return this.agentsService.setStatus(id, body.status);
  }

  @Post(':id/disconnect')
  async simulateDisconnect(@Param('id') id: string) {
    return this.dispatcher.handleAgentDisconnected(id);
  }
}
