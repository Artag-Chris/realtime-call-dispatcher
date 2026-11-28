import { Module, OnModuleDestroy, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import {
  AGENT_REPOSITORY_PORT,
  CALL_REPOSITORY_PORT,
  DISTRIBUTION_STRATEGY,
  QUEUE_PORT,
  REALTIME_GATEWAY_PORT,
} from './domain/ports';
import { SimultaneousRingStrategy } from './domain/strategies/distribution.strategy';
import { createPgPool } from './infrastructure/database/pool';
import {
  PG_POOL,
  PostgresCallRepository,
} from './infrastructure/repositories/postgres-call.repository';
import { PostgresAgentRepository } from './infrastructure/repositories/postgres-agent.repository';
import { BullMqCallQueue } from './infrastructure/queue/bullmq-call.queue';
import { DispatcherGateway } from './infrastructure/realtime/dispatcher.gateway';
import { SimulatorTelephonyAdapter } from './infrastructure/telephony/simulator-telephony.adapter';
import { TwilioTelephonyAdapter } from './infrastructure/telephony/twilio-telephony.adapter';
import { CallDispatcherService } from './application/call-dispatcher.service';
import { AgentManagementService } from './application/agent-management.service';
import { MetricsService } from './application/metrics.service';
import { HealthController } from './presentation/health.controller';
import { AgentsController } from './presentation/agents.controller';
import { CallsController } from './presentation/calls.controller';
import { WebhooksController } from './presentation/webhooks.controller';
import { MetricsController } from './presentation/metrics.controller';

@Module({
  controllers: [
    HealthController,
    AgentsController,
    CallsController,
    WebhooksController,
    MetricsController,
  ],
  providers: [
    {
      provide: PG_POOL,
      useFactory: () => createPgPool(),
    },
    PostgresCallRepository,
    PostgresAgentRepository,
    BullMqCallQueue,
    DispatcherGateway,
    SimulatorTelephonyAdapter,
    TwilioTelephonyAdapter,
    SimultaneousRingStrategy,
    { provide: CALL_REPOSITORY_PORT, useExisting: PostgresCallRepository },
    { provide: AGENT_REPOSITORY_PORT, useExisting: PostgresAgentRepository },
    { provide: QUEUE_PORT, useExisting: BullMqCallQueue },
    { provide: REALTIME_GATEWAY_PORT, useExisting: DispatcherGateway },
    { provide: DISTRIBUTION_STRATEGY, useExisting: SimultaneousRingStrategy },
    MetricsService,
    CallDispatcherService,
    AgentManagementService,
  ],
  exports: [CallDispatcherService, AgentManagementService, MetricsService, PG_POOL],
})
export class AppModule implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
