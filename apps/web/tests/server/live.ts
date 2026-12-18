// Starts the real app for a client outside this repo's test runners: `next start` on a fresh seeded Postgres database with the fs file store.
// Prints one JSON line {url, api_key, station, blob_dir} when it is up, and takes everything down when stdin closes or on SIGTERM.
// The Python SDK's live suite and the T3 live proofs run against this.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STATION_ID } from '../../lib/domain';
import { buildApp, startApp } from './app';
import { createSeededDatabase } from './database';

const port = Number(process.env.LIVE_PORT ?? Number(process.env.E2E_PORT_BASE ?? 4310) + 3);
const ownDir = process.env.AFTERSHOCK_BLOB_DIR ? null : mkdtempSync(path.join(tmpdir(), 'aftershock-live-'));
Object.assign(process.env, {
  AFTERSHOCK_BLOB_STORE: 'fs',
  AFTERSHOCK_BLOB_DIR: process.env.AFTERSHOCK_BLOB_DIR ?? ownDir,
  // A throwaway signing secret that exists only in this process tree.
  AFTERSHOCK_BLOB_SECRET: randomBytes(32).toString('hex'),
});

async function main() {
  buildApp();
  const database = await createSeededDatabase();
  const app = await startApp(database.url, { port, password: process.env.LIVE_GATE_PASSWORD });
  const { key } = (await app.api('/api/account/api-key', { body: { id: randomUUID() } })).body;

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await app.stop();
    await database.drop();
    if (ownDir) rmSync(ownDir, { recursive: true, force: true });
    process.exit(0);
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.stdin.on('end', stop).resume();

  console.log(JSON.stringify({ url: app.base, api_key: key, station: STATION_ID, blob_dir: process.env.AFTERSHOCK_BLOB_DIR }));
}

void main();
