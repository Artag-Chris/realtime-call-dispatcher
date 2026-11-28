-- Ecomfy Real-Time Call Dispatcher Schema
-- Idempotent DDL with ACID concurrency & webhook deduplication constraints

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Agents table
CREATE TABLE IF NOT EXISTS agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  email VARCHAR(180) UNIQUE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'BUSY', 'OFFLINE')),
  campaigns TEXT[] NOT NULL DEFAULT '{}',
  verticals TEXT[] NOT NULL DEFAULT '{}',
  received_calls INTEGER NOT NULL DEFAULT 0,
  accepted_calls INTEGER NOT NULL DEFAULT 0,
  rejected_calls INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agents_status ON agents (status);
CREATE INDEX IF NOT EXISTS idx_agents_campaigns ON agents USING GIN (campaigns);
CREATE INDEX IF NOT EXISTS idx_agents_verticals ON agents USING GIN (verticals);

-- 2. Calls table with t0..t5 latency instrumentation and provider idempotency key
CREATE TABLE IF NOT EXISTS calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(40) NOT NULL DEFAULT 'simulator',
  external_call_id VARCHAR(160) NOT NULL,
  caller_number VARCHAR(32) NOT NULL,
  campaign VARCHAR(100) NOT NULL,
  vertical VARCHAR(100) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'RECEIVED'
    CHECK (status IN (
      'RECEIVED',
      'QUEUED',
      'DISTRIBUTING',
      'ASSIGNED',
      'IN_PROGRESS',
      'COMPLETED',
      'NO_ANSWER',
      'HUNG_UP',
      'UNASSIGNED'
    )),
  assigned_agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
  notified_agent_ids UUID[] NOT NULL DEFAULT '{}',
  rejected_agent_ids UUID[] NOT NULL DEFAULT '{}',
  -- Latency timestamps in epoch milliseconds (server clock as single source of truth)
  t0_provider_ms BIGINT NOT NULL,
  t1_received_ms BIGINT NOT NULL,
  t2_distributing_ms BIGINT,
  t3_broadcast_ms BIGINT,
  t4_accept_received_ms BIGINT,
  t5_assigned_ms BIGINT,
  bridged_at_ms BIGINT,
  ended_at_ms BIGINT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_calls_provider_external_id UNIQUE (provider, external_call_id)
);

CREATE INDEX IF NOT EXISTS idx_calls_status ON calls (status);
CREATE INDEX IF NOT EXISTS idx_calls_campaign_vertical ON calls (campaign, vertical);
CREATE INDEX IF NOT EXISTS idx_calls_created_at ON calls (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_assigned_agent ON calls (assigned_agent_id);

-- 3. Webhook idempotency log
CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(40) NOT NULL,
  external_call_id VARCHAR(160) NOT NULL,
  event_type VARCHAR(60) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_webhook_events_idempotency UNIQUE (provider, external_call_id, event_type)
);

-- 4. Call lifecycle audit events
CREATE TABLE IF NOT EXISTS call_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  event_type VARCHAR(60) NOT NULL,
  from_status VARCHAR(24),
  to_status VARCHAR(24),
  agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  timestamp_ms BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_events_call_id ON call_events (call_id, timestamp_ms);
