import { Controller, Get, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../infrastructure/repositories/postgres-call.repository';
import { BullMqCallQueue } from '../infrastructure/queue/bullmq-call.queue';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(BullMqCallQueue) private readonly queue: BullMqCallQueue,
  ) {}

  @Get()
  async check() {
    const [dbRes, redisOk] = await Promise.all([
      this.pool.query('SELECT 1 AS ok'),
      this.queue.ping(),
    ]);

    return {
      status: dbRes.rows[0]?.ok === 1 && redisOk ? 'ok' : 'degraded',
      postgres: dbRes.rows[0]?.ok === 1 ? 'connected' : 'error',
      redis: redisOk ? 'connected' : 'error',
      poolMax: Number(process.env.DB_POOL_MAX || 25),
      bullmqConcurrency: Number(process.env.BULLMQ_CONCURRENCY || 25),
      timestamp: new Date().toISOString(),
    };
  }
}
