import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { RealtimeGatewayPort } from '../../domain/ports';
import { Call, computeCallLatencyMetrics } from '../../domain/entities/call.entity';
import { Agent } from '../../domain/entities/agent.entity';

type DisconnectHandler = (agentId: string) => Promise<void>;
type HeartbeatHandler = (agentId: string) => Promise<void>;

@WebSocketGateway({
  cors: {
    origin: process.env.CORS_ORIGIN || '*',
    credentials: true,
  },
})
export class DispatcherGateway
  implements RealtimeGatewayPort, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(DispatcherGateway.name);
  private readonly socketToAgent = new Map<string, string>();
  private readonly agentSockets = new Map<string, Set<string>>();
  private onAgentDisconnectHandler: DisconnectHandler | null = null;
  private onAgentHeartbeatHandler: HeartbeatHandler | null = null;
  private sweepInterval: NodeJS.Timeout | null = null;

  registerLifecycleHandlers(handlers: {
    onDisconnect: DisconnectHandler;
    onHeartbeat: HeartbeatHandler;
    onSweepStaleAgents?: () => Promise<void>;
  }): void {
    this.onAgentDisconnectHandler = handlers.onDisconnect;
    this.onAgentHeartbeatHandler = handlers.onHeartbeat;

    if (handlers.onSweepStaleAgents && !this.sweepInterval) {
      const intervalMs = Number(process.env.HEARTBEAT_INTERVAL_MS || 5000);
      this.sweepInterval = setInterval(() => {
        handlers.onSweepStaleAgents?.().catch((err) => {
          this.logger.error(`Stale agent sweep error: ${err.message}`);
        });
      }, intervalMs);
    }
  }

  handleConnection(client: Socket): void {
    client.join('ops:dashboard');
    this.logger.debug(`WS client connected: ${client.id}`);
  }

  async handleDisconnect(client: Socket): Promise<void> {
    const agentId = this.socketToAgent.get(client.id);
    this.socketToAgent.delete(client.id);

    if (agentId) {
      const sockets = this.agentSockets.get(agentId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.agentSockets.delete(agentId);
          this.logger.warn(`Agent ${agentId} lost all WebSocket connections`);
          if (this.onAgentDisconnectHandler) {
            await this.onAgentDisconnectHandler(agentId).catch((err) => {
              this.logger.error(`Disconnect recovery failed for agent=${agentId}: ${err.message}`);
            });
          }
        }
      }
    }
  }

  @SubscribeMessage('agent:register')
  async handleAgentRegister(
    client: Socket,
    payload: { agentId: string },
  ): Promise<{ ok: boolean; agentId?: string }> {
    if (!payload?.agentId) return { ok: false };
    const { agentId } = payload;

    this.socketToAgent.set(client.id, agentId);
    let set = this.agentSockets.get(agentId);
    if (!set) {
      set = new Set();
      this.agentSockets.set(agentId, set);
    }
    set.add(client.id);
    client.join(`agent:${agentId}`);

    if (this.onAgentHeartbeatHandler) {
      await this.onAgentHeartbeatHandler(agentId).catch(() => undefined);
    }
    return { ok: true, agentId };
  }

  @SubscribeMessage('agent:heartbeat')
  async handleAgentHeartbeat(
    client: Socket,
    payload: { agentId?: string },
  ): Promise<{ ok: boolean; serverTimeMs: number }> {
    const agentId = payload?.agentId || this.socketToAgent.get(client.id);
    if (agentId && this.onAgentHeartbeatHandler) {
      await this.onAgentHeartbeatHandler(agentId).catch(() => undefined);
    }
    return { ok: true, serverTimeMs: Date.now() };
  }

  emitIncomingCall(agentIds: string[], call: Call): void {
    if (!this.server) return;
    const enriched = { ...call, metrics: computeCallLatencyMetrics(call) };
    for (const agentId of agentIds) {
      this.server.to(`agent:${agentId}`).emit('call:incoming', enriched);
    }
    this.server.to('ops:dashboard').emit('call:updated', enriched);
  }

  emitCallCancelled(
    agentIds: string[],
    payload: { callId: string; reason: string; winnerAgentId?: string | null },
  ): void {
    if (!this.server) return;
    for (const agentId of agentIds) {
      this.server.to(`agent:${agentId}`).emit('call:cancelled', payload);
    }
    this.server.to('ops:dashboard').emit('call:cancelled', payload);
  }

  emitCallUpdated(call: Call): void {
    if (!this.server) return;
    const enriched = { ...call, metrics: computeCallLatencyMetrics(call) };
    this.server.to('ops:dashboard').emit('call:updated', enriched);
  }

  emitAgentUpdated(agent: Agent): void {
    if (!this.server) return;
    this.server.to('ops:dashboard').emit('agent:updated', agent);
  }

  emitMetricsSnapshot(snapshot: unknown): void {
    if (!this.server) return;
    this.server.to('ops:dashboard').emit('metrics:snapshot', snapshot);
  }

  onModuleDestroy(): void {
    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
      this.sweepInterval = null;
    }
  }
}
