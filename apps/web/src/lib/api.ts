export type CallStatus =
  | 'RECEIVED'
  | 'QUEUED'
  | 'DISTRIBUTING'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'NO_ANSWER'
  | 'HUNG_UP'
  | 'UNASSIGNED';

export type AgentStatus = 'AVAILABLE' | 'BUSY' | 'OFFLINE';

export interface AgentDto {
  id: string;
  name: string;
  email: string;
  status: AgentStatus;
  campaigns: string[];
  verticals: string[];
  receivedCalls: number;
  acceptedCalls: number;
  rejectedCalls: number;
  lastHeartbeatAt: string | null;
}

export interface CallLatencyMetrics {
  providerConnectMs: number;
  queueAndMatchMs: number | null;
  broadcastMs: number | null;
  ringDurationMs: number | null;
  atomicCommitMs: number | null;
  timeToAssignMs: number | null;
  distributionLatencyMs: number | null;
}

export interface CallDto {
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
  createdAt: string;
  metrics: CallLatencyMetrics;
}

export interface DashboardMetricsDto {
  incomingCalls: number;
  distributingCalls: number;
  queuedCalls: number;
  assignedCalls: number;
  inProgressCalls: number;
  completedCalls: number;
  noAnswerCalls: number;
  hungUpCalls: number;
  unassignedCalls: number;
  availableAgents: number;
  busyAgents: number;
  offlineAgents: number;
  avgAssignmentTimeMs: number | null;
  avgRingDurationMs: number | null;
  avgProviderConnectMs: number | null;
  p50DistributionLatencyMs: number | null;
  p95DistributionLatencyMs: number | null;
  p99DistributionLatencyMs: number | null;
  acceptanceRatePct: number;
  abandonmentRatePct: number;
  serverTimeMs: number;
}

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3001';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getMetrics: () => request<DashboardMetricsDto>('/api/metrics'),
  getAgents: () => request<AgentDto[]>('/api/agents'),
  createAgent: (body: {
    name: string;
    email: string;
    status: AgentStatus;
    campaigns: string[];
    verticals: string[];
  }) => request<AgentDto>('/api/agents', { method: 'POST', body: JSON.stringify(body) }),
  setAgentStatus: (id: string, status: AgentStatus) =>
    request<AgentDto>(`/api/agents/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  disconnectAgent: (id: string) =>
    request<{ agentId: string; revertedCallIds: string[] }>(`/api/agents/${id}/disconnect`, {
      method: 'POST',
    }),
  getCalls: (limit = 80) => request<CallDto[]>(`/api/calls?limit=${limit}`),
  triggerSimulatedCall: (body: {
    callerNumber?: string;
    campaign: string;
    vertical: string;
    externalCallId?: string;
    providerDelayMs?: number;
  }) =>
    request<{ call: CallDto; deduplicated: boolean }>('/api/webhooks/simulator', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  acceptCall: (callId: string, agentId: string) =>
    request<{ call: CallDto; agentId: string }>(`/api/calls/${callId}/accept`, {
      method: 'POST',
      body: JSON.stringify({ agentId }),
    }),
  rejectCall: (callId: string, agentId: string) =>
    request<CallDto>(`/api/calls/${callId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ agentId }),
    }),
  bridgeCall: (callId: string) =>
    request<CallDto>(`/api/calls/${callId}/bridge`, { method: 'POST' }),
  completeCall: (callId: string) =>
    request<CallDto>(`/api/calls/${callId}/complete`, { method: 'POST' }),
  hangupCall: (callId: string) =>
    request<CallDto>(`/api/calls/${callId}/hangup`, { method: 'POST' }),
  simulateRace: (callId: string, agentIds: string[]) =>
    request<{
      callId: string;
      totalAttempts: number;
      winnerAgentId: string | null;
      results: Array<{ agentId: string; status: 'WON' | 'CONFLICT'; message: string }>;
    }>(`/api/calls/${callId}/simulate-race`, {
      method: 'POST',
      body: JSON.stringify({ agentIds }),
    }),
  simulateBurst: (body: { count?: number; campaign: string; vertical: string }) =>
    request<{
      batchId: string;
      totalCalls: number;
      accepted: number;
      ingestMs: number;
      reqPerSec: number;
      distributeMs: number;
      duplicateAssignments: number;
      statusBreakdown: Record<string, number>;
      latency: { p50: number | null; p95: number | null; p99: number | null; max: number | null };
    }>('/api/calls/simulate-burst', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resetCalls: () => request<{ ok: boolean }>('/api/calls/reset', { method: 'POST' }),
};
