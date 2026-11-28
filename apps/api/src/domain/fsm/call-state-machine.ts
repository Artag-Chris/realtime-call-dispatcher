import { CallStatus, TERMINAL_CALL_STATUSES } from '../enums/call-status.enum';

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(from: CallStatus, to: CallStatus) {
    super(
      `Invalid call state transition from ${from} to ${to}`,
      'INVALID_STATE_TRANSITION',
    );
  }
}

export class CallAlreadyClaimedError extends DomainError {
  constructor(callId: string) {
    super(
      `Call ${callId} has already been claimed or is no longer distributing`,
      'CALL_ALREADY_CLAIMED',
    );
  }
}

export class AgentNotAvailableError extends DomainError {
  constructor(agentId: string) {
    super(
      `Agent ${agentId} is not AVAILABLE to claim a call`,
      'AGENT_NOT_AVAILABLE',
    );
  }
}

export class EntityNotFoundError extends DomainError {
  constructor(entity: string, id: string) {
    super(`${entity} with id ${id} was not found`, 'ENTITY_NOT_FOUND');
  }
}

export const VALID_CALL_TRANSITIONS: Record<CallStatus, readonly CallStatus[]> = {
  [CallStatus.RECEIVED]: [
    CallStatus.QUEUED,
    CallStatus.DISTRIBUTING,
    CallStatus.HUNG_UP,
  ],
  [CallStatus.QUEUED]: [
    CallStatus.DISTRIBUTING,
    CallStatus.UNASSIGNED,
    CallStatus.HUNG_UP,
  ],
  [CallStatus.DISTRIBUTING]: [
    CallStatus.ASSIGNED,
    CallStatus.QUEUED,
    CallStatus.NO_ANSWER,
    CallStatus.HUNG_UP,
  ],
  [CallStatus.ASSIGNED]: [
    CallStatus.IN_PROGRESS,
    CallStatus.DISTRIBUTING,
    CallStatus.QUEUED,
    CallStatus.COMPLETED,
    CallStatus.HUNG_UP,
  ],
  [CallStatus.IN_PROGRESS]: [CallStatus.COMPLETED, CallStatus.HUNG_UP],
  [CallStatus.COMPLETED]: [],
  [CallStatus.NO_ANSWER]: [],
  [CallStatus.HUNG_UP]: [],
  [CallStatus.UNASSIGNED]: [],
};

export class CallStateMachine {
  static canTransition(from: CallStatus, to: CallStatus): boolean {
    const allowed = VALID_CALL_TRANSITIONS[from];
    return Array.isArray(allowed) && allowed.includes(to);
  }

  static assertTransition(from: CallStatus, to: CallStatus): void {
    if (!this.canTransition(from, to)) {
      throw new InvalidStateTransitionError(from, to);
    }
  }

  static isTerminal(status: CallStatus): boolean {
    return TERMINAL_CALL_STATUSES.has(status);
  }
}
