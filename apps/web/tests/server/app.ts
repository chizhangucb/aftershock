import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../..', import.meta.url));
// Next to the screenshot harness ports (base and base + 1), so one E2E_PORT_BASE moves every test server together.
const PORT = Number(process.env.E2E_PORT_BASE ?? 4310) + 2;

/** Builds the app once. `next start` then serves that build for every server the suite starts. */
export function buildApp() {
  if (process.env.API_TEST_SKIP_BUILD === '1') return;
  execFileSync('pnpm', ['build'], { cwd: WEB, stdio: 'pipe', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
}

// A JSON answer whose shape each test asserts for itself.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface App {
  base: string;
  /** Signed-in fetch: carries the gate cookie and JSON headers. */
  api(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string }): Promise<{ status: number; body: Json; setCookie: string[] }>;
  /** The signed-in page at a path, as the browser gets it. */
  html(path: string, extraCookie?: string): Promise<{ status: number; text: string }>;
  /** A request with no gate cookie. */
  anonymous(path: string, headers?: Record<string, string>): Promise<{ status: number; body: Json; text: string }>;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/** Starts the built app with `next start`. Pass no database URL to run it unconfigured. */
export async function startApp(databaseUrl: string | undefined, options: { port?: number; password?: string } = {}): Promise<App> {
  const port = options.port ?? PORT;
  const base = `http://127.0.0.1:${port}`;
  // A throwaway gate password that exists only in this process tree.
  const password = options.password ?? randomBytes(24).toString('base64url');
  let child: ChildProcess | undefined;
  let cookie = '';

  const stop = async () => {
    const running = child;
    child = undefined;
    if (!running || running.exitCode !== null) return;
    const exited = new Promise((resolve) => running.once('exit', resolve));
    process.kill(-running.pid!, 'SIGTERM');
    await exited;
  };

  const start = async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', GATE_PASSWORD: password };
    delete env.DATABASE_URL;
    if (databaseUrl) env.DATABASE_URL = databaseUrl;
    // Its own process group, so stopping it also stops the server pnpm starts underneath.
    child = spawn('pnpm', ['exec', 'next', 'start', '-H', '127.0.0.1', '-p', String(port)], { cwd: WEB, env, stdio: 'ignore', detached: true });
    for (let i = 0; i < 150; i++) {
      const up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
      if (up) break;
      if (i === 149) throw new Error('next start did not answer /api/health within 30 s');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const login = await fetch(`${base}/__login`, { method: 'POST', body: new URLSearchParams({ password }), redirect: 'manual' });
    if (login.status !== 303) throw new Error(`gate login answered ${login.status}, expected 303`);
    cookie = login.headers.getSetCookie()[0].split(';')[0];
  };

  await start();
  return {
    base,
    async api(path, init = {}) {
      const response = await fetch(base + path, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: { cookie: init.cookie ? `${cookie}; ${init.cookie}` : cookie, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      return { status: response.status, body: await response.json(), setCookie: response.headers.getSetCookie() };
    },
    async html(path, extraCookie) {
      const response = await fetch(base + path, { headers: { cookie: extraCookie ? `${cookie}; ${extraCookie}` : cookie } });
      return { status: response.status, text: await response.text() };
    },
    async anonymous(path, headers = {}) {
      const response = await fetch(base + path, { headers });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {}
      return { status: response.status, body, text };
    },
    async restart() {
      await stop();
      await start();
    },
    stop,
  };
}
