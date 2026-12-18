import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';

const ROOT = path.resolve(__dirname, '../../../..');
/** Holds a copy of every seeded table, so a test can put the database back without seeding again. */
const SNAPSHOT = 'e2e_seed';
const TEMPLATE_ENV = 'E2E_TEMPLATE_DATABASE';

/** A real Postgres the harness may create databases in, the same one the database and API suites use. */
function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set. Point it at a local Postgres 16, for example postgres://aftershock@127.0.0.1:5544/postgres.');
  return url;
}

const urlOf = (name: string) => {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
};

async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await client.query<T>(text);
    return Array.isArray(result) ? [] : result.rows;
  } finally {
    await client.end();
  }
}

const admin = (text: string) => query(adminUrl(), text);

const tablesOf = async (url: string) =>
  (await query<{ tablename: string }>(url, `select tablename from pg_tables where schemaname = 'public' order by 1`)).map((r) => r.tablename);

/**
 * Makes this run's template: a fresh database, migrated and seeded with the same two commands a deploy runs,
 * plus a copy of every seeded table. Returns what drops it and every database made from it.
 */
export async function createTemplate(): Promise<() => Promise<void>> {
  const name = `aftershock_e2e_${randomBytes(5).toString('hex')}`;
  const drop = async () => {
    const made = await query<{ datname: string }>(adminUrl(), `select datname from pg_database where datname like '${name}%'`);
    for (const { datname } of made) await admin(`drop database if exists ${datname} with (force)`);
  };
  await admin(`create database ${name}`);
  try {
    const url = urlOf(name);
    for (const script of ['migrate', 'seed']) {
      execFileSync('pnpm', ['--filter', '@aftershock/db', script], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, DATABASE_URL: url } });
    }
    const tables = await tablesOf(url);
    await query(url, [`create schema ${SNAPSHOT}`, ...tables.map((t) => `create table ${SNAPSHOT}.${t} as table public.${t}`)].join('; '));
  } catch (error) {
    await drop();
    throw error;
  }
  process.env[TEMPLATE_ENV] = name;
  return drop;
}

export interface WorkerDatabase {
  url: string;
  /** Puts every table back to the seed. */
  reset(): Promise<void>;
  query<T extends pg.QueryResultRow>(text: string): Promise<T[]>;
}

/** One worker's own copy of the template, so tests that run side by side never see each other's rows. */
export async function createWorkerDatabase(workerIndex: number): Promise<WorkerDatabase> {
  const template = process.env[TEMPLATE_ENV];
  if (!template) throw new Error('the e2e template database was not created; the app target needs the global setup');
  const name = `${template}_w${workerIndex}`;
  await admin(`create database ${name} template ${template}`);
  const url = urlOf(name);
  const tables = await tablesOf(url);
  // One statement holds every insert, because foreign keys are checked when a statement ends: the tables need no order.
  const restore = `with ${tables.map((t, i) => `i${i} as (insert into public.${t} overriding system value select * from ${SNAPSHOT}.${t})`).join(', ')} select 1`;
  const reset = `begin; truncate ${tables.map((t) => `public.${t}`).join(', ')} restart identity cascade; ${restore}; commit`;
  return { url, reset: async () => void (await query(url, reset)), query: (text) => query(url, text) };
}
