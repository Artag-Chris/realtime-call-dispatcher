export enum CallStatus {
  RECEIVED = 'RECEIVED',
  QUEUED = 'QUEUED',
  DISTRIBUTING = 'DISTRIBUTING',
  ASSIGNED = 'ASSIGNED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  NO_ANSWER = 'NO_ANSWER',
  HUNG_UP = 'HUNG_UP',
  UNASSIGNED = 'UNASSIGNED',
}

export enum AgentStatus {
  AVAILABLE = 'AVAILABLE',
  BUSY = 'BUSY',
  OFFLINE = 'OFFLINE',
}

export const TERMINAL_CALL_STATUSES: ReadonlySet<CallStatus> = new Set([
  CallStatus.COMPLETED,
  CallStatus.NO_ANSWER,
  CallStatus.HUNG_UP,
  CallStatus.UNASSIGNED,
]);
