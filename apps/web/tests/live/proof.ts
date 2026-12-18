// Shared by the T3 live proofs: a real browser signed in to the running app, a shell that keeps a transcript, and the ingest API as a key holder sees it.
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BYPASS_ENV, bypassHeaders, scopeBypass } from './bypass';
import { redactSigned } from './upload-lines';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See the header of this proof for what it needs.`);
  return value;
};

export const URL_ = need('AFTERSHOCK_URL');
export const KEY = need('AFTERSHOCK_API_KEY');
export const OUT = need('PROOF_DIR');
/** The python of a clean virtual environment that has aftershock-logger installed from the built wheel. */
export const PYTHON = need('PROOF_PYTHON');
export const STATION = 'so101-01';

mkdirSync(OUT, { recursive: true });

/**
 * The headers of a request a proof makes to the app through `page.request` or `context.request`, which scopeBypass does not cover.
 * A URL on another origin, such as the runner on 127.0.0.1 or a storage host, gets none.
 */
export const appHeaders = (url: string) => bypassHeaders(URL_, url);
const BYPASS = process.env[BYPASS_ENV];
/** Key values keep their last four characters; the credentials of signed URLs and the protection bypass secret go. */
export const redact = (text: string) => {
  const kept = redactSigned(text.replaceAll(KEY, `aftr_…${KEY.slice(-4)}`));
  return BYPASS ? kept.replaceAll(BYPASS, '…') : kept;
};

let transcript = '';
export function startTranscript(name: string, title: string) {
  transcript = path.join(OUT, name);
  writeFileSync(transcript, `# ${title}\n# ${new Date().toISOString()} against ${URL_}\n\n`);
}
export function say(text: string) {
  process.stdout.write(redact(text) + '\n');
  appendFileSync(transcript, redact(text) + '\n');
}

const quoted = (args: string[]) => args.map((a) => (/^[\w./:=@-]+$/.test(a) ? a : `'${a}'`)).join(' ');

/** Runs a command to its end; its output goes to the transcript. Fails the proof when the command fails, unless `mayFail`. */
export function sh(args: string[], options: { env?: Record<string, string | undefined>; mayFail?: boolean; cwd?: string } = {}) {
  say(`$ ${quoted(args)}`);
  const done = spawnSync(args[0], args.slice(1), { encoding: 'utf8', env: { ...process.env, ...options.env }, cwd: options.cwd, maxBuffer: 1 << 28 });
  const output = (done.stdout + done.stderr).trimEnd();
  say(output + `\n[exit ${done.status}]\n`);
  if (done.status !== 0 && !options.mayFail) throw new Error(`${args[0]} exited with ${done.status}`);
  return output;
}

/** Starts a command and returns at once. `lines` grows as it prints; `done` resolves with its exit code, or null when it was killed. */
export function start(args: string[], options: { env?: Record<string, string | undefined> } = {}) {
  say(`$ ${quoted(args)} &`);
  const child = spawn(args[0], args.slice(1), { env: { ...process.env, ...options.env } });
  const lines: string[] = [];
  let rest = '';
  const take = (chunk: Buffer) => {
    const parts = (rest + chunk.toString()).split('\n');
    rest = parts.pop()!;
    lines.push(...parts);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const done = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, lines, done };
}

export async function api<T>(pathname: string): Promise<T> {
  const response = await fetch(URL_ + pathname, { headers: { authorization: `Bearer ${KEY}`, ...bypassHeaders(URL_, URL_ + pathname) } });
  if (!response.ok) throw new Error(`${pathname} answered ${response.status}`);
  return (await response.json()) as T;
}

export interface V1Pack {
  id: string;
  model: string;
  day: string | null;
  runs: { id: string; index: number; outcome: string }[];
}
export interface V1Run {
  id: string;
  index: number;
  task: string | null;
  frames: number;
  outcome: string;
  episode_outcome: string | null;
  drive: { kind: string; start: number; end: number }[];
  subtask: { label: string; start: number; end: number }[];
  fail?: { frame: number | null; reason: string | null };
  episode_id?: string | null;
  events?: { kind: string; frame: number }[];
}
export const packs = async () => (await api<{ packs: V1Pack[] }>(`/api/v1/packs?station=${STATION}`)).packs;
export const run = async (id: string) => (await api<{ run: V1Run }>(`/api/v1/runs/${id}`)).run;

/**
 * The runs of a model's packs that are not in `known`, in the order they were filed, and the packs that hold them.
 * The database may hold runs of earlier proofs or of other people, so a proof counts the runs it made itself:
 * it takes `runIds` before it starts and asks for what came after.
 */
export const runIds = async (model: string) => new Set((await packs()).filter((p) => p.model === model).flatMap((p) => p.runs.map((r) => r.id)));
export async function runsSince(model: string, known: ReadonlySet<string>) {
  const holding = (await packs()).filter((p) => p.model === model && p.runs.some((r) => !known.has(r.id)));
  return { packs: holding, runs: holding.flatMap((p) => p.runs.filter((r) => !known.has(r.id))) };
}

export interface Session {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  shot(name: string): Promise<void>;
  /** Closes the browser and names the film. */
  finish(video: string): Promise<void>;
}

/** A real Chromium, filmed, signed in through the password gate. The clock is the real one. */
export async function browse(): Promise<Session> {
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: URL_, viewport: { width: 1280, height: 720 }, recordVideo: { dir: OUT, size: { width: 1280, height: 720 } } });
  await scopeBypass(context, URL_);
  const login = await context.request.post('/__login', { form: { password: need('LIVE_GATE_PASSWORD') }, headers: bypassHeaders(URL_, URL_), maxRedirects: 0 });
  if (login.status() !== 303) throw new Error(`gate login answered ${login.status()}, expected 303`);
  const page = await context.newPage();
  return {
    browser,
    context,
    page,
    async shot(name) {
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      say(`[screenshot ${name}.png]`);
    },
    async finish(video) {
      const film = page.video();
      await context.close();
      await browser.close();
      if (film) renameSync(await film.path(), path.join(OUT, video));
      say(`[video ${video}]`);
    },
  };
}

/** The replay example of the Python package, run with the wheel's python. */
export const REPLAY = path.resolve(__dirname, '../../../../packages/logger-py/examples/replay_so101.py');
