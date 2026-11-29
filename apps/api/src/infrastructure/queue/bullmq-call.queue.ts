import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { QueuePort } from '../../domain/ports';

export interface DistributionJobHandlers {
  onDistribute: (callId: string) => Promise<void>;
  onRingTimeout: (callId: string) => Promise<void>;
  onQueueTimeout: (callId: string) => Promise<void>;
}

function getQueueName(): string {
  return process.env.BULLMQ_QUEUE_NAME || 'call-distribution';
}

@Injectable()
export class BullMqCallQueue implements QueuePort, OnModuleDestroy {
  private readonly logger = new Logger(BullMqCallQueue.name);
  private readonly connection: IORedis;
  private readonly workerConnection: IORedis;
  private readonly queue: Queue;
  private readonly queueName: string;
  private worker: Worker | null = null;

  constructor() {
    const redisOptions = {
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT || 6379),
      maxRetriesPerRequest: null,
    };

    this.queueName = getQueueName();
    this.connection = new IORedis(redisOptions);
    this.workerConnection = new IORedis(redisOptions);
    this.queue = new Queue(this.queueName, {
      connection: this.connection,
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }

  startWorker(handlers: DistributionJobHandlers): void {
    if (this.worker) return;
    const concurrency = Number(process.env.BULLMQ_CONCURRENCY || 25);

    this.worker = new Worker(
      this.queueName,
      async (job: Job<{ callId: string }>) => {
        const { callId } = job.data;
        if (job.name === 'distribute') {
          await handlers.onDistribute(callId);
        } else if (job.name === 'ring-timeout') {
          await handlers.onRingTimeout(callId);
        } else if (job.name === 'queue-timeout') {
          await handlers.onQueueTimeout(callId);
        }
      },
      {
        connection: this.workerConnection,
        concurrency,
      },
    );

    this.worker.on('failed', (job, err) => {
      this.logger.error(`BullMQ job ${job?.id} (${job?.name}) failed: ${err.message}`);
    });

    this.logger.log(`BullMQ worker started on "${this.queueName}" with concurrency=${concurrency}`);
  }

  async enqueueDistribution(callId: string, attemptKey?: string): Promise<void> {
    const jobId = attemptKey
      ? `distribute__${callId}__${attemptKey}`
      : `distribute__${callId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'completed' || state === 'failed') {
        await existing.remove();
      }
    }
    await this.queue.add('distribute', { callId }, { jobId });
  }

  async scheduleRingTimeout(callId: string, delayMs: number): Promise<void> {
    const jobId = `ring-timeout__${callId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      await existing.remove().catch(() => undefined);
    }
    await this.queue.add('ring-timeout', { callId }, { jobId, delay: delayMs });
  }

  async scheduleQueueTimeout(callId: string, delayMs: number): Promise<void> {
    const jobId = `queue-timeout__${callId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      await existing.remove().catch(() => undefined);
    }
    await this.queue.add('queue-timeout', { callId }, { jobId, delay: delayMs });
  }

  async cancelTimers(callId: string): Promise<void> {
    for (const prefix of ['ring-timeout', 'queue-timeout']) {
      const job = await this.queue.getJob(`${prefix}__${callId}`);
      if (job) {
        await job.remove().catch(() => undefined);
      }
    }
  }

  async ping(): Promise<boolean> {
    const pong = await this.connection.ping();
    return pong === 'PONG';
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
      this.worker = null;
    }
    await this.queue.close();
    await this.connection.quit();
    await this.workerConnection.quit();
  }
}
