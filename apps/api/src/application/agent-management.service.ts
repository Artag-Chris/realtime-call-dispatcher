import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import {
  AGENT_REPOSITORY_PORT,
  AgentRepositoryPort,
  REALTIME_GATEWAY_PORT,
  RealtimeGatewayPort,
} from '../domain/ports';
import { Agent, CreateAgentInput, UpdateAgentInput } from '../domain/entities/agent.entity';
import { AgentStatus } from '../domain/enums/call-status.enum';
import { CallDispatcherService } from './call-dispatcher.service';
import { MetricsService } from './metrics.service';

@Injectable()
export class AgentManagementService {
  constructor(
    @Inject(AGENT_REPOSITORY_PORT) private readonly agentRepo: AgentRepositoryPort,
    @Inject(REALTIME_GATEWAY_PORT) private readonly realtime: RealtimeGatewayPort,
    @Inject(CallDispatcherService) private readonly dispatcher: CallDispatcherService,
    @Inject(MetricsService) private readonly metricsService: MetricsService,
  ) {}

  async create(input: CreateAgentInput): Promise<Agent> {
    const agent = await this.agentRepo.create(input);
    this.realtime.emitAgentUpdated(agent);
    if (agent.status === AgentStatus.AVAILABLE) {
      await this.dispatcher.dispatchQueuedCallIfAny(agent.campaigns, agent.verticals);
    }
    void this.metricsService.getSnapshot().then((s) => this.realtime.emitMetricsSnapshot(s));
    return agent;
  }

  async findAll(): Promise<Agent[]> {
    return this.agentRepo.findAll();
  }

  async findById(id: string): Promise<Agent> {
    const agent = await this.agentRepo.findById(id);
    if (!agent) throw new NotFoundException(`Agent ${id} not found`);
    return agent;
  }

  async update(id: string, input: UpdateAgentInput): Promise<Agent> {
    const updated = await this.agentRepo.update(id, input);
    if (!updated) throw new NotFoundException(`Agent ${id} not found`);
    this.realtime.emitAgentUpdated(updated);
    if (updated.status === AgentStatus.AVAILABLE) {
      await this.dispatcher.dispatchQueuedCallIfAny(updated.campaigns, updated.verticals);
    }
    void this.metricsService.getSnapshot().then((s) => this.realtime.emitMetricsSnapshot(s));
    return updated;
  }

  async setStatus(id: string, status: AgentStatus): Promise<Agent> {
    if (status === AgentStatus.OFFLINE) {
      await this.dispatcher.handleAgentDisconnected(id);
      return this.findById(id);
    }
    const updated = await this.agentRepo.setStatus(id, status);
    if (!updated) throw new NotFoundException(`Agent ${id} not found`);
    this.realtime.emitAgentUpdated(updated);
    if (status === AgentStatus.AVAILABLE) {
      await this.dispatcher.dispatchQueuedCallIfAny(updated.campaigns, updated.verticals);
    }
    void this.metricsService.getSnapshot().then((s) => this.realtime.emitMetricsSnapshot(s));
    return updated;
  }
}
