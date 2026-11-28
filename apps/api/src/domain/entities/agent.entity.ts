import { AgentStatus } from '../enums/call-status.enum';

export interface Agent {
  id: string;
  name: string;
  email: string;
  status: AgentStatus;
  campaigns: string[];
  verticals: string[];
  receivedCalls: number;
  acceptedCalls: number;
  rejectedCalls: number;
  lastHeartbeatAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAgentInput {
  name: string;
  email: string;
  status?: AgentStatus;
  campaigns: string[];
  verticals: string[];
}

export interface UpdateAgentInput {
  name?: string;
  status?: AgentStatus;
  campaigns?: string[];
  verticals?: string[];
}
