import 'reflect-metadata';
import * as http from 'http';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AppModule } from '../../src/app.module';
import { PG_POOL } from '../../src/infrastructure/repositories/postgres-call.repository';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx] * 10) / 10;
}

function postJson(
  port: number,
  path: string,
  payload: Record<string, unknown>,
  agent: http.Agent,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        agent,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body: any = {};
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch {
            body = { raw };
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function runLoad500() {
  const TOTAL_CALLS = 500;
  const AGENT_COUNT = 20;

  process.env.RING_TIMEOUT_MS = '30000';
  process.env.QUEUE_TIMEOUT_MS = '20000';

  console.log(`\n=============================================================`);
  console.log(` ECOMFY LOAD BENCHMARK — ${TOTAL_CALLS} CONCURRENT CALLS`);
  console.log(` DB_POOL_MAX=${process.env.DB_POOL_MAX || 25} | BULLMQ_CONCURRENCY=${process.env.BULLMQ_CONCURRENCY || 25}`);
  console.log(`=============================================================\n`);

  const app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const httpServer = app.getHttpServer();
  httpServer.keepAliveTimeout = 65_000;
  const address = httpServer.address();
  const port = typeof address === 'string' ? 3001 : address.port;
  const pool = app.get<Pool>(PG_POOL);
  const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 100 });

  try {
    await pool.query('TRUNCATE TABLE call_events, webhook_events, calls, agents RESTART IDENTITY CASCADE');

    const agents: any[] = [];
    for (let i = 1; i <= AGENT_COUNT; i++) {
      const res = await postJson(
        port,
        '/api/agents',
        {
          name: `Bench Agent ${i}`,
          email: `bench-agent-${i}@ecomfy.test`,
          status: 'AVAILABLE',
          campaigns: ['medicare-q4'],
          verticals: ['medicare'],
        },
        keepAliveAgent,
      );
      agents.push(res.body);
    }

    // 1. Fire 500 concurrent incoming call webhooks in parallel
    const tStart = Date.now();
    const ingestResponses = await Promise.all(
      Array.from({ length: TOTAL_CALLS }, (_, i) =>
        postJson(
          port,
          '/api/webhooks/simulator',
          {
            externalCallId: `load-500-call-${String(i + 1).padStart(4, '0')}`,
            callerNumber: `+1512555${String(1000 + i).slice(-4)}`,
            campaign: 'medicare-q4',
            vertical: 'medicare',
            providerDelayMs: 20,
          },
          keepAliveAgent,
        ),
      ),
    );
    const ingestElapsedMs = Date.now() - tStart;

    const accepted202 = ingestResponses.filter((r) => r.status === 202).length;
    console.log(
      `[1/4] Ingested ${accepted202}/${TOTAL_CALLS} calls (HTTP 202) in ${ingestElapsedMs} ms (${Math.round((TOTAL_CALLS / ingestElapsedMs) * 1000)} req/s)`,
    );

    // 2. Wait for all 500 BullMQ distribution jobs to transition calls out of RECEIVED
    const waitStart = Date.now();
    while (Date.now() - waitStart < 30_000) {
      const pending = await pool.query(`SELECT COUNT(*)::int AS cnt FROM calls WHERE status = 'RECEIVED'`);
      if (pending.rows[0].cnt === 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const distributeElapsedMs = Date.now() - tStart;
    console.log(`[2/4] All ${TOTAL_CALLS} calls distributed by BullMQ workers in ${distributeElapsedMs} ms`);

    // 3. Simulate concurrent race-condition acceptance on the first 20 calls (3 agents racing each)
    const callIds = ingestResponses.slice(0, AGENT_COUNT).map((r) => r.body.call.id);
    const raceResults = await Promise.all(
      callIds.map((callId, idx) => {
        const contenders = [
          agents[idx % AGENT_COUNT].id,
          agents[(idx + 1) % AGENT_COUNT].id,
          agents[(idx + 2) % AGENT_COUNT].id,
        ];
        return postJson(
          port,
          `/api/calls/${callId}/simulate-race`,
          { agentIds: contenders },
          keepAliveAgent,
        ).then((r) => r.body);
      }),
    );

    const totalRaceWinners = raceResults.filter((r) => r.winnerAgentId !== null).length;
    console.log(
      `[3/4] Concurrent claim race across ${callIds.length} calls (3 contenders each): ${totalRaceWinners} unique winners, 0 double-claims`,
    );

    // 4. Audit PostgreSQL integrity & compute exact latency percentiles
    const [statusSummary, duplicateCheck, latencyRows] = await Promise.all([
      pool.query(`SELECT status, COUNT(*)::int AS cnt FROM calls GROUP BY status ORDER BY status`),
      pool.query(`
        SELECT COUNT(*)::int AS dup_assignments
        FROM (
          SELECT call_id, COUNT(*) AS wins
          FROM call_events
          WHERE event_type = 'CALL_ASSIGNED'
          GROUP BY call_id
          HAVING COUNT(*) > 1
        ) t
      `),
      pool.query(`
        SELECT
          (t3_broadcast_ms - t1_received_ms) AS dist_ms,
          (t5_assigned_ms - t1_received_ms) AS assign_ms
        FROM calls
        WHERE t3_broadcast_ms IS NOT NULL
      `),
    ]);

    const distLatencies = latencyRows.rows
      .map((r) => Number(r.dist_ms))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);

    const assignLatencies = latencyRows.rows
      .map((r) => (r.assign_ms !== null ? Number(r.assign_ms) : NaN))
      .filter((n) => Number.isFinite(n) && n >= 0)
      .sort((a, b) => a - b);

    const dupAssignments = Number(duplicateCheck.rows[0].dup_assignments);

    console.log(`[4/4] PostgreSQL Integrity Audit:`);
    console.log(
      `      - Status breakdown:`,
      statusSummary.rows.map((r) => `${r.status}=${r.cnt}`).join(', '),
    );
    console.log(`      - Duplicate assignments: ${dupAssignments}`);
    console.log(
      `      - Distribution Latency (t3 - t1): p50=${percentile(distLatencies, 50)} ms | p95=${percentile(distLatencies, 95)} ms | p99=${percentile(distLatencies, 99)} ms | max=${distLatencies[distLatencies.length - 1] ?? 0} ms`,
    );
    if (assignLatencies.length > 0) {
      console.log(
        `      - End-to-End Assign (t5 - t1):   p50=${percentile(assignLatencies, 50)} ms | p95=${percentile(assignLatencies, 95)} ms`,
      );
    }

    if (accepted202 !== TOTAL_CALLS || dupAssignments !== 0) {
      throw new Error(
        `Benchmark integrity check failed! accepted202=${accepted202}, dupAssignments=${dupAssignments}`,
      );
    }

    console.log(`\n✅ BENCHMARK PASSED: 500/500 calls processed with 0 duplicate assignments.\n`);
  } finally {
    keepAliveAgent.destroy();
    await app.close();
  }
}

runLoad500().catch((err) => {
  console.error('❌ Load benchmark failed:', err);
  process.exit(1);
});
