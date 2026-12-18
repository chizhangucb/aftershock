import { randomBytes } from 'node:crypto';
import { migrateDatabase } from '@aftershock/db/migrate';
import pg from 'pg';
import { openDb, type Db } from '../../lib/server/db';
import { seedDatabase } from '../../lib/server/seed';

/** A real Postgres the tests may create databases in. There is no in-memory stand-in. */
export function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set. Point it at a local Postgres 16, for example postgres://aftershock@127.0.0.1:5544/postgres.');
  return url;
}

export interface TestDatabase {
  url: string;
  pool: pg.Pool;
  db: Db;
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  /** Closes this handle's connections and leaves the database. It cannot be queried through this handle afterwards. */
  close(): Promise<void>;
  drop(): Promise<void>;
}

async function admin(text: string) {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

/** A fresh database with its own name, dropped by `drop()`. Empty, or a copy of the database named `template`. */
export async function createTestDatabase(template?: string): Promise<TestDatabase> {
  const name = `aftershock_test_${randomBytes(6).toString('hex')}`;
  await admin(`create database ${name}${template ? ` template ${template}` : ''}`);
  const target = new URL(adminUrl());
  target.pathname = `/${name}`;
  const url = target.toString();
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  // drop() closes the pool and then drops the database with force. A connection the server ends in between reports it here;
  // with nobody listening, that report would be an unhandled error of whatever test happens to be running.
  pool.on('error', () => {});
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await pool.end();
  };
  return {
    url,
    pool,
    db: openDb(pool),
    query: async (text, values) => (await pool.query(text, values)).rows,
    close,
    async drop() {
      await close();
      await admin(`drop database if exists ${name} with (force)`);
    },
  };
}

/** A copy of `source` as it is now. Postgres copies a database only while nobody is connected to it, so `source` is closed first. */
export async function copyTestDatabase(source: TestDatabase): Promise<TestDatabase> {
  await source.close();
  return createTestDatabase(new URL(source.url).pathname.slice(1));
}

export async function createSeededDatabase(): Promise<TestDatabase> {
  const database = await createTestDatabase();
  await migrateDatabase(database.url);
  await seedDatabase(database.db);
  return database;
}

export const TABLES = [
  'ab_run', 'ab_session', 'api_key', 'client_mutation', 'company', 'criterion', 'dataset', 'dataset_episode', 'drive_segment', 'edit_log', 'episode', 'episode_file', 'failure', 'failure_event', 'failure_reason',
  'hardware', 'label_proposal', 'model', 'outcome_override', 'pack', 'planner_llm', 'run', 'run_correction', 'runner', 'station', 'subtask', 'subtask_segment', 'task',
  'train_job', 'train_job_claim', 'train_job_event', 'train_job_source',
] as const;

/** Every row of every table as text, in a stable order. Two dumps are equal exactly when the databases hold the same rows. */
export async function dump(database: TestDatabase, tables: readonly string[] = TABLES): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const table of tables) {
    out[table] = (await database.query<{ row: string }>(`select t::text as row from ${table} t order by 1`)).map((r) => r.row);
  }
  return out;
}
