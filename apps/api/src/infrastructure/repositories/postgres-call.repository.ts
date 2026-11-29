import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import {
  AtomicClaimResult,
  CallRepositoryPort,
  CreateCallIfNotExistsResult,
} from '../../domain/ports';
import { Call, CallEventRecord } from '../../domain/entities/call.entity';
import { Agent } from '../../domain/entities/agent.entity';
import { AgentStatus, CallStatus } from '../../domain/enums/call-status.enum';

export const PG_POOL = Symbol('PG_POOL');

function mapCallRow(row: Record<string, any>): Call {
  return {
    id: row.id,
    provider: row.provider,
    externalCallId: row.external_call_id,
    callerNumber: row.caller_number,
    campaign: row.campaign,
    vertical: row.vertical,
    status: row.status as CallStatus,
    assignedAgentId: row.assigned_agent_id ?? null,
    assignedAgentName: row.assigned_agent_name ?? null,
    notifiedAgentIds: row.notified_agent_ids ?? [],
    rejectedAgentIds: row.rejected_agent_ids ?? [],
    t0ProviderMs: Number(row.t0_provider_ms),
    t1ReceivedMs: Number(row.t1_received_ms),
    t2DistributingMs: row.t2_distributing_ms !== null ? Number(row.t2_distributing_ms) : null,
    t3BroadcastMs: row.t3_broadcast_ms !== null ? Number(row.t3_broadcast_ms) : null,
    t4AcceptReceivedMs: row.t4_accept_received_ms !== null ? Number(row.t4_accept_received_ms) : null,
    t5AssignedMs: row.t5_assigned_ms !== null ? Number(row.t5_assigned_ms) : null,
    bridgedAtMs: row.bridged_at_ms !== null ? Number(row.bridged_at_ms) : null,
    endedAtMs: row.ended_at_ms !== null ? Number(row.ended_at_ms) : null,
    version: Number(row.version),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapAgentRow(row: Record<string, any>): Agent {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    status: row.status as AgentStatus,
    campaigns: row.campaigns ?? [],
    verticals: row.verticals ?? [],
    receivedCalls: Number(row.received_calls),
    acceptedCalls: Number(row.accepted_calls),
    rejectedCalls: Number(row.rejected_calls),
    lastHeartbeatAt: row.last_heartbeat_at ? new Date(row.last_heartbeat_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

@Injectable()
export class PostgresCallRepository implements CallRepositoryPort {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async createIfNotExists(input: {
    provider: string;
    externalCallId: string;
    callerNumber: string;
    campaign: string;
    vertical: string;
    t0ProviderMs: number;
    t1ReceivedMs: number;
    eventType: string;
    rawPayload: Record<string, unknown>;
  }): Promise<CreateCallIfNotExistsResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO webhook_events (provider, external_call_id, event_type, payload)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider, external_call_id, event_type) DO NOTHING`,
        [input.provider, input.externalCallId, input.eventType, JSON.stringify(input.rawPayload)],
      );

      const insertRes = await client.query(
        `INSERT INTO calls (
           provider, external_call_id, caller_number, campaign, vertical,
           status, t0_provider_ms, t1_received_ms
         )
         VALUES ($1, $2, $3, $4, $5, 'RECEIVED', $6, $7)
         ON CONFLICT (provider, external_call_id) DO NOTHING
         RETURNING *`,
        [
          input.provider,
          input.externalCallId,
          input.callerNumber,
          input.campaign,
          input.vertical,
          input.t0ProviderMs,
          input.t1ReceivedMs,
        ],
      );

      if (insertRes.rowCount && insertRes.rowCount > 0) {
        const call = mapCallRow(insertRes.rows[0]);
        await client.query(
          `INSERT INTO call_events (call_id, event_type, from_status, to_status, metadata, timestamp_ms)
           VALUES ($1, 'CALL_RECEIVED', NULL, 'RECEIVED', $2, $3)`,
          [call.id, JSON.stringify({ provider: input.provider, externalCallId: input.externalCallId }), input.t1ReceivedMs],
        );
        await client.query('COMMIT');
        return { call, created: true };
      }

      const existingRes = await client.query(
        `SELECT c.*, a.name AS assigned_agent_name
         FROM calls c
         LEFT JOIN agents a ON a.id = c.assigned_agent_id
         WHERE c.provider = $1 AND c.external_call_id = $2`,
        [input.provider, input.externalCallId],
      );
      await client.query('COMMIT');
      return { call: mapCallRow(existingRes.rows[0]), created: false };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findById(id: string): Promise<Call | null> {
    const res = await this.pool.query(
      `SELECT c.*, a.name AS assigned_agent_name
       FROM calls c
       LEFT JOIN agents a ON a.id = c.assigned_agent_id
       WHERE c.id = $1`,
      [id],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async findByExternalId(provider: string, externalCallId: string): Promise<Call | null> {
    const res = await this.pool.query(
      `SELECT c.*, a.name AS assigned_agent_name
       FROM calls c
       LEFT JOIN agents a ON a.id = c.assigned_agent_id
       WHERE c.provider = $1 AND c.external_call_id = $2`,
      [provider, externalCallId],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async findAll(limit = 100): Promise<Call[]> {
    const res = await this.pool.query(
      `SELECT c.*, a.name AS assigned_agent_name
       FROM calls c
       LEFT JOIN agents a ON a.id = c.assigned_agent_id
       ORDER BY c.created_at DESC
       LIMIT $1`,
      [limit],
    );
    return res.rows.map(mapCallRow);
  }

  async findOldestQueuedForAgent(campaigns: string[], verticals: string[]): Promise<Call | null> {
    if (campaigns.length === 0 || verticals.length === 0) return null;
    const res = await this.pool.query(
      `SELECT * FROM calls
       WHERE status = 'QUEUED'
         AND campaign = ANY($1::text[])
         AND vertical = ANY($2::text[])
       ORDER BY created_at ASC
       LIMIT 1`,
      [campaigns, verticals],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async findActiveAssignedUnbridgedByAgent(agentId: string): Promise<Call[]> {
    const res = await this.pool.query(
      `SELECT * FROM calls
       WHERE assigned_agent_id = $1
         AND status = 'ASSIGNED'
         AND bridged_at_ms IS NULL`,
      [agentId],
    );
    return res.rows.map(mapCallRow);
  }

  async findDistributingWithAgent(agentId: string): Promise<Call[]> {
    const res = await this.pool.query(
      `SELECT * FROM calls
       WHERE status = 'DISTRIBUTING'
         AND $1::uuid = ANY(notified_agent_ids)`,
      [agentId],
    );
    return res.rows.map(mapCallRow);
  }

  async transitionToDistributing(
    callId: string,
    notifiedAgentIds: string[],
    t2Ms: number,
  ): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = 'DISTRIBUTING',
           notified_agent_ids = $2::uuid[],
           t2_distributing_ms = COALESCE(t2_distributing_ms, $3),
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1
         AND status IN ('RECEIVED', 'QUEUED', 'DISTRIBUTING')
       RETURNING *`,
      [callId, notifiedAgentIds, t2Ms],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async markBroadcastTimestamp(callId: string, t3Ms: number): Promise<void> {
    await this.pool.query(
      `UPDATE calls
       SET t3_broadcast_ms = COALESCE(t3_broadcast_ms, $2),
           updated_at = NOW()
       WHERE id = $1`,
      [callId, t3Ms],
    );
  }

  async transitionToQueued(callId: string): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = 'QUEUED',
           notified_agent_ids = '{}',
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1
         AND status IN ('RECEIVED', 'DISTRIBUTING')
       RETURNING *`,
      [callId],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async atomicClaimCall(
    callId: string,
    agentId: string,
    t4AcceptReceivedMs: number,
  ): Promise<AtomicClaimResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const callUpdate = await client.query(
        `UPDATE calls
         SET status = 'ASSIGNED',
             assigned_agent_id = $2,
             t4_accept_received_ms = $3,
             t5_assigned_ms = (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT,
             version = version + 1,
             updated_at = NOW()
         WHERE id = $1
           AND status = 'DISTRIBUTING'
         RETURNING *`,
        [callId, agentId, t4AcceptReceivedMs],
      );

      if (callUpdate.rowCount === 0) {
        const existingRes = await client.query(
          `SELECT c.*, a.name AS assigned_agent_name
           FROM calls c
           LEFT JOIN agents a ON a.id = c.assigned_agent_id
           WHERE c.id = $1`,
          [callId],
        );

        if (existingRes.rowCount === 0) {
          await client.query('ROLLBACK');
          return { claimed: false, reason: 'NOT_FOUND' };
        }

        const existingCall = mapCallRow(existingRes.rows[0]);
        // Natural Idempotency: if the SAME winning agent retries accept (e.g. network timeout/double-click),
        // return success without double-incrementing counters or returning a false 409 Conflict.
        if (
          (existingCall.status === CallStatus.ASSIGNED ||
            existingCall.status === CallStatus.IN_PROGRESS) &&
          existingCall.assignedAgentId === agentId
        ) {
          const agentRes = await client.query('SELECT * FROM agents WHERE id = $1', [agentId]);
          await client.query('ROLLBACK');
          return {
            claimed: true,
            idempotentReplay: true,
            call: existingCall,
            agent: agentRes.rows[0] ? mapAgentRow(agentRes.rows[0]) : undefined,
          };
        }

        await client.query('ROLLBACK');
        return { claimed: false, reason: 'ALREADY_CLAIMED' };
      }

      const agentUpdate = await client.query(
        `UPDATE agents
         SET status = 'BUSY',
             accepted_calls = accepted_calls + 1,
             updated_at = NOW()
         WHERE id = $1
           AND status = 'AVAILABLE'
         RETURNING *`,
        [agentId],
      );

      if (agentUpdate.rowCount === 0) {
        await client.query('ROLLBACK');
        return {
          claimed: false,
          reason: 'AGENT_NOT_AVAILABLE',
        };
      }

      const call = mapCallRow(callUpdate.rows[0]);
      const agent = mapAgentRow(agentUpdate.rows[0]);
      call.assignedAgentName = agent.name;

      await client.query(
        `INSERT INTO call_events (call_id, event_type, from_status, to_status, agent_id, metadata, timestamp_ms)
         VALUES ($1, 'CALL_ASSIGNED', 'DISTRIBUTING', 'ASSIGNED', $2, $3, $4)`,
        [
          call.id,
          agent.id,
          JSON.stringify({ agentName: agent.name, t4: t4AcceptReceivedMs, t5: call.t5AssignedMs }),
          call.t5AssignedMs ?? Date.now(),
        ],
      );

      await client.query('COMMIT');
      return { claimed: true, call, agent };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async markInProgress(callId: string, bridgedAtMs: number): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = 'IN_PROGRESS',
           bridged_at_ms = $2,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1 AND status = 'ASSIGNED'
       RETURNING *`,
      [callId, bridgedAtMs],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async revertAssignedToDistributing(
    callId: string,
    disconnectedAgentId: string,
    newNotifiedAgentIds: string[],
  ): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = 'DISTRIBUTING',
           assigned_agent_id = NULL,
           t4_accept_received_ms = NULL,
           t5_assigned_ms = NULL,
           notified_agent_ids = $3::uuid[],
           rejected_agent_ids = array_append(rejected_agent_ids, $2::uuid),
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1
         AND status = 'ASSIGNED'
         AND assigned_agent_id = $2
         AND bridged_at_ms IS NULL
       RETURNING *`,
      [callId, disconnectedAgentId, newNotifiedAgentIds],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async revertAssignedToQueued(
    callId: string,
    disconnectedAgentId: string,
  ): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = 'QUEUED',
           assigned_agent_id = NULL,
           t4_accept_received_ms = NULL,
           t5_assigned_ms = NULL,
           notified_agent_ids = '{}',
           rejected_agent_ids = array_append(rejected_agent_ids, $2::uuid),
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1
         AND status = 'ASSIGNED'
         AND assigned_agent_id = $2
         AND bridged_at_ms IS NULL
       RETURNING *`,
      [callId, disconnectedAgentId],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async recordRejection(callId: string, agentId: string): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET rejected_agent_ids = CASE
             WHEN $2::uuid = ANY(rejected_agent_ids) THEN rejected_agent_ids
             ELSE array_append(rejected_agent_ids, $2::uuid)
           END,
           notified_agent_ids = array_remove(notified_agent_ids, $2::uuid),
           updated_at = NOW()
       WHERE id = $1 AND status = 'DISTRIBUTING'
       RETURNING *`,
      [callId, agentId],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async transitionToTerminal(
    callId: string,
    allowedFrom: CallStatus[],
    toStatus: CallStatus,
    endedAtMs: number,
  ): Promise<Call | null> {
    const res = await this.pool.query(
      `UPDATE calls
       SET status = $2,
           ended_at_ms = $3,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $1
         AND status = ANY($4::text[])
       RETURNING *`,
      [callId, toStatus, endedAtMs, allowedFrom],
    );
    return res.rows[0] ? mapCallRow(res.rows[0]) : null;
  }

  async appendEvent(event: {
    callId: string;
    eventType: string;
    fromStatus: CallStatus | null;
    toStatus: CallStatus | null;
    agentId?: string | null;
    metadata?: Record<string, unknown>;
    timestampMs: number;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO call_events (call_id, event_type, from_status, to_status, agent_id, metadata, timestamp_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        event.callId,
        event.eventType,
        event.fromStatus,
        event.toStatus,
        event.agentId ?? null,
        JSON.stringify(event.metadata ?? {}),
        event.timestampMs,
      ],
    );
  }

  async getEventsByCallId(callId: string): Promise<CallEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM call_events WHERE call_id = $1 ORDER BY timestamp_ms ASC`,
      [callId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      callId: row.call_id,
      eventType: row.event_type,
      fromStatus: (row.from_status as CallStatus) ?? null,
      toStatus: (row.to_status as CallStatus) ?? null,
      agentId: row.agent_id ?? null,
      metadata: row.metadata ?? {},
      timestampMs: Number(row.timestamp_ms),
      createdAt: new Date(row.created_at),
    }));
  }
}
