import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { AgentRepositoryPort } from '../../domain/ports';
import { Agent, CreateAgentInput, UpdateAgentInput } from '../../domain/entities/agent.entity';
import { AgentStatus } from '../../domain/enums/call-status.enum';
import { PG_POOL } from './postgres-call.repository';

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
export class PostgresAgentRepository implements AgentRepositoryPort {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(input: CreateAgentInput): Promise<Agent> {
    const res = await this.pool.query(
      `INSERT INTO agents (name, email, status, campaigns, verticals, last_heartbeat_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       RETURNING *`,
      [
        input.name,
        input.email,
        input.status ?? AgentStatus.AVAILABLE,
        input.campaigns,
        input.verticals,
      ],
    );
    return mapAgentRow(res.rows[0]);
  }

  async findById(id: string): Promise<Agent | null> {
    const res = await this.pool.query('SELECT * FROM agents WHERE id = $1', [id]);
    return res.rows[0] ? mapAgentRow(res.rows[0]) : null;
  }

  async findAll(): Promise<Agent[]> {
    const res = await this.pool.query('SELECT * FROM agents ORDER BY created_at ASC');
    return res.rows.map(mapAgentRow);
  }

  async findEligibleAvailable(
    campaign: string,
    vertical: string,
    excludeAgentIds: string[] = [],
  ): Promise<Agent[]> {
    const res = await this.pool.query(
      `SELECT * FROM agents
       WHERE status = 'AVAILABLE'
         AND $1 = ANY(campaigns)
         AND $2 = ANY(verticals)
         AND NOT (id = ANY($3::uuid[]))
       ORDER BY accepted_calls ASC, created_at ASC`,
      [campaign, vertical, excludeAgentIds],
    );
    return res.rows.map(mapAgentRow);
  }

  async update(id: string, input: UpdateAgentInput): Promise<Agent | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (input.name !== undefined) {
      fields.push(`name = $${idx++}`);
      values.push(input.name);
    }
    if (input.status !== undefined) {
      fields.push(`status = $${idx++}`);
      values.push(input.status);
    }
    if (input.campaigns !== undefined) {
      fields.push(`campaigns = $${idx++}`);
      values.push(input.campaigns);
    }
    if (input.verticals !== undefined) {
      fields.push(`verticals = $${idx++}`);
      values.push(input.verticals);
    }

    if (fields.length === 0) {
      return this.findById(id);
    }

    fields.push(`updated_at = NOW()`);
    values.push(id);

    const res = await this.pool.query(
      `UPDATE agents SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
      values,
    );
    return res.rows[0] ? mapAgentRow(res.rows[0]) : null;
  }

  async setStatus(id: string, status: AgentStatus): Promise<Agent | null> {
    const res = await this.pool.query(
      `UPDATE agents
       SET status = $2::varchar,
           last_heartbeat_at = CASE WHEN $2::varchar = 'AVAILABLE' THEN NOW() ELSE last_heartbeat_at END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, status],
    );
    return res.rows[0] ? mapAgentRow(res.rows[0]) : null;
  }

  async incrementReceivedCalls(agentIds: string[]): Promise<void> {
    if (agentIds.length === 0) return;
    await this.pool.query(
      `UPDATE agents
       SET received_calls = received_calls + 1,
           updated_at = NOW()
       WHERE id IN (
         SELECT id FROM agents
         WHERE id = ANY($1::uuid[])
         ORDER BY id ASC
         FOR UPDATE
       )`,
      [agentIds],
    );
  }

  async incrementRejectedCalls(agentId: string): Promise<void> {
    await this.pool.query(
      `UPDATE agents
       SET rejected_calls = rejected_calls + 1,
           updated_at = NOW()
       WHERE id = $1`,
      [agentId],
    );
  }

  async touchHeartbeat(agentId: string): Promise<void> {
    await this.pool.query(
      `UPDATE agents SET last_heartbeat_at = NOW() WHERE id = $1`,
      [agentId],
    );
  }

  async findStaleAvailableAgents(cutoffDate: Date): Promise<Agent[]> {
    const res = await this.pool.query(
      `SELECT * FROM agents
       WHERE status = 'AVAILABLE'
         AND last_heartbeat_at IS NOT NULL
         AND last_heartbeat_at < $1`,
      [cutoffDate],
    );
    return res.rows.map(mapAgentRow);
  }
}
