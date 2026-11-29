import { Agent, CreateAgentInput, UpdateAgentInput } from '../entities/agent.entity';
import { Call, CallEventRecord } from '../entities/call.entity';
import { AgentStatus, CallStatus } from '../enums/call-status.enum';

export const CALL_REPOSITORY_PORT = Symbol('CALL_REPOSITORY_PORT');
export const AGENT_REPOSITORY_PORT = Symbol('AGENT_REPOSITORY_PORT');
export const TELEPHONY_PORT = Symbol('TELEPHONY_PORT');
export const REALTIME_GATEWAY_PORT = Symbol('REALTIME_GATEWAY_PORT');
export const QUEUE_PORT = Symbol('QUEUE_PORT');
export const DISTRIBUTION_STRATEGY = Symbol('DISTRIBUTION_STRATEGY');

export interface NormalizedIncomingCall {
  provider: string;
  externalCallId: string;
  callerNumber: string;
  campaign: string;
  vertical: string;
  t0ProviderMs: number;
  rawPayload: Record<string, unknown>;
}

export interface TelephonyPort {
  readonly providerName: string;
  verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    payload: Record<string, unknown>,
    url: string,
  ): boolean;
  parseIncomingWebhook(payload: Record<string, unknown>): NormalizedIncomingCall;
  bridgeCallToAgent(callId: string, externalCallId: string, agentId: string): Promise<void>;
  cancelPendingRinging(callId: string, externalCallId: string, agentIds: string[]): Promise<void>;
}

export interface CreateCallIfNotExistsResult {
  call: Call;
  created: boolean;
}

export interface AtomicClaimResult {
  claimed: boolean;
  idempotentReplay?: boolean;
  reason?: 'ALREADY_CLAIMED' | 'AGENT_NOT_AVAILABLE' | 'NOT_FOUND';
  call?: Call;
  agent?: Agent;
}

export interface CallRepositoryPort {
  createIfNotExists(input: {
    provider: string;
    externalCallId: string;
    callerNumber: string;
    campaign: string;
    vertical: string;
    t0ProviderMs: number;
    t1ReceivedMs: number;
    eventType: string;
    rawPayload: Record<string, unknown>;
  }): Promise<CreateCallIfNotExistsResult>;

  findById(id: string): Promise<Call | null>;
  findByExternalId(provider: string, externalCallId: string): Promise<Call | null>;
  findAll(limit?: number): Promise<Call[]>;
  findOldestQueuedForAgent(campaigns: string[], verticals: string[]): Promise<Call | null>;
  findActiveAssignedUnbridgedByAgent(agentId: string): Promise<Call[]>;
  findDistributingWithAgent(agentId: string): Promise<Call[]>;

  transitionToDistributing(
    callId: string,
    notifiedAgentIds: string[],
    t2Ms: number,
  ): Promise<Call | null>;

  markBroadcastTimestamp(callId: string, t3Ms: number): Promise<void>;

  transitionToQueued(callId: string): Promise<Call | null>;

  atomicClaimCall(
    callId: string,
    agentId: string,
    t4AcceptReceivedMs: number,
  ): Promise<AtomicClaimResult>;

  markInProgress(callId: string, bridgedAtMs: number): Promise<Call | null>;

  revertAssignedToDistributing(
    callId: string,
    disconnectedAgentId: string,
    newNotifiedAgentIds: string[],
  ): Promise<Call | null>;

  revertAssignedToQueued(
    callId: string,
    disconnectedAgentId: string,
  ): Promise<Call | null>;

  recordRejection(callId: string, agentId: string): Promise<Call | null>;

  transitionToTerminal(
    callId: string,
    allowedFrom: CallStatus[],
    toStatus: CallStatus,
    endedAtMs: number,
  ): Promise<Call | null>;

  appendEvent(event: {
    callId: string;
    eventType: string;
    fromStatus: CallStatus | null;
    toStatus: CallStatus | null;
    agentId?: string | null;
    metadata?: Record<string, unknown>;
    timestampMs: number;
  }): Promise<void>;

  getEventsByCallId(callId: string): Promise<CallEventRecord[]>;
}

export interface AgentRepositoryPort {
  create(input: CreateAgentInput): Promise<Agent>;
  findById(id: string): Promise<Agent | null>;
  findAll(): Promise<Agent[]>;
  findEligibleAvailable(campaign: string, vertical: string, excludeAgentIds?: string[]): Promise<Agent[]>;
  update(id: string, input: UpdateAgentInput): Promise<Agent | null>;
  setStatus(id: string, status: AgentStatus): Promise<Agent | null>;
  incrementReceivedCalls(agentIds: string[]): Promise<void>;
  incrementRejectedCalls(agentId: string): Promise<void>;
  touchHeartbeat(agentId: string): Promise<void>;
  findStaleAvailableAgents(cutoffDate: Date): Promise<Agent[]>;
}

export interface RealtimeGatewayPort {
  emitIncomingCall(agentIds: string[], call: Call): void;
  emitCallCancelled(agentIds: string[], payload: { callId: string; reason: string; winnerAgentId?: string | null }): void;
  emitCallUpdated(call: Call): void;
  emitAgentUpdated(agent: Agent): void;
  emitMetricsSnapshot(snapshot: unknown): void;
}

export interface QueuePort {
  enqueueDistribution(callId: string, attemptKey?: string): Promise<void>;
  scheduleRingTimeout(callId: string, delayMs: number): Promise<void>;
  scheduleQueueTimeout(callId: string, delayMs: number): Promise<void>;
  cancelTimers(callId: string): Promise<void>;
}
