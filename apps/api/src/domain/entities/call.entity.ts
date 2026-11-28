import { CallStatus } from '../enums/call-status.enum';

export interface CallLatencyMetrics {
  providerConnectMs: number;
  queueAndMatchMs: number | null;
  broadcastMs: number | null;
  ringDurationMs: number | null;
  atomicCommitMs: number | null;
  timeToAssignMs: number | null;
  distributionLatencyMs: number | null;
}

export interface Call {
  id: string;
  provider: string;
  externalCallId: string;
  callerNumber: string;
  campaign: string;
  vertical: string;
  status: CallStatus;
  assignedAgentId: string | null;
  assignedAgentName?: string | null;
  notifiedAgentIds: string[];
  rejectedAgentIds: string[];
  t0ProviderMs: number;
  t1ReceivedMs: number;
  t2DistributingMs: number | null;
  t3BroadcastMs: number | null;
  t4AcceptReceivedMs: number | null;
  t5AssignedMs: number | null;
  bridgedAtMs: number | null;
  endedAtMs: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CallEventRecord {
  id: string;
  callId: string;
  eventType: string;
  fromStatus: CallStatus | null;
  toStatus: CallStatus | null;
  agentId: string | null;
  metadata: Record<string, unknown>;
  timestampMs: number;
  createdAt: Date;
}

export function computeCallLatencyMetrics(call: Call): CallLatencyMetrics {
  const providerConnectMs = Math.max(0, call.t1ReceivedMs - call.t0ProviderMs);
  const queueAndMatchMs =
    call.t2DistributingMs !== null
      ? Math.max(0, call.t2DistributingMs - call.t1ReceivedMs)
      : null;
  const broadcastMs =
    call.t3BroadcastMs !== null && call.t2DistributingMs !== null
      ? Math.max(0, call.t3BroadcastMs - call.t2DistributingMs)
      : null;

  const ringEndMs = call.t4AcceptReceivedMs ?? call.endedAtMs;
  const ringDurationMs =
    call.t3BroadcastMs !== null && ringEndMs !== null
      ? Math.max(0, ringEndMs - call.t3BroadcastMs)
      : null;

  const atomicCommitMs =
    call.t5AssignedMs !== null && call.t4AcceptReceivedMs !== null
      ? Math.max(0, call.t5AssignedMs - call.t4AcceptReceivedMs)
      : null;

  const timeToAssignMs =
    call.t5AssignedMs !== null
      ? Math.max(0, call.t5AssignedMs - call.t1ReceivedMs)
      : null;

  const distributionLatencyMs =
    call.t3BroadcastMs !== null
      ? Math.max(0, call.t3BroadcastMs - call.t1ReceivedMs)
      : null;

  return {
    providerConnectMs,
    queueAndMatchMs,
    broadcastMs,
    ringDurationMs,
    atomicCommitMs,
    timeToAssignMs,
    distributionLatencyMs,
  };
}
