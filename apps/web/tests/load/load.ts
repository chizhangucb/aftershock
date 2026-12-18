// A load test of a running AfterShock server: `pnpm --filter @aftershock/web load`.
// Needs LOAD_URL (the server), LOAD_GATE_PASSWORD (its gate password) and a database that may be written to: it makes a new API
// key, which revokes the one before, sends episodes and edits runs. Never point it at a database someone uses.
// Optional: LOAD_SECONDS per scenario (default 15) and LOAD_SCALE, which multiplies every concurrency (default 1).
// It prints one line per scenario and writes the same numbers as JSON to LOAD_OUT when that is set.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import os from 'node:os';

const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};
const BASE = need('LOAD_URL').replace(/\/$/, '');
const SECONDS = Number(process.env.LOAD_SECONDS ?? 15);
const SCALE = Number(process.env.LOAD_SCALE ?? 1);

interface Result {
  scenario: string;
  concurrency: number;
  seconds: number;
  requests: number;
  perSecond: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Answers by status; a request that got no answer is counted under "none". */
  statuses: Record<string, number>;
}

const quantile = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);

/** Runs `one` from `concurrency` loops at once for the set time and reports how long each call took, in milliseconds. */
async function run(scenario: string, concurrency: number, one: (worker: number, n: number) => Promise<number>): Promise<Result> {
  const times: number[] = [];
  const statuses: Record<string, number> = {};
  const workers = Math.max(1, Math.round(concurrency * SCALE));
  const started = performance.now();
  const until = started + SECONDS * 1000;
  await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      for (let n = 0; performance.now() < until; n++) {
        const t0 = performance.now();
        const status = await one(worker, n).catch(() => 0);
        times.push(performance.now() - t0);
        statuses[status || 'none'] = (statuses[status || 'none'] ?? 0) + 1;
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const round = (ms: number) => Math.round(ms * 10) / 10;
  const result = {
    scenario, concurrency: workers, seconds: round(seconds), requests: times.length, perSecond: round(times.length / seconds),
    p50: round(quantile(times, 0.5)), p95: round(quantile(times, 0.95)), p99: round(quantile(times, 0.99)), max: round(times.at(-1) ?? 0), statuses,
  };
  console.log(`${scenario.padEnd(46)} c=${String(workers).padStart(3)}  ${String(result.requests).padStart(6)} calls  ${String(result.perSecond).padStart(7)}/s  p50 ${result.p50} ms  p95 ${result.p95} ms  p99 ${result.p99} ms  max ${result.max} ms  ${JSON.stringify(statuses)}`);
  return result;
}

async function main() {
  const login = await fetch(`${BASE}/__login`, { method: 'POST', body: new URLSearchParams({ password: need('LOAD_GATE_PASSWORD') }), redirect: 'manual' });
  if (login.status !== 303) throw new Error(`The gate answered ${login.status} to the password.`);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const page = { headers: { cookie } };
  const post = (body: unknown) => ({ method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const status = (response: Response) => response.arrayBuffer().then(() => response.status);

  const boot = (await (await fetch(`${BASE}/api/bootstrap`, page)).json()) as { station: { name: string }; state: { packs: { id: string; runs: { id: string }[] }[]; tasks: { name: string; inUse: boolean }[] } };
  const runs = boot.state.packs.flatMap((p) => p.runs.map((r) => r.id));
  const task = boot.state.tasks.find((t) => t.inUse)!.name;
  const key = ((await (await fetch(`${BASE}/api/account/api-key`, post({ id: randomUUID() }))).json()) as { key: string }).key;
  const keyed = (body?: unknown) => ({ method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  console.log(`Server ${BASE}, station ${boot.station.name}, ${runs.length} runs in ${boot.state.packs.length} model runs. Client on ${os.cpus().length} x ${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB. ${SECONDS} s per scenario.`);

  const results: Result[] = [];
  results.push(await run('the page, signed in (server render)', 10, async () => status(await fetch(`${BASE}/`, page))));
  results.push(await run('GET /api/bootstrap (whole page state)', 10, async () => status(await fetch(`${BASE}/api/bootstrap`, page))));
  // An open page asks for what arrived after the last arrival it has seen, which is nothing most of the time.
  const { cursor } = (await (await fetch(`${BASE}/api/watch?after=0`, page)).json()) as { cursor: number };
  results.push(await run('GET /api/watch (the poll of an open page)', 50, async () => status(await fetch(`${BASE}/api/watch?after=${cursor}`, page))));
  results.push(await run('GET /api/stations (header menu)', 20, async () => status(await fetch(`${BASE}/api/stations`, page))));
  results.push(await run('the gate, no session (401 page)', 50, async () => status(await fetch(`${BASE}/`))));
  results.push(await run('GET /api/v1/whoami (key check)', 50, async () => status(await fetch(`${BASE}/api/v1/whoami`, keyed()))));
  results.push(
    await run('POST review edit: quality of a run', 10, async (worker, n) =>
      status(await fetch(`${BASE}/api/runs/${runs[(worker * 7 + n) % runs.length]}/edits`, post({ id: randomUUID(), edit: { type: 'set_quality', quality: (n % 5) + 1 } }))),
    ),
  );
  // One whole episode per call, as a logger sends it: start, three signed uploads of 64 kB each, end.
  const file = (name: string) => {
    const bytes = randomBytes(64 * 1024);
    return { name, bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), content_type: name.endsWith('.mp4') ? 'video/mp4' : 'application/vnd.apache.parquet' };
  };
  results.push(
    await run('ingest: one whole episode (5 requests)', 8, async (worker) => {
      const id = randomUUID();
      const frames = 300;
      const start = await fetch(`${BASE}/api/v1/episodes`, keyed({
        id, station: boot.station.name, task, fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'wrist', width: 640, height: 480 }],
        features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } }, started_at: new Date().toISOString(), source: 'logger', model: `load test model ${worker % 4}`,
      }));
      if (start.status !== 201) return status(start);
      await start.arrayBuffer();
      const files = ['frames.parquet', 'videos/top.mp4', 'videos/wrist.mp4'].map(file);
      const grants = (await (await fetch(`${BASE}/api/v1/episodes/${id}/uploads`, keyed({ files: files.map(({ name, size, sha256, content_type }) => ({ name, size, sha256, content_type })) }))).json()) as { files: { url: string; method: string; headers: Record<string, string> }[] };
      for (const [i, grant] of grants.files.entries()) {
        const put = await fetch(new URL(grant.url, BASE), { method: grant.method, headers: grant.headers, body: new Uint8Array(files[i].bytes) });
        if (put.status !== 200) return status(put);
        await put.arrayBuffer();
      }
      return status(await fetch(`${BASE}/api/v1/episodes/${id}/end`, keyed({
        outcome: 'success',
        manifest: {
          frames, fps_measured: { mean: 30, min: 29.5, max: 30.4 }, duration_s: frames / 30,
          features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', 'observation.images.top', 'observation.images.wrist'],
          cameras: ['top', 'wrist'].map((name) => ({ name, frames, width: 640, height: 480, codec: 'h264' })),
          drivers: [['policy', 0, frames]], has_policy_action: true, task, files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
        },
      })));
    }),
  );
  const after = (await (await fetch(`${BASE}/api/bootstrap`, page)).json()) as { state: { packs: { runs: unknown[] }[] } };
  const runsAfter = after.state.packs.reduce((n, p) => n + p.runs.length, 0);
  console.log(`After ingest the station has ${runsAfter} runs.`);
  results.push(await run(`the page again, with ${runsAfter} runs`, 10, async () => status(await fetch(`${BASE}/`, page))));
  results.push(await run(`GET /api/bootstrap again, with ${runsAfter} runs`, 10, async () => status(await fetch(`${BASE}/api/bootstrap`, page))));

  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify({ base: BASE, seconds: SECONDS, scale: SCALE, cpus: os.cpus().length, cpu: os.cpus()[0].model.trim(), results }, null, 2) + '\n');
  const failed = results.filter((r) => Object.keys(r.statuses).some((s) => s === 'none' || Number(s) >= 500));
  if (failed.length) {
    console.error(`Server errors or lost requests in: ${failed.map((r) => r.scenario).join('; ')}`);
    process.exit(1);
  }
}

void main();
