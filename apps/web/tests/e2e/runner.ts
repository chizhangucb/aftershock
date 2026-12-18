import type { Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ingestEpisode, keyClient, type KeyClient } from '../server/episodes';

/** A program that holds the API key: it sends episodes as the logger does and speaks the training protocol as a runner does. */
export interface KeyHolder {
  key: string;
  v1: KeyClient;
  /** One run with stored files. `drivers` is the manifest's run-length list. */
  episode(options?: Parameters<typeof ingestEpisode>[1]): ReturnType<typeof ingestEpisode>;
  register(name?: string): Promise<string>;
  claim(runnerId: string): Promise<{ id: string; claim: string } | null>;
  /** Reports on a claimed job. `seq` must grow by one per job. Answers what the server said. */
  event(job: { id: string; claim: string }, seq: number, body: Record<string, unknown>): Promise<{ status: number; body: { ok?: boolean; cancel?: boolean } }>;
}

export async function keyHolder(page: Page, baseURL: string): Promise<KeyHolder> {
  const made = await page.request.post('/api/account/api-key', { data: { id: randomUUID() } });
  const { key } = (await made.json()) as { key: string };
  const v1 = keyClient(() => baseURL, () => key);
  return {
    key,
    v1,
    episode: (options) => ingestEpisode(v1, options),
    async register(name = 'test-runner') {
      const answer = await v1('/api/v1/runner/register', { body: { id: randomUUID(), name, host: 'gpu-box', gpus: [], backends: ['lerobot'], version: '0.1.0' } });
      if (answer.status >= 300) throw new Error(`register answered ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body.runner_id as string;
    },
    async claim(runnerId) {
      // The id of the claim request is the claim the job is then held under.
      const claim = randomUUID();
      const answer = await v1('/api/v1/runner/claim', { body: { id: claim, runner_id: runnerId } });
      if (answer.status >= 300) throw new Error(`claim answered ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body.job ? { id: answer.body.job.id as string, claim } : null;
    },
    event: (job, seq, body) => v1(`/api/v1/runner/jobs/${job.id}/events`, { body: { id: randomUUID(), seq, claim: job.claim, ...body } }),
  };
}

/** The python that has aftershock-runner installed. The behavior tests of the Run screen start the real program with it. */
export const RUNNER_PYTHON = process.env.AFTERSHOCK_RUNNER_PYTHON ?? '';

export function needRunner() {
  if (!RUNNER_PYTHON || !existsSync(RUNNER_PYTHON)) {
    throw new Error('AFTERSHOCK_RUNNER_PYTHON is not set to a python that has aftershock-runner installed. These tests start the real `aftershock-runner drive --replay`.');
  }
}

export interface ReplayOptions {
  /** The frames also say which subtask they belong to (see fixtures/make-replay-dataset.py). */
  subtasks?: boolean;
  /** How long the recording is, at 30 fps. 240 unless a test needs the run to last longer than 8 s. */
  frames?: number;
}

/** A scripted subtask plan for runs started with `planner` (`--plan`): each step holds a subtask of the station's task for its frames, the last to the end. */
export interface ScriptedPlan {
  planner: string;
  steps: { subtask: number; frames?: number }[];
}

const datasets = new Map<string, string>();
/** A small recorded dataset, made once per worker with the SDK: cameras top and wrist. */
export function replayDataset({ subtasks = false, frames = 240 }: ReplayOptions = {}): string {
  const kind = `${subtasks} ${frames}`;
  const made = datasets.get(kind);
  if (made) return made;
  needRunner();
  const root = path.join(mkdtempSync(path.join(tmpdir(), 'aftershock-e2e-replay-')), 'so101_demo');
  execFileSync(RUNNER_PYTHON, [path.resolve(__dirname, 'fixtures/make-replay-dataset.py'), root, ...(subtasks ? ['--subtasks'] : []), '--frames', String(frames)], { stdio: 'pipe' });
  datasets.set(kind, root);
  return root;
}

export interface DriveRunner {
  address: string;
  token: string;
  /** Everything the program printed so far. */
  output(): string;
  stop(): Promise<void>;
}

/**
 * Starts the real `aftershock-runner drive --replay` for one test: it answers this app's origin only and uploads with `key`.
 * Stop it in a `finally`.
 */
export async function startDriveRunner(baseURL: string, key: string, options: ReplayOptions & { plan?: ScriptedPlan } = {}): Promise<DriveRunner> {
  const root = mkdtempSync(path.join(tmpdir(), 'aftershock-e2e-drive-'));
  const planFile = path.join(root, 'plan.json');
  if (options.plan) writeFileSync(planFile, JSON.stringify({ steps: options.plan.steps }));
  const child: ChildProcess = spawn(
    RUNNER_PYTHON,
    ['-m', 'aftershock_runner.cli', 'drive', '--origin', baseURL, '--station', 'so101-01', '--replay', replayDataset(options), '--port', '0', '--root', path.join(root, 'recorded'), ...(options.plan ? ['--plan', `${options.plan.planner}=${planFile}`] : [])],
    { env: { ...process.env, AFTERSHOCK_URL: baseURL, AFTERSHOCK_API_KEY: key, AFTERSHOCK_HOME: path.join(root, 'home'), PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let printed = '';
  child.stdout!.on('data', (chunk: Buffer) => (printed += chunk.toString()));
  child.stderr!.on('data', (chunk: Buffer) => (printed += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    rmSync(root, { recursive: true, force: true });
  };
  for (let i = 0; i < 600; i++) {
    const address = /Runner address: (\S+)/.exec(printed)?.[1];
    const token = /Session token:\s+(\S+)/.exec(printed)?.[1];
    if (address && token) return { address, token, output: () => printed, stop };
    if (child.exitCode !== null) throw new Error(`aftershock-runner drive exited with ${child.exitCode}:\n${printed}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  throw new Error(`aftershock-runner drive did not print its address within 60 s:\n${printed}`);
}
