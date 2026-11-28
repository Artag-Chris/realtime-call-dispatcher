import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { NormalizedIncomingCall, TelephonyPort } from '../../domain/ports';

@Injectable()
export class SimulatorTelephonyAdapter implements TelephonyPort {
  readonly providerName = 'simulator';
  private readonly logger = new Logger(SimulatorTelephonyAdapter.name);

  verifyWebhookSignature(): boolean {
    return true;
  }

  parseIncomingWebhook(payload: Record<string, unknown>): NormalizedIncomingCall {
    const externalCallId =
      typeof payload.externalCallId === 'string' && payload.externalCallId.trim().length > 0
        ? payload.externalCallId.trim()
        : `sim-${crypto.randomUUID()}`;

    const callerNumber =
      typeof payload.callerNumber === 'string' && payload.callerNumber.trim().length > 0
        ? payload.callerNumber.trim()
        : `+1${Math.floor(2000000000 + Math.random() * 7999999999)}`;

    const campaign =
      typeof payload.campaign === 'string' && payload.campaign.trim().length > 0
        ? payload.campaign.trim()
        : 'medicare-q4';

    const vertical =
      typeof payload.vertical === 'string' && payload.vertical.trim().length > 0
        ? payload.vertical.trim()
        : 'medicare';

    const simulatedProviderDelayMs =
      typeof payload.providerDelayMs === 'number' && payload.providerDelayMs >= 0
        ? payload.providerDelayMs
        : Math.floor(15 + Math.random() * 45);

    const t0ProviderMs =
      typeof payload.t0ProviderMs === 'number'
        ? payload.t0ProviderMs
        : Date.now() - simulatedProviderDelayMs;

    return {
      provider: this.providerName,
      externalCallId,
      callerNumber,
      campaign,
      vertical,
      t0ProviderMs,
      rawPayload: payload,
    };
  }

  async bridgeCallToAgent(callId: string, externalCallId: string, agentId: string): Promise<void> {
    this.logger.debug(
      `[Simulator] Bridging call=${callId} (ext=${externalCallId}) to agent=${agentId}`,
    );
  }

  async cancelPendingRinging(
    callId: string,
    externalCallId: string,
    agentIds: string[],
  ): Promise<void> {
    if (agentIds.length === 0) return;
    this.logger.debug(
      `[Simulator] Cancelling ringing legs for call=${callId} (ext=${externalCallId}) on ${agentIds.length} agents`,
    );
  }
}
