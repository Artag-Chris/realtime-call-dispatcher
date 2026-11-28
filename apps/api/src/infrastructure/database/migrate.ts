import * as fs from 'fs';
import * as path from 'path';
import { createPgPool } from './pool';

async function migrate() {
  const pool = createPgPool();
  try {
    const sqlPath = path.resolve(__dirname, '../../../sql/001_init.sql');
    const sql = fs.readFileSync(sqlPath, 'utf-8');
    await pool.query(sql);
    console.log('[db:migrate] Schema applied successfully (001_init.sql)');
  } finally {
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('[db:migrate] Failed:', err);
  process.exit(1);
});
