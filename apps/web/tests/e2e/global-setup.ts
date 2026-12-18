import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { createTemplate } from './database';

/** App target only: builds the app once and makes the seeded template every worker copies its database from. */
export default async function globalSetup() {
  if (process.env.E2E_SKIP_BUILD !== '1') {
    execFileSync('pnpm', ['build'], { cwd: path.resolve(__dirname, '../..'), stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  }
  const dropDatabases = await createTemplate();
  return async () => {
    await dropDatabases();
    // Only the directory playwright.config.ts made for this run; one the caller pointed at is theirs.
    const blobs = process.env.AFTERSHOCK_BLOB_DIR;
    if (blobs && path.basename(blobs).startsWith('aftershock-e2e-blobs-')) rmSync(blobs, { recursive: true, force: true });
  };
}
