import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createWorkerDatabase } from './database';
import { PORTS } from './target';

const WEB = path.resolve(__dirname, '../..');

export interface AppServer {
  url: string;
  /** This worker's own database, for a test that must put a row where no route does. */
  databaseUrl: string;
  /** Puts the database back to the seed. */
  reset(): Promise<void>;
  /** Runs SQL on this worker's database, for a test that looks at or changes what the database holds behind the app's back. */
  query<T extends Record<string, unknown>>(text: string): Promise<T[]>;
  /** Stops `next start` and starts it again on the same database. */
  restart(): Promise<void>;
  stop(): Promise<void>;
  start(): Promise<void>;
}

/** The built app on this worker's own port and its own seeded database. */
export async function startAppServer(workerIndex: number, parallelIndex: number): Promise<AppServer> {
  const database = await createWorkerDatabase(workerIndex);
  // Past the prototype server (base + 1) and the API suite's server (base + 2).
  const port = PORTS.app + 10 + parallelIndex;
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;

  const stop = async () => {
    const running = child;
    child = undefined;
    if (!running || running.exitCode !== null) return;
    const exited = new Promise((resolve) => running.once('exit', resolve));
    process.kill(-running.pid!, 'SIGTERM');
    await exited;
  };

  const start = async () => {
    const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', GATE_PASSWORD: process.env.E2E_GATE_PASSWORD ?? '', DATABASE_URL: database.url };
    // Its own process group, so stopping it also stops the server pnpm starts underneath.
    child = spawn('pnpm', ['exec', 'next', 'start', '-H', '127.0.0.1', '-p', String(port)], { cwd: WEB, env, stdio: 'ignore', detached: true });
    for (let i = 0; ; i++) {
      const health = await fetch(`${url}/api/health`).then((r) => (r.ok ? r.json() : null), () => null);
      if (health?.db === 'ok') return;
      if (i === 150) throw new Error(`next start on port ${port} did not answer /api/health with a database within 30 s`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };

  await start();
  return {
    url,
    databaseUrl: database.url,
    reset: database.reset,
    query: database.query,
    async restart() {
      await stop();
      await start();
    },
    stop,
    start,
  };
}
