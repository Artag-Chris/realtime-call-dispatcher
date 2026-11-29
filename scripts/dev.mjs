import { spawn, spawnSync } from 'child_process';
import * as net from 'net';

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function runSync(cmd, args, label) {
  console.log(`\n[dispatcher] >>> ${label}...`);
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: isWin,
  });
  if (res.status !== 0) {
    console.error(`[dispatcher] Step failed: ${label} (exit ${res.status})`);
    process.exit(res.status ?? 1);
  }
}

function waitForPort(host, port, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ host, port });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for ${host}:${port}`));
        } else {
          setTimeout(attempt, 500);
        }
      });
    };
    attempt();
  });
}

async function main() {
  const recreate = process.argv.includes('--recreate');

  if (recreate) {
    runSync('docker', ['compose', 'down', '-v'], 'Recreating Docker volumes (down -v)');
  }

  runSync('docker', ['compose', 'up', '-d', 'postgres', 'redis'], 'Starting PostgreSQL 16 & Redis 7');

  console.log('[dispatcher] Waiting for PostgreSQL (5432) and Redis (6379)...');
  await waitForPort('127.0.0.1', 5432, 30000);
  await waitForPort('127.0.0.1', 6379, 30000);
  // Brief pause for Postgres entrypoint init to settle
  await new Promise((r) => setTimeout(r, 1500));

  runSync(npmCmd, ['run', 'db:migrate'], 'Applying database schema');
  runSync(npmCmd, ['run', 'db:seed'], 'Seeding default agents');

  console.log('\n[dispatcher] Starting API (http://localhost:3001) & Dashboard (http://localhost:3000)...\n');

  const children = [
    spawn(npmCmd, ['run', 'dev:api'], { stdio: 'inherit', shell: isWin }),
    spawn(npmCmd, ['run', 'dev:web'], { stdio: 'inherit', shell: isWin }),
  ];

  const shutdown = () => {
    for (const child of children) {
      if (!child.killed) {
        child.kill('SIGINT');
      }
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  for (const child of children) {
    child.on('exit', (code) => {
      if (code && code !== 0) {
        console.error(`[dispatcher] Child process exited with code ${code}`);
      }
    });
  }
}

main().catch((err) => {
  console.error('[dispatcher] Startup failed:', err);
  process.exit(1);
});
