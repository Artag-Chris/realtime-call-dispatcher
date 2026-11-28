import { describe, it, expect } from 'vitest';
import {
  CallStateMachine,
  InvalidStateTransitionError,
} from '../../src/domain/fsm/call-state-machine';
import { AgentStatus, CallStatus } from '../../src/domain/enums/call-status.enum';
import { SimultaneousRingStrategy } from '../../src/domain/strategies/distribution.strategy';
import { computeCallLatencyMetrics, Call } from '../../src/domain/entities/call.entity';
import { Agent } from '../../src/domain/entities/agent.entity';

describe('CallStateMachine (FSM)', () => {
  it('allows valid lifecycle transitions', () => {
    expect(CallStateMachine.canTransition(CallStatus.RECEIVED, CallStatus.DISTRIBUTING)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.RECEIVED, CallStatus.QUEUED)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.QUEUED, CallStatus.DISTRIBUTING)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.QUEUED, CallStatus.UNASSIGNED)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.DISTRIBUTING, CallStatus.ASSIGNED)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.DISTRIBUTING, CallStatus.NO_ANSWER)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.DISTRIBUTING, CallStatus.HUNG_UP)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.ASSIGNED, CallStatus.IN_PROGRESS)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.ASSIGNED, CallStatus.DISTRIBUTING)).toBe(true);
    expect(CallStateMachine.canTransition(CallStatus.IN_PROGRESS, CallStatus.COMPLETED)).toBe(true);
  });

  it('rejects invalid transitions and throws InvalidStateTransitionError', () => {
    expect(CallStateMachine.canTransition(CallStatus.COMPLETED, CallStatus.DISTRIBUTING)).toBe(false);
    expect(CallStateMachine.canTransition(CallStatus.NO_ANSWER, CallStatus.ASSIGNED)).toBe(false);
    expect(CallStateMachine.canTransition(CallStatus.HUNG_UP, CallStatus.IN_PROGRESS)).toBe(false);
    expect(CallStateMachine.canTransition(CallStatus.RECEIVED, CallStatus.ASSIGNED)).toBe(false);

    expect(() =>
      CallStateMachine.assertTransition(CallStatus.COMPLETED, CallStatus.ASSIGNED),
    ).toThrow(InvalidStateTransitionError);
  });

  it('identifies terminal statuses accurately', () => {
    expect(CallStateMachine.isTerminal(CallStatus.COMPLETED)).toBe(true);
    expect(CallStateMachine.isTerminal(CallStatus.NO_ANSWER)).toBe(true);
    expect(CallStateMachine.isTerminal(CallStatus.HUNG_UP)).toBe(true);
    expect(CallStateMachine.isTerminal(CallStatus.UNASSIGNED)).toBe(true);
    expect(CallStateMachine.isTerminal(CallStatus.DISTRIBUTING)).toBe(false);
    expect(CallStateMachine.isTerminal(CallStatus.ASSIGNED)).toBe(false);
  });
});

describe('SimultaneousRingStrategy', () => {
  const strategy = new SimultaneousRingStrategy();

  const baseCall: Call = {
    id: 'call-1',
    provider: 'simulator',
    externalCallId: 'ext-1',
    callerNumber: '+15125550199',
    campaign: 'medicare-q4',
    vertical: 'medicare',
    status: CallStatus.RECEIVED,
    assignedAgentId: null,
    notifiedAgentIds: [],
    rejectedAgentIds: ['agent-rejected'],
    t0ProviderMs: 1000,
    t1ReceivedMs: 1050,
    t2DistributingMs: 1060,
    t3BroadcastMs: 1070,
    t4AcceptReceivedMs: 1570,
    t5AssignedMs: 1580,
    bridgedAtMs: null,
    endedAtMs: null,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const makeAgent = (overrides: Partial<Agent>): Agent => ({
    id: 'agent-1',
    name: 'Agent 1',
    email: 'a1@callops.io',
    status: AgentStatus.AVAILABLE,
    campaigns: ['medicare-q4'],
    verticals: ['medicare'],
    receivedCalls: 0,
    acceptedCalls: 0,
    rejectedCalls: 0,
    lastHeartbeatAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  it('selects only AVAILABLE agents matching campaign and vertical, excluding rejected ones', () => {
    const candidates: Agent[] = [
      makeAgent({ id: 'a-ok-1' }),
      makeAgent({ id: 'a-ok-2', campaigns: ['medicare-q4', 'auto-shield-tx'] }),
      makeAgent({ id: 'a-busy', status: AgentStatus.BUSY }),
      makeAgent({ id: 'a-offline', status: AgentStatus.OFFLINE }),
      makeAgent({ id: 'a-wrong-campaign', campaigns: ['auto-shield-tx'] }),
      makeAgent({ id: 'a-wrong-vertical', verticals: ['auto'] }),
      makeAgent({ id: 'agent-rejected' }),
    ];

    const selected = strategy.selectEligibleAgents(baseCall, candidates);
    expect(selected.map((a) => a.id)).toEqual(['a-ok-1', 'a-ok-2']);
  });

  it('computes t0..t5 latency metrics accurately', () => {
    const metrics = computeCallLatencyMetrics(baseCall);
    expect(metrics.providerConnectMs).toBe(50);
    expect(metrics.queueAndMatchMs).toBe(10);
    expect(metrics.broadcastMs).toBe(10);
    expect(metrics.ringDurationMs).toBe(500);
    expect(metrics.atomicCommitMs).toBe(10);
    expect(metrics.timeToAssignMs).toBe(530);
    expect(metrics.distributionLatencyMs).toBe(20);
  });
});
