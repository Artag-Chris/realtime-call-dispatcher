import { createPgPool } from './pool';

const DEFAULT_AGENTS = [
  {
    name: 'Sofia Ramirez',
    email: 'sofia.ramirez@callops.io',
    status: 'AVAILABLE',
    campaigns: ['medicare-q4', 'aca-open-enrollment', 'final-expense-us'],
    verticals: ['health', 'medicare', 'life'],
  },
  {
    name: 'Marcus Vance',
    email: 'marcus.vance@callops.io',
    status: 'AVAILABLE',
    campaigns: ['medicare-q4', 'auto-shield-tx'],
    verticals: ['medicare', 'auto'],
  },
  {
    name: 'Elena Rostova',
    email: 'elena.rostova@callops.io',
    status: 'AVAILABLE',
    campaigns: ['medicare-q4', 'aca-open-enrollment', 'auto-shield-tx'],
    verticals: ['health', 'medicare', 'auto'],
  },
  {
    name: 'David Morales',
    email: 'david.morales@callops.io',
    status: 'AVAILABLE',
    campaigns: ['final-expense-us', 'aca-open-enrollment'],
    verticals: ['life', 'health'],
  },
  {
    name: 'Claire Bennett',
    email: 'claire.bennett@callops.io',
    status: 'OFFLINE',
    campaigns: ['medicare-q4', 'final-expense-us'],
    verticals: ['medicare', 'life'],
  },
];

async function seed() {
  const pool = createPgPool();
  try {
    for (const agent of DEFAULT_AGENTS) {
      await pool.query(
        `INSERT INTO agents (name, email, status, campaigns, verticals, last_heartbeat_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (email) DO NOTHING`,
        [agent.name, agent.email, agent.status, agent.campaigns, agent.verticals],
      );
    }
    console.log(`[db:seed] Seeded ${DEFAULT_AGENTS.length} default agents`);
  } finally {
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('[db:seed] Failed:', err);
  process.exit(1);
});
