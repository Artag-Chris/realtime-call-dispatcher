import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config();

export function createPgPool(): Pool {
  const connectionString =
    process.env.DATABASE_URL ||
    'postgresql://dispatcher:dispatcher_secret@localhost:5432/call_dispatcher';

  const max = Number(process.env.DB_POOL_MAX || 25);

  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}
