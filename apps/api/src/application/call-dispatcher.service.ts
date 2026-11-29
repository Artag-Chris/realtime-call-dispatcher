import {
  Injectable,
  Inject,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
  OnModuleInit,
  Logger,
} from '@nestjs/common';
import { Pool } from 'pg';
import {
  AGENT_REPOSITORY_PORT,
  AgentRepositoryPort,
  CALL_REPOSITORY_PORT,
  CallRepositoryPort,
  DISTRIBUTION_STRATEGY,
  QUEUE_PORT,
  QueuePort,
  REALTIME_GATEWAY_PORT,
  RealtimeGatewayPort,
  TelephonyPort,
} from '../domain/ports';
import { DistributionStrategy } from '../domain/strategies/distribution.strategy';
import { AgentStatus, CallStatus } from '../domain/enums/call-status.enum';
import { Call, computeCallLatencyMetrics } from '../domain/entities/call.entity';
import { BullMqCallQueue } from '../infrastructure/queue/bullmq-call.queue';
import { DispatcherGateway } from '../infrastructure/realtime/dispatcher.gateway';
import { SimulatorTelephonyAdapter } from '../infrastructure/telephony/simulator-telephony.adapter';
import { TwilioTelephonyAdapter } from '../infrastructure/telephony/twilio-telephony.adapter';
import { PG_POOL } from '../infrastructure/repositories/postgres-call.repository';
import { MetricsService } from './metrics.service';

@Injectable()
export class CallDispatcherService implements OnModuleInit {
  private readonly logger = new Logger(CallDispatcherService.name);
  private metricsTimer: NodeJS.Timeout | null = null;
  private metricsDirty = false;

  constructor(
    @Inject(CALL_REPOSITORY_PORT) private readonly callRepo: CallRepositoryPort,
    @Inject(AGENT_REPOSITORY_PORT) private readonly agentRepo: AgentRepositoryPort,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
    @Inject(REALTIME_GATEWAY_PORT) private readonly realtime: RealtimeGatewayPort,
    @Inject(DISTRIBUTION_STRATEGY) private readonly strategy: DistributionStrategy,
    @Inject(SimulatorTelephonyAdapter) private readonly simulatorAdapter: SimulatorTelephonyAdapter,
    @Inject(TwilioTelephonyAdapter) private readonly twilioAdapter: TwilioTelephonyAdapter,
    @Inject(BullMqCallQueue) private readonly bullQueue: BullMqCallQueue,
    @Inject(DispatcherGateway) private readonly gateway: DispatcherGateway,
    @Inject(MetricsService) private readonly metricsService: MetricsService,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  onModuleInit(): void {
    this.bullQueue.startWorker({
      onDistribute: (callId) => this.processDistribution(callId),
      onRingTimeout: (callId) => this.handleRingTimeout(callId),
      onQueueTimeout: (callId) => this.handleQueueTimeout(callId),
    });

    this.gateway.registerLifecycleHandlers({
      onDisconnect: async (agentId) => {
        await this.handleAgentDisconnected(agentId);
      },
      onHeartbeat: (agentId) => this.agentRepo.touchHeartbeat(agentId),
      onSweepStaleAgents:
        process.env.ENABLE_HEARTBEAT_SWEEP === 'true'
          ? async () => {
              await this.sweepStaleAgents();
            }
          : undefined,
    });
  }

  async sweepStaleAgents(ttlMs?: number): Promise<string[]> {
    const effectiveTtl = ttlMs ?? Number(process.env.HEARTBEAT_TTL_MS || 15000);
    const cutoff = new Date(Date.now() - effectiveTtl);
    const staleAgents = await this.agentRepo.findStaleAvailableAgents(cutoff);

    const recoveredIds: string[] = [];
    for (const agent of staleAgents) {
      await this.handleAgentDisconnected(agent.id);
      recoveredIds.push(agent.id);
    }
    return recoveredIds;
  }

  private getAdapter(provider: 'simulator' | 'twilio'): TelephonyPort {
    return provider === 'twilio' ? this.twilioAdapter : this.simulatorAdapter;
  }

  private getRingTimeoutMs(): number {
    return Number(process.env.RING_TIMEOUT_MS || 25000);
  }

  private getQueueTimeoutMs(): number {
    return Number(process.env.QUEUE_TIMEOUT_MS || 20000);
  }

  private broadcastMetrics(): void {
    this.metricsDirty = true;
    if (this.metricsTimer) return;
    this.metricsTimer = setTimeout(async () => {
      this.metricsTimer = null;
      if (!this.metricsDirty) return;
      this.metricsDirty = false;
      try {
        const snapshot = await this.metricsService.getSnapshot();
        this.realtime.emitMetricsSnapshot(snapshot);
      } catch (err: any) {
        this.logger.debug(`Metrics broadcast skipped: ${err?.message}`);
      }
    }, 250);
  }

  async ingestWebhook(
    provider: 'simulator' | 'twilio',
    payload: Record<string, unknown>,
    headers: Record<string, string | string[] | undefined>,
    url: string,
  ): Promise<{ call: Call; deduplicated: boolean }> {
    const adapter = this.getAdapter(provider);

    if (!adapter.verifyWebhookSignature(headers, payload, url)) {
      throw new UnauthorizedException(`Invalid ${provider} webhook signature`);
    }

    const t1ReceivedMs = Date.now();
    const normalized = adapter.parseIncomingWebhook(payload);

    const { call, created } = await this.callRepo.createIfNotExists({
      provider: normalized.provider,
      externalCallId: normalized.externalCallId,
      callerNumber: normalized.callerNumber,
      campaign: normalized.campaign,
      vertical: normalized.vertical,
      t0ProviderMs: normalized.t0ProviderMs,
      t1ReceivedMs,
      eventType: 'call.incoming',
      rawPayload: normalized.rawPayload,
    });

    if (!created) {
      return { call, deduplicated: true };
    }

    await this.queue.enqueueDistribution(call.id);
    this.realtime.emitCallUpdated(call);
    void this.broadcastMetrics();

    return { call, deduplicated: false };
  }

  async processDistribution(callId: string): Promise<void> {
    const call = await this.callRepo.findById(callId);
    if (!call) return;
    if (call.status !== CallStatus.RECEIVED && call.status !== CallStatus.QUEUED) {
      return;
    }

    const candidates = await this.agentRepo.findEligibleAvailable(
      call.campaign,
      call.vertical,
      call.rejectedAgentIds,
    );
    const eligible = this.strategy.selectEligibleAgents(call, candidates);

    if (eligible.length === 0) {
      const queuedCall = await this.callRepo.transitionToQueued(call.id);
      if (queuedCall) {
        await this.callRepo.appendEvent({
          callId: call.id,
          eventType: 'CALL_QUEUED_NO_AGENTS',
          fromStatus: call.status,
          toStatus: CallStatus.QUEUED,
          timestampMs: Date.now(),
        });
        await this.queue.scheduleQueueTimeout(call.id, this.getQueueTimeoutMs());
        this.realtime.emitCallUpdated(queuedCall);
        void this.broadcastMetrics();
      }
      return;
    }

    const agentIds = eligible.map((a) => a.id);
    const t2Ms = Date.now();
    const distributingCall = await this.callRepo.transitionToDistributing(call.id, agentIds, t2Ms);
    if (!distributingCall) return;

    await this.agentRepo.incrementReceivedCalls(agentIds);

    const t3Ms = Date.now();
    await this.callRepo.markBroadcastTimestamp(call.id, t3Ms);
    distributingCall.t3BroadcastMs = t3Ms;

    await this.callRepo.appendEvent({
      callId: call.id,
      eventType: 'CALL_DISTRIBUTING',
      fromStatus: call.status,
      toStatus: CallStatus.DISTRIBUTING,
      metadata: { notifiedAgentIds: agentIds, count: agentIds.length },
      timestampMs: t3Ms,
    });

    this.realtime.emitIncomingCall(agentIds, distributingCall);
    await this.queue.scheduleRingTimeout(call.id, this.getRingTimeoutMs());
    void this.broadcastMetrics();
  }

  async claimCall(
    callId: string,
    agentId: string,
  ): Promise<{ call: Call; agentId: string; idempotentReplay: boolean }> {
    const t4AcceptReceivedMs = Date.now();
    const result = await this.callRepo.atomicClaimCall(callId, agentId, t4AcceptReceivedMs);

    if (!result.claimed || !result.call) {
      if (result.reason === 'NOT_FOUND') {
        throw new NotFoundException(`Call ${callId} not found`);
      }
      if (result.reason === 'AGENT_NOT_AVAILABLE') {
        throw new ConflictException(`Agent ${agentId} is not AVAILABLE`);
      }
      throw new ConflictException(`Call ${callId} was already claimed by another agent`);
    }

    // Idempotent replay: same winning agent retried accept — do NOT re-bridge or double-bill telephony!
    if (result.idempotentReplay) {
      return { call: result.call, agentId, idempotentReplay: true };
    }

    const { call, agent } = result;
    await this.queue.cancelTimers(call.id);

    const losingAgentIds = call.notifiedAgentIds.filter((id) => id !== agentId);
    if (losingAgentIds.length > 0) {
      this.realtime.emitCallCancelled(losingAgentIds, {
        callId: call.id,
        reason: 'ALREADY_CLAIMED',
        winnerAgentId: agentId,
      });
      const adapter = this.getAdapter(call.provider === 'twilio' ? 'twilio' : 'simulator');
      await adapter.cancelPendingRinging(call.id, call.externalCallId, losingAgentIds);
    }

    const adapter = this.getAdapter(call.provider === 'twilio' ? 'twilio' : 'simulator');
    await adapter.bridgeCallToAgent(call.id, call.externalCallId, agentId);

    this.realtime.emitCallUpdated(call);
    if (agent) {
      this.realtime.emitAgentUpdated(agent);
    }
    this.broadcastMetrics();

    return { call, agentId, idempotentReplay: false };
  }

  async bridgeCall(callId: string): Promise<Call & { idempotentReplay?: boolean }> {
    const existing = await this.callRepo.findById(callId);
    if (!existing) throw new NotFoundException(`Call ${callId} not found`);
    if (existing.status === CallStatus.IN_PROGRESS) {
      return { ...existing, idempotentReplay: true };
    }

    const now = Date.now();
    const updated = await this.callRepo.markInProgress(callId, now);
    if (!updated) {
      throw new ConflictException(`Call ${callId} cannot transition to IN_PROGRESS`);
    }
    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_BRIDGED',
      fromStatus: CallStatus.ASSIGNED,
      toStatus: CallStatus.IN_PROGRESS,
      agentId: updated.assignedAgentId,
      timestampMs: now,
    });
    this.realtime.emitCallUpdated(updated);
    this.broadcastMetrics();
    return { ...updated, idempotentReplay: false };
  }

  async rejectCall(callId: string, agentId: string): Promise<Call> {
    const updated = await this.callRepo.recordRejection(callId, agentId);
    if (!updated) {
      throw new ConflictException(`Call ${callId} is not currently DISTRIBUTING`);
    }

    await this.agentRepo.incrementRejectedCalls(agentId);
    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_REJECTED_BY_AGENT',
      fromStatus: CallStatus.DISTRIBUTING,
      toStatus: CallStatus.DISTRIBUTING,
      agentId,
      timestampMs: Date.now(),
    });

    this.realtime.emitCallCancelled([agentId], {
      callId,
      reason: 'REJECTED_BY_SELF',
    });

    if (updated.notifiedAgentIds.length === 0) {
      const ended = await this.callRepo.transitionToTerminal(
        callId,
        [CallStatus.DISTRIBUTING],
        CallStatus.NO_ANSWER,
        Date.now(),
      );
      if (ended) {
        await this.queue.cancelTimers(callId);
        await this.callRepo.appendEvent({
          callId,
          eventType: 'CALL_ALL_AGENTS_REJECTED',
          fromStatus: CallStatus.DISTRIBUTING,
          toStatus: CallStatus.NO_ANSWER,
          timestampMs: Date.now(),
        });
        this.realtime.emitCallUpdated(ended);
        void this.broadcastMetrics();
        return ended;
      }
    }

    this.realtime.emitCallUpdated(updated);
    return updated;
  }

  async completeCall(callId: string): Promise<Call & { idempotentReplay?: boolean }> {
    const existing = await this.callRepo.findById(callId);
    if (!existing) throw new NotFoundException(`Call ${callId} not found`);
    if (existing.status === CallStatus.COMPLETED) {
      return { ...existing, idempotentReplay: true };
    }

    const now = Date.now();
    const completed = await this.callRepo.transitionToTerminal(
      callId,
      [CallStatus.ASSIGNED, CallStatus.IN_PROGRESS],
      CallStatus.COMPLETED,
      now,
    );
    if (!completed) {
      throw new ConflictException(`Call ${callId} cannot be completed from status ${existing.status}`);
    }

    await this.queue.cancelTimers(callId);
    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_COMPLETED',
      fromStatus: existing.status,
      toStatus: CallStatus.COMPLETED,
      agentId: existing.assignedAgentId,
      timestampMs: now,
    });

    if (existing.assignedAgentId) {
      const releasedAgent = await this.agentRepo.setStatus(
        existing.assignedAgentId,
        AgentStatus.AVAILABLE,
      );
      if (releasedAgent) {
        this.realtime.emitAgentUpdated(releasedAgent);
        await this.dispatchQueuedCallIfAny(releasedAgent.campaigns, releasedAgent.verticals);
      }
    }

    this.realtime.emitCallUpdated(completed);
    this.broadcastMetrics();
    return { ...completed, idempotentReplay: false };
  }

  async hangupCall(callId: string): Promise<Call & { idempotentReplay?: boolean }> {
    const existing = await this.callRepo.findById(callId);
    if (!existing) throw new NotFoundException(`Call ${callId} not found`);
    if (existing.status === CallStatus.HUNG_UP) {
      return { ...existing, idempotentReplay: true };
    }

    const now = Date.now();
    const hungUp = await this.callRepo.transitionToTerminal(
      callId,
      [
        CallStatus.RECEIVED,
        CallStatus.QUEUED,
        CallStatus.DISTRIBUTING,
        CallStatus.ASSIGNED,
        CallStatus.IN_PROGRESS,
      ],
      CallStatus.HUNG_UP,
      now,
    );
    if (!hungUp) {
      throw new ConflictException(`Call ${callId} is already in terminal state ${existing.status}`);
    }

    await this.queue.cancelTimers(callId);

    if (existing.notifiedAgentIds.length > 0) {
      this.realtime.emitCallCancelled(existing.notifiedAgentIds, {
        callId,
        reason: 'CALLER_HUNG_UP',
      });
    }

    if (existing.assignedAgentId) {
      const releasedAgent = await this.agentRepo.setStatus(
        existing.assignedAgentId,
        AgentStatus.AVAILABLE,
      );
      if (releasedAgent) {
        this.realtime.emitAgentUpdated(releasedAgent);
        await this.dispatchQueuedCallIfAny(releasedAgent.campaigns, releasedAgent.verticals);
      }
    }

    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_HUNG_UP',
      fromStatus: existing.status,
      toStatus: CallStatus.HUNG_UP,
      timestampMs: now,
    });

    this.realtime.emitCallUpdated(hungUp);
    void this.broadcastMetrics();
    return hungUp;
  }

  async handleRingTimeout(callId: string): Promise<void> {
    const existing = await this.callRepo.findById(callId);
    if (!existing || existing.status !== CallStatus.DISTRIBUTING) return;

    const now = Date.now();
    const timedOut = await this.callRepo.transitionToTerminal(
      callId,
      [CallStatus.DISTRIBUTING],
      CallStatus.NO_ANSWER,
      now,
    );
    if (!timedOut) return;

    if (existing.notifiedAgentIds.length > 0) {
      this.realtime.emitCallCancelled(existing.notifiedAgentIds, {
        callId,
        reason: 'RING_TIMEOUT',
      });
    }

    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_RING_TIMEOUT',
      fromStatus: CallStatus.DISTRIBUTING,
      toStatus: CallStatus.NO_ANSWER,
      timestampMs: now,
    });

    this.realtime.emitCallUpdated(timedOut);
    void this.broadcastMetrics();
  }

  async handleQueueTimeout(callId: string): Promise<void> {
    const existing = await this.callRepo.findById(callId);
    if (!existing || existing.status !== CallStatus.QUEUED) return;

    const now = Date.now();
    const unassigned = await this.callRepo.transitionToTerminal(
      callId,
      [CallStatus.QUEUED],
      CallStatus.UNASSIGNED,
      now,
    );
    if (!unassigned) return;

    await this.callRepo.appendEvent({
      callId,
      eventType: 'CALL_QUEUE_TIMEOUT',
      fromStatus: CallStatus.QUEUED,
      toStatus: CallStatus.UNASSIGNED,
      timestampMs: now,
    });

    this.realtime.emitCallUpdated(unassigned);
    void this.broadcastMetrics();
  }

  /**
   * Scenario 3: Agent disconnect handling
   * - Before accepting: mark OFFLINE; call continues ringing remaining agents (or moves to QUEUED if 0 remain).
   * - Just after accepting (ASSIGNED but not yet bridged IN_PROGRESS): revert call to DISTRIBUTING and re-ring remaining agents (or QUEUED).
   */
  async handleAgentDisconnected(agentId: string): Promise<{
    agentId: string;
    revertedCallIds: string[];
    affectedDistributingCallIds: string[];
  }> {
    const updatedAgent = await this.agentRepo.setStatus(agentId, AgentStatus.OFFLINE);
    if (updatedAgent) {
      this.realtime.emitAgentUpdated(updatedAgent);
    }

    const revertedCallIds: string[] = [];
    const affectedDistributingCallIds: string[] = [];

    // Case A: Agent disconnected right after accepting (before bridge)
    const unbridgedCalls = await this.callRepo.findActiveAssignedUnbridgedByAgent(agentId);
    for (const call of unbridgedCalls) {
      const candidates = await this.agentRepo.findEligibleAvailable(call.campaign, call.vertical, [
        ...call.rejectedAgentIds,
        agentId,
      ]);
      const eligible = this.strategy.selectEligibleAgents(call, candidates);

      if (eligible.length > 0) {
        const newAgentIds = eligible.map((a) => a.id);
        const reverted = await this.callRepo.revertAssignedToDistributing(
          call.id,
          agentId,
          newAgentIds,
        );
        if (reverted) {
          revertedCallIds.push(call.id);
          await this.agentRepo.incrementReceivedCalls(newAgentIds);
          await this.callRepo.appendEvent({
            callId: call.id,
            eventType: 'AGENT_DISCONNECTED_POST_ACCEPT_REROUTED',
            fromStatus: CallStatus.ASSIGNED,
            toStatus: CallStatus.DISTRIBUTING,
            agentId,
            metadata: { newNotifiedAgentIds: newAgentIds },
            timestampMs: Date.now(),
          });
          this.realtime.emitIncomingCall(newAgentIds, reverted);
          await this.queue.scheduleRingTimeout(call.id, this.getRingTimeoutMs());
        }
      } else {
        const queued = await this.callRepo.revertAssignedToQueued(call.id, agentId);
        if (queued) {
          revertedCallIds.push(call.id);
          await this.callRepo.appendEvent({
            callId: call.id,
            eventType: 'AGENT_DISCONNECTED_POST_ACCEPT_QUEUED',
            fromStatus: CallStatus.ASSIGNED,
            toStatus: CallStatus.QUEUED,
            agentId,
            timestampMs: Date.now(),
          });
          await this.queue.scheduleQueueTimeout(call.id, this.getQueueTimeoutMs());
          this.realtime.emitCallUpdated(queued);
        }
      }
    }

    // Case B: Agent disconnected before accepting while call is DISTRIBUTING
    const distributingCalls = await this.callRepo.findDistributingWithAgent(agentId);
    for (const call of distributingCalls) {
      affectedDistributingCallIds.push(call.id);
      const updated = await this.callRepo.recordRejection(call.id, agentId);
      await this.callRepo.appendEvent({
        callId: call.id,
        eventType: 'AGENT_DISCONNECTED_PRE_ACCEPT',
        fromStatus: CallStatus.DISTRIBUTING,
        toStatus: updated && updated.notifiedAgentIds.length > 0 ? CallStatus.DISTRIBUTING : CallStatus.QUEUED,
        agentId,
        timestampMs: Date.now(),
      });

      if (updated && updated.notifiedAgentIds.length === 0) {
        const queued = await this.callRepo.transitionToQueued(call.id);
        if (queued) {
          await this.queue.cancelTimers(call.id);
          await this.queue.scheduleQueueTimeout(call.id, this.getQueueTimeoutMs());
          this.realtime.emitCallUpdated(queued);
        }
      }
    }

    void this.broadcastMetrics();
    return { agentId, revertedCallIds, affectedDistributingCallIds };
  }

  async dispatchQueuedCallIfAny(campaigns: string[], verticals: string[]): Promise<void> {
    const queuedCall = await this.callRepo.findOldestQueuedForAgent(campaigns, verticals);
    if (queuedCall) {
      await this.queue.cancelTimers(queuedCall.id);
      await this.queue.enqueueDistribution(queuedCall.id, `retry_${Date.now()}`);
    }
  }

  async simulateRace(
    callId: string,
    agentIds: string[],
  ): Promise<{
    callId: string;
    totalAttempts: number;
    winnerAgentId: string | null;
    results: Array<{ agentId: string; status: 'WON' | 'CONFLICT'; message: string }>;
  }> {
    const settled = await Promise.all(
      agentIds.map(async (agentId) => {
        try {
          await this.claimCall(callId, agentId);
          return { agentId, status: 'WON' as const, message: '200 OK — Call assigned atomically' };
        } catch (err: any) {
          return {
            agentId,
            status: 'CONFLICT' as const,
            message: `409 Conflict — ${err?.message || 'Already claimed'}`,
          };
        }
      }),
    );

    const winner = settled.find((r) => r.status === 'WON');
    return {
      callId,
      totalAttempts: agentIds.length,
      winnerAgentId: winner?.agentId ?? null,
      results: settled,
    };
  }

  async listCalls(limit = 100) {
    const calls = await this.callRepo.findAll(limit);
    return calls.map((call) => ({
      ...call,
      metrics: computeCallLatencyMetrics(call),
    }));
  }

  async getCallDetails(callId: string) {
    const call = await this.callRepo.findById(callId);
    if (!call) throw new NotFoundException(`Call ${callId} not found`);
    const events = await this.callRepo.getEventsByCallId(callId);
    return {
      ...call,
      metrics: computeCallLatencyMetrics(call),
      events,
    };
  }

  async simulateBurst(options: {
    count?: number;
    campaign?: string;
    vertical?: string;
  }) {
    const count = Math.min(Math.max(Number(options.count || 500), 10), 500);
    const campaign = options.campaign || 'medicare-q4';
    const vertical = options.vertical || 'medicare';
    const batchId = `burst-${Date.now()}`;

    const tStart = Date.now();
    const results = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        this.ingestWebhook(
          'simulator',
          {
            externalCallId: `${batchId}-${String(i + 1).padStart(4, '0')}`,
            callerNumber: `+1512555${String(1000 + i).slice(-4)}`,
            campaign,
            vertical,
            providerDelayMs: 20,
          },
          {},
          'http://localhost/api/webhooks/simulator',
        ),
      ),
    );
    const ingestMs = Math.max(1, Date.now() - tStart);
    const accepted = results.filter((r) => !r.deduplicated).length;

    const waitStart = Date.now();
    while (Date.now() - waitStart < 25_000) {
      const pendingRes = await this.pool.query(
        `SELECT COUNT(*)::int AS cnt FROM calls WHERE external_call_id LIKE $1 AND status = 'RECEIVED'`,
        [`${batchId}-%`],
      );
      if (pendingRes.rows[0].cnt === 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const distributeMs = Date.now() - tStart;

    const [statusRes, dupRes, latencyRes] = await Promise.all([
      this.pool.query(
        `SELECT status, COUNT(*)::int AS cnt FROM calls WHERE external_call_id LIKE $1 GROUP BY status ORDER BY status`,
        [`${batchId}-%`],
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS dup_assignments
         FROM (
           SELECT ce.call_id
           FROM call_events ce
           JOIN calls c ON c.id = ce.call_id
           WHERE c.external_call_id LIKE $1 AND ce.event_type = 'CALL_ASSIGNED'
           GROUP BY ce.call_id
           HAVING COUNT(*) > 1
         ) t`,
        [`${batchId}-%`],
      ),
      this.pool.query(
        `SELECT (t3_broadcast_ms - t1_received_ms) AS dist_ms
         FROM calls
         WHERE external_call_id LIKE $1 AND t3_broadcast_ms IS NOT NULL`,
        [`${batchId}-%`],
      ),
    ]);

    const sorted = latencyRes.rows
      .map((r) => Number(r.dist_ms))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);

    const pct = (p: number) => {
      if (sorted.length === 0) return null;
      const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
      return Math.round(sorted[idx] * 10) / 10;
    };

    const statusBreakdown: Record<string, number> = {};
    for (const row of statusRes.rows) {
      statusBreakdown[row.status] = Number(row.cnt);
    }

    this.broadcastMetrics();

    return {
      batchId,
      totalCalls: count,
      accepted,
      ingestMs,
      reqPerSec: Math.round((count / ingestMs) * 1000),
      distributeMs,
      duplicateAssignments: Number(dupRes.rows[0]?.dup_assignments || 0),
      statusBreakdown,
      latency: {
        p50: pct(50),
        p95: pct(95),
        p99: pct(99),
        max: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      },
    };
  }

  async resetDemoCalls() {
    await this.pool.query('TRUNCATE TABLE call_events, webhook_events, calls RESTART IDENTITY CASCADE');
    await this.pool.query(
      `UPDATE agents
       SET received_calls = 0,
           accepted_calls = 0,
           rejected_calls = 0,
           status = CASE WHEN status = 'BUSY' THEN 'AVAILABLE' ELSE status END,
           updated_at = NOW()`,
    );
    this.broadcastMetrics();
    return { ok: true };
  }
}
