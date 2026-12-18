import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RUNNER_PYTHON, needRunner } from './runner';

export interface LoggerSession {
  /** Sends one cue to the control loop and resolves with the words of its answer, without the first: `cue('policy')` gives ['policy', '0']. */
  cue(line: string): Promise<string[]>;
  /** Everything the program printed so far. */
  output(): string;
  stop(): Promise<void>;
}

const SCRIPT = path.resolve(__dirname, '../live/logger-session.py');
const ANSWER: Record<string, string> = { policy: 'driver', human: 'driver', event: 'event', end: 'ended' };

/**
 * Starts tests/live/logger-session.py: a control loop that logs made-up frames through the real aftershock.Logger and takes its
 * cues from the test. The python is the one of AFTERSHOCK_RUNNER_PYTHON, which has aftershock-logger. Stop it in a `finally`.
 */
export async function startLoggerSession(baseURL: string, key: string, model: string, python = RUNNER_PYTHON, env: Record<string, string> = {}): Promise<LoggerSession> {
  if (python === RUNNER_PYTHON) needRunner();
  const home = mkdtempSync(path.join(tmpdir(), 'aftershock-logger-session-'));
  const child = spawn(python, [SCRIPT, '--model', model], {
    env: { ...process.env, ...env, AFTERSHOCK_URL: baseURL, AFTERSHOCK_API_KEY: key, AFTERSHOCK_HOME: home, PYTHONUNBUFFERED: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let printed = '';
  let lines: string[] = [];
  let rest = '';
  child.stdout.on('data', (chunk: Buffer) => {
    printed += chunk.toString();
    const parts = (rest + chunk.toString()).split('\n');
    rest = parts.pop()!;
    lines.push(...parts);
  });
  child.stderr.on('data', (chunk: Buffer) => (printed += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));

  const answer = async (word: string, seconds: number): Promise<string[]> => {
    for (let i = 0; i < seconds * 20; i++) {
      const at = lines.findIndex((line) => line.startsWith(`${word} `));
      if (at >= 0) {
        const found = lines[at].split(' ').slice(1);
        lines = lines.slice(at + 1);
        return found;
      }
      if (child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`the logger session did not answer "${word}" within ${seconds} s:\n${printed}`);
  };
  const stop = async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    rmSync(home, { recursive: true, force: true });
  };
  try {
    // The Logger imports lerobot, and with it torch, before it is ready.
    await answer('ready', 120);
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    async cue(line) {
      child.stdin.write(`${line}\n`);
      return answer(ANSWER[line.split(' ')[0]], line.startsWith('end') ? 150 : 20);
    },
    output: () => printed,
    stop,
  };
}
