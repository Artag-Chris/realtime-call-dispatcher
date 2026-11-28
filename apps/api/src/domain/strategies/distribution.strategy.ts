import { Agent } from '../entities/agent.entity';
import { Call } from '../entities/call.entity';
import { AgentStatus } from '../enums/call-status.enum';

export interface DistributionStrategy {
  readonly name: string;
  selectEligibleAgents(call: Call, candidates: Agent[]): Agent[];
}

export class SimultaneousRingStrategy implements DistributionStrategy {
  readonly name = 'SIMULTANEOUS_RING';

  selectEligibleAgents(call: Call, candidates: Agent[]): Agent[] {
    const rejected = new Set(call.rejectedAgentIds);

    return candidates.filter((agent) => {
      if (agent.status !== AgentStatus.AVAILABLE) return false;
      if (rejected.has(agent.id)) return false;
      const matchesCampaign = agent.campaigns.includes(call.campaign);
      const matchesVertical = agent.verticals.includes(call.vertical);
      return matchesCampaign && matchesVertical;
    });
  }
}
