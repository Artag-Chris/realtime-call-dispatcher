import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { io as ioClient, Socket } from 'socket.io-client';
import { AppModule } from '../../src/app.module';
import { PG_POOL } from '../../src/infrastructure/repositories/postgres-call.repository';
import { TwilioTelephonyAdapter } from '../../src/infrastructure/telephony/twilio-telephony.adapter';
import { GlobalExceptionFilter } from '../../src/presentation/global-exception.filter';
import { CallDispatcherService } from '../../src/application/call-dispatcher.service';

async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 5000,
  intervalMs = 40,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fn();
    if (res) return res;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe('Real-Time Call Dispatcher — Integration & Concurrency Suite', () => {
  let app: INestApplication;
  let pool: Pool;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.BULLMQ_QUEUE_NAME = `call-distribution-test-${Date.now()}`;
    process.env.RING_TIMEOUT_MS = '3000';
    process.env.QUEUE_TIMEOUT_MS = '1200';
    process.env.TWILIO_AUTH_TOKEN = 'test_twilio_secret_token';

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === 'string' ? 3001 : address.port;
    baseUrl = `http://127.0.0.1:${port}`;
    process.env.TWILIO_WEBHOOK_URL = `${baseUrl}/api/webhooks/twilio`;
    pool = app.get<Pool>(PG_POOL);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE call_events, webhook_events, calls, agents RESTART IDENTITY CASCADE');
  });

  async function createAgent(idx: number, overrides: Record<string, unknown> = {}) {
    const res = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Agent ${idx}`,
        email: `agent${idx}@dispatcher.test`,
        status: 'AVAILABLE',
        campaigns: ['medicare-q4'],
        verticals: ['medicare'],
        ...overrides,
      }),
    });
    expect(res.status).toBe(201);
    return res.json() as Promise<any>;
  }

  async function ingestSimulatedCall(payload: Record<string, unknown> = {}) {
    return fetch(`${baseUrl}/api/webhooks/simulator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callerNumber: '+15125550100',
        campaign: 'medicare-q4',
        vertical: 'medicare',
        providerDelayMs: 25,
        ...payload,
      }),
    });
  }

  it('GET /health confirms PostgreSQL and Redis connectivity', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('ok');
    expect(body.postgres).toBe('connected');
    expect(body.redis).toBe('connected');
  });

  it('Scenario 1: 10 agents accept simultaneously -> exactly 1 winner, 9 receive 409 Conflict, losers receive WS cancel', async () => {
    const agents = await Promise.all(Array.from({ length: 10 }, (_, i) => createAgent(i + 1)));

    // Connect two agents via Socket.IO to verify live cancel notification
    const sockets: Socket[] = [];
    const cancelledEvents: Array<{ agentId: string; payload: any }> = [];

    for (const agent of agents.slice(0, 3)) {
      const sock = ioClient(baseUrl, { transports: ['websocket'] });
      await new Promise<void>((resolve) => sock.on('connect', () => resolve()));
      await new Promise<void>((resolve) =>
        sock.emit('agent:register', { agentId: agent.id }, () => resolve()),
      );
      sock.on('call:cancelled', (payload) => {
        cancelledEvents.push({ agentId: agent.id, payload });
      });
      sockets.push(sock);
    }

    const ingestRes = await ingestSimulatedCall({ externalCallId: 'race-call-001' });
    expect(ingestRes.status).toBe(202);
    const { call } = (await ingestRes.json()) as any;

    // Wait for BullMQ worker to transition call to DISTRIBUTING
    await waitFor(async () => {
      const r = await fetch(`${baseUrl}/api/calls/${call.id}`);
      const c = (await r.json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });

    // Fire 10 simultaneous accept requests
    const responses = await Promise.all(
      agents.map((a) =>
        fetch(`${baseUrl}/api/calls/${call.id}/accept`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: a.id }),
        }),
      ),
    );

    const winners = responses.filter((r) => r.status === 201 || r.status === 200);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(winners.length).toBe(1);
    expect(conflicts.length).toBe(9);

    // Verify database consistency & Scenario 4 timestamps (t0..t5)
    const detailRes = await fetch(`${baseUrl}/api/calls/${call.id}`);
    const details = (await detailRes.json()) as any;
    expect(details.status).toBe('ASSIGNED');
    expect(details.assignedAgentId).toBeTruthy();
    expect(details.t0ProviderMs).toBeLessThanOrEqual(details.t1ReceivedMs);
    expect(details.t1ReceivedMs).toBeLessThanOrEqual(details.t2DistributingMs);
    expect(details.t2DistributingMs).toBeLessThanOrEqual(details.t3BroadcastMs);
    expect(details.t3BroadcastMs).toBeLessThanOrEqual(details.t4AcceptReceivedMs);
    expect(details.t4AcceptReceivedMs).toBeLessThanOrEqual(details.t5AssignedMs);
    expect(details.metrics.timeToAssignMs).toBeGreaterThanOrEqual(0);

    // Verify losing connected sockets received call:cancelled
    await waitFor(async () => (cancelledEvents.length >= 2 ? true : false), 2000);
    expect(cancelledEvents.every((e) => e.payload.reason === 'ALREADY_CLAIMED')).toBe(true);

    // Verify exactly 1 BUSY agent with accepted_calls = 1
    const agentsRes = await fetch(`${baseUrl}/api/agents`);
    const allAgents = (await agentsRes.json()) as any[];
    expect(allAgents.filter((a) => a.status === 'BUSY').length).toBe(1);
    expect(allAgents.filter((a) => a.acceptedCalls === 1).length).toBe(1);
    expect(allAgents.filter((a) => a.acceptedCalls === 0).length).toBe(9);

    for (const s of sockets) s.disconnect();
  });

  it('Scenario 5: 5 duplicate webhooks in parallel -> exactly 1 call created, 4 deduplicated', async () => {
    await createAgent(1);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        ingestSimulatedCall({ externalCallId: 'dup-webhook-xyz-999' }),
      ),
    );

    const bodies = await Promise.all(responses.map((r) => r.json() as Promise<any>));
    const created = bodies.filter((b) => b.deduplicated === false);
    const deduplicated = bodies.filter((b) => b.deduplicated === true);

    expect(created.length).toBe(1);
    expect(deduplicated.length).toBe(4);

    const uniqueIds = new Set(bodies.map((b) => b.call.id));
    expect(uniqueIds.size).toBe(1);

    const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM calls');
    expect(countRes.rows[0].cnt).toBe(1);
  });

  it('Scenario 3: Agent disconnect before accept AND post-accept before bridge recovers cleanly', async () => {
    const a1 = await createAgent(1);
    const a2 = await createAgent(2);

    // --- Part A: Disconnect BEFORE accept ---
    const sock1 = ioClient(baseUrl, { transports: ['websocket'] });
    await new Promise<void>((resolve) => sock1.on('connect', () => resolve()));
    await new Promise<void>((resolve) =>
      sock1.emit('agent:register', { agentId: a1.id }, () => resolve()),
    );

    const res1 = await ingestSimulatedCall({ externalCallId: 'disc-pre-001' });
    const { call: call1 } = (await res1.json()) as any;

    await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${call1.id}`)).json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });

    // Agent 1 loses WS connection before accepting
    sock1.disconnect();

    await waitFor(async () => {
      const ag = (await (await fetch(`${baseUrl}/api/agents/${a1.id}`)).json()) as any;
      return ag.status === 'OFFLINE' ? ag : null;
    });

    // Call is still DISTRIBUTING and Agent 2 can claim it
    const accept2 = await fetch(`${baseUrl}/api/calls/${call1.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a2.id }),
    });
    expect(accept2.status).toBe(201);

    // Complete call1 so Agent 2 is AVAILABLE again, and bring Agent 1 back AVAILABLE
    await fetch(`${baseUrl}/api/calls/${call1.id}/complete`, { method: 'POST' });
    await fetch(`${baseUrl}/api/agents/${a1.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'AVAILABLE' }),
    });

    // --- Part B: Disconnect JUST AFTER accept (before bridge IN_PROGRESS) ---
    const res2 = await ingestSimulatedCall({ externalCallId: 'disc-post-002' });
    const { call: call2 } = (await res2.json()) as any;

    await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${call2.id}`)).json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });

    const accept1 = await fetch(`${baseUrl}/api/calls/${call2.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a1.id }),
    });
    expect(accept1.status).toBe(201);

    // Agent 1 drops connection right after accepting (before bridge)
    const discRes = await fetch(`${baseUrl}/api/agents/${a1.id}/disconnect`, { method: 'POST' });
    expect(discRes.status).toBe(201);
    const discBody = (await discRes.json()) as any;
    expect(discBody.revertedCallIds).toContain(call2.id);

    // Call automatically reverted to DISTRIBUTING so Agent 2 can claim it
    const call2After = (await (await fetch(`${baseUrl}/api/calls/${call2.id}`)).json()) as any;
    expect(call2After.status).toBe('DISTRIBUTING');
    expect(call2After.assignedAgentId).toBeNull();

    const accept2Again = await fetch(`${baseUrl}/api/calls/${call2.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a2.id }),
    });
    expect(accept2Again.status).toBe(201);
  });

  it('Scenario 6: No agents available -> QUEUED -> auto-assigned when agent becomes AVAILABLE, or UNASSIGNED on timeout', async () => {
    const a1 = await createAgent(1, { status: 'OFFLINE' });

    // Case 6A: Call enters QUEUED, then agent becomes AVAILABLE -> promoted to DISTRIBUTING
    const resA = await ingestSimulatedCall({ externalCallId: 'no-agent-promoted-001' });
    const { call: callA } = (await resA.json()) as any;

    await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${callA.id}`)).json()) as any;
      return c.status === 'QUEUED' ? c : null;
    });

    await fetch(`${baseUrl}/api/agents/${a1.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'AVAILABLE' }),
    });

    const promoted = await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${callA.id}`)).json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });
    expect(promoted.notifiedAgentIds).toContain(a1.id);

    // Set agent back OFFLINE for Case 6B: QUEUED -> expires -> UNASSIGNED
    await fetch(`${baseUrl}/api/agents/${a1.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'OFFLINE' }),
    });

    const resB = await ingestSimulatedCall({ externalCallId: 'no-agent-timeout-002' });
    const { call: callB } = (await resB.json()) as any;

    const unassigned = await waitFor(
      async () => {
        const c = (await (await fetch(`${baseUrl}/api/calls/${callB.id}`)).json()) as any;
        return c.status === 'UNASSIGNED' ? c : null;
      },
      4000,
    );
    expect(unassigned.status).toBe('UNASSIGNED');
  });

  it('Caller hangup while ringing cancels agents and sets status HUNG_UP', async () => {
    await createAgent(1);
    const res = await ingestSimulatedCall({ externalCallId: 'hangup-001' });
    const { call } = (await res.json()) as any;

    await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${call.id}`)).json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });

    const hangupRes = await fetch(`${baseUrl}/api/calls/${call.id}/hangup`, { method: 'POST' });
    expect(hangupRes.status).toBe(201);
    const hung = (await hangupRes.json()) as any;
    expect(hung.status).toBe('HUNG_UP');
  });

  it('TwilioTelephonyAdapter validates HMAC-SHA1 X-Twilio-Signature before ingesting', async () => {
    await createAgent(1);
    const payload = {
      CallSid: 'CA9876543210abcdef',
      From: '+14155551234',
      Campaign: 'medicare-q4',
      Vertical: 'medicare',
    };

    // Invalid signature -> 401
    const badRes = await fetch(`${baseUrl}/api/webhooks/twilio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Twilio-Signature': 'invalid-signature',
      },
      body: JSON.stringify(payload),
    });
    expect(badRes.status).toBe(401);

    // Valid signature -> 202 Accepted
    const validSig = TwilioTelephonyAdapter.computeSignature(
      process.env.TWILIO_AUTH_TOKEN!,
      process.env.TWILIO_WEBHOOK_URL!,
      payload,
    );
    const okRes = await fetch(`${baseUrl}/api/webhooks/twilio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Twilio-Signature': validSig,
      },
      body: JSON.stringify(payload),
    });
    expect(okRes.status).toBe(202);
    const body = (await okRes.json()) as any;
    expect(body.call.provider).toBe('twilio');
    expect(body.call.externalCallId).toBe('CA9876543210abcdef');
  });

  it('End-to-end Idempotency: retrying accept/bridge/complete by same winning agent never double-counts or throws 409', async () => {
    const a1 = await createAgent(1);
    const a2 = await createAgent(2);

    const res = await ingestSimulatedCall({ externalCallId: 'idemp-lifecycle-001' });
    const { call } = (await res.json()) as any;

    await waitFor(async () => {
      const c = (await (await fetch(`${baseUrl}/api/calls/${call.id}`)).json()) as any;
      return c.status === 'DISTRIBUTING' ? c : null;
    });

    // First accept wins
    const firstAccept = await fetch(`${baseUrl}/api/calls/${call.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a1.id }),
    });
    expect(firstAccept.status).toBe(201);
    const firstBody = (await firstAccept.json()) as any;
    expect(firstBody.idempotentReplay).toBe(false);

    // Same winning agent retries accept -> idempotent replay, accepted_calls stays 1!
    const retryAccept = await fetch(`${baseUrl}/api/calls/${call.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a1.id }),
    });
    expect(retryAccept.status).toBe(201);
    const retryBody = (await retryAccept.json()) as any;
    expect(retryBody.idempotentReplay).toBe(true);

    // Different agent trying to accept still gets 409 Conflict
    const otherAccept = await fetch(`${baseUrl}/api/calls/${call.id}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: a2.id }),
    });
    expect(otherAccept.status).toBe(409);

    // Bridge twice -> second is idempotent replay
    const b1 = await (await fetch(`${baseUrl}/api/calls/${call.id}/bridge`, { method: 'POST' })).json() as any;
    const b2 = await (await fetch(`${baseUrl}/api/calls/${call.id}/bridge`, { method: 'POST' })).json() as any;
    expect(b1.idempotentReplay).toBe(false);
    expect(b2.idempotentReplay).toBe(true);

    // Complete twice -> second is idempotent replay
    const c1 = await (await fetch(`${baseUrl}/api/calls/${call.id}/complete`, { method: 'POST' })).json() as any;
    const c2 = await (await fetch(`${baseUrl}/api/calls/${call.id}/complete`, { method: 'POST' })).json() as any;
    expect(c1.idempotentReplay).toBe(false);
    expect(c2.idempotentReplay).toBe(true);

    // Verify accepted_calls is still strictly 1
    const agentAfter = (await (await fetch(`${baseUrl}/api/agents/${a1.id}`)).json()) as any;
    expect(agentAfter.acceptedCalls).toBe(1);
    expect(agentAfter.status).toBe('AVAILABLE');
  });

  it('Stale heartbeat sweep automatically marks silent-disconnect agents OFFLINE', async () => {
    const a1 = await createAgent(1);
    // Simulate agent heartbeat expired 60 seconds ago
    await pool.query(
      `UPDATE agents SET last_heartbeat_at = NOW() - INTERVAL '60 seconds' WHERE id = $1`,
      [a1.id],
    );

    const dispatcher = app.get(CallDispatcherService);
    const recovered = await dispatcher.sweepStaleAgents(15_000);
    expect(recovered).toContain(a1.id);

    const agentAfter = (await (await fetch(`${baseUrl}/api/agents/${a1.id}`)).json()) as any;
    expect(agentAfter.status).toBe('OFFLINE');
  });

  it('GlobalExceptionFilter returns 400 on malformed UUID and 409 on duplicate agent email', async () => {
    const badUuid = await fetch(`${baseUrl}/api/calls/not-a-valid-uuid`);
    expect(badUuid.status).toBe(400);

    await createAgent(1, { email: 'unique@dispatcher.test' });
    const dupAgent = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate',
        email: 'unique@dispatcher.test',
        campaigns: ['medicare-q4'],
        verticals: ['medicare'],
      }),
    });
    expect(dupAgent.status).toBe(409);
  });
});
