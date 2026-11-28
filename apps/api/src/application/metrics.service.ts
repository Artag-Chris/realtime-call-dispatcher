import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../infrastructure/repositories/postgres-call.repository';

export interface DashboardMetrics {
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

@Injectable()
export class MetricsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async getSnapshot(): Promise<DashboardMetrics> {
    const [callStatsRes, agentStatsRes, latencyRes] = await Promise.all([
      this.pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'DISTRIBUTING')::int AS distributing,
          COUNT(*) FILTER (WHERE status = 'QUEUED')::int AS queued,
          COUNT(*) FILTER (WHERE status IN ('ASSIGNED', 'IN_PROGRESS', 'COMPLETED'))::int AS assigned_total,
          COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS in_progress,
          COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
          COUNT(*) FILTER (WHERE status = 'NO_ANSWER')::int AS no_answer,
          COUNT(*) FILTER (WHERE status = 'HUNG_UP')::int AS hung_up,
          COUNT(*) FILTER (WHERE status = 'UNASSIGNED')::int AS unassigned
        FROM calls
      `),
      this.pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS available,
          COUNT(*) FILTER (WHERE status = 'BUSY')::int AS busy,
          COUNT(*) FILTER (WHERE status = 'OFFLINE')::int AS offline
        FROM agents
      `),
      this.pool.query(`
        SELECT
          AVG(t5_assigned_ms - t1_received_ms) FILTER (WHERE t5_assigned_ms IS NOT NULL) AS avg_assign_ms,
          AVG(COALESCE(t4_accept_received_ms, ended_at_ms) - t3_broadcast_ms)
            FILTER (WHERE t3_broadcast_ms IS NOT NULL AND COALESCE(t4_accept_received_ms, ended_at_ms) IS NOT NULL) AS avg_ring_ms,
          AVG(GREATEST(0, t1_received_ms - t0_provider_ms)) AS avg_provider_ms,
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY (t3_broadcast_ms - t1_received_ms))
            FILTER (WHERE t3_broadcast_ms IS NOT NULL) AS p50_dist_ms,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY (t3_broadcast_ms - t1_received_ms))
            FILTER (WHERE t3_broadcast_ms IS NOT NULL) AS p95_dist_ms,
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY (t3_broadcast_ms - t1_received_ms))
            FILTER (WHERE t3_broadcast_ms IS NOT NULL) AS p99_dist_ms
        FROM calls
      `),
    ]);

    const c = callStatsRes.rows[0];
    const a = agentStatsRes.rows[0];
    const l = latencyRes.rows[0];

    const total = Number(c.total || 0);
    const assignedTotal = Number(c.assigned_total || 0);
    const failedTotal =
      Number(c.no_answer || 0) + Number(c.hung_up || 0) + Number(c.unassigned || 0);

    const roundOrNull = (val: unknown): number | null =>
      val === null || val === undefined ? null : Math.round(Number(val) * 10) / 10;

    return {
      incomingCalls: total,
      distributingCalls: Number(c.distributing || 0),
      queuedCalls: Number(c.queued || 0),
      assignedCalls: assignedTotal,
      inProgressCalls: Number(c.in_progress || 0),
      completedCalls: Number(c.completed || 0),
      noAnswerCalls: Number(c.no_answer || 0),
      hungUpCalls: Number(c.hung_up || 0),
      unassignedCalls: Number(c.unassigned || 0),
      availableAgents: Number(a.available || 0),
      busyAgents: Number(a.busy || 0),
      offlineAgents: Number(a.offline || 0),
      avgAssignmentTimeMs: roundOrNull(l.avg_assign_ms),
      avgRingDurationMs: roundOrNull(l.avg_ring_ms),
      avgProviderConnectMs: roundOrNull(l.avg_provider_ms),
      p50DistributionLatencyMs: roundOrNull(l.p50_dist_ms),
      p95DistributionLatencyMs: roundOrNull(l.p95_dist_ms),
      p99DistributionLatencyMs: roundOrNull(l.p99_dist_ms),
      acceptanceRatePct: total > 0 ? Math.round((assignedTotal / total) * 1000) / 10 : 0,
      abandonmentRatePct: total > 0 ? Math.round((failedTotal / total) * 1000) / 10 : 0,
      serverTimeMs: Date.now(),
    };
  }
}
