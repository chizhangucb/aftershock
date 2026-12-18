import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { MIGRATIONS_DIR } from './migrate';

/**
 * Read-only questions about a database, each one statement that runs as it stands in any SQL console.
 * A table that does not exist yet answers "absent" instead of failing the report.
 */
export const FACT_QUERIES = {
  server: `select current_setting('server_version') as server_version`,
  btree_gist: `select extname, extversion from pg_extension where extname = 'btree_gist'`,
  exclusion_constraints: `select conrelid::regclass::text as "table", conname from pg_constraint where contype = 'x' order by 1, 2`,
  journal: `select id, created_at, left(hash, 12) as hash from drizzle.__drizzle_migrations order by created_at`,
  triggers: `select c.relname as "table", t.tgname as trigger, p.proname as function from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal order by 1, 2`,
  results_v2: `select to_regclass('public.ab_run') is not null as ab_run, to_regclass('public.ab_session') is not null as ab_session, exists (select 1 from pg_type where typname = 'ab_arm') as ab_arm_enum, (select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'pack' and column_name = 'same_setup') as pack_same_setup_nullable`,
  runs: `select count(*)::int as rows, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as digest from run t`,
  subtask_segments: `select count(*)::int as rows, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as digest from subtask_segment t`,
  failures: `select count(*)::int as rows, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as digest from failure t`,
} as const;

export type FactName = keyof typeof FACT_QUERIES;
type Row = Record<string, unknown>;
export type Facts = Record<FactName, Row[] | 'absent'>;

// 42P01 undefined_table, 3F000 invalid_schema_name: the object the question is about has not been made yet.
const ABSENT = new Set(['42P01', '3F000']);

export async function readFacts(url: string): Promise<Facts> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const facts = {} as Facts;
    for (const name of Object.keys(FACT_QUERIES) as FactName[]) {
      try {
        facts[name] = (await client.query(FACT_QUERIES[name])).rows;
      } catch (error) {
        if (!ABSENT.has(String((error as { code?: unknown }).code))) throw error;
        facts[name] = 'absent';
      }
    }
    return facts;
  } finally {
    await client.end();
  }
}

export interface JournalLine {
  tag: string;
  /** A row of the database carries this file's journal time. The migrator skips a file by that time alone. */
  applied: boolean;
  /** The stored hash is the hash of the file as it is now. False for a file rewritten after it was applied. */
  hashMatches: boolean | null;
}

/** Each migration file of this checkout against the rows a database holds. */
export function journalLines(facts: Facts): JournalLine[] {
  const journal = JSON.parse(readFileSync(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  const rows = facts.journal === 'absent' ? [] : facts.journal;
  return journal.entries.map(({ tag, when }) => {
    const row = rows.find((r) => Number(r.created_at) === when);
    const hash = createHash('sha256').update(readFileSync(path.join(MIGRATIONS_DIR, `${tag}.sql`))).digest('hex');
    return { tag, applied: !!row, hashMatches: row ? hash.startsWith(String(row.hash)) : null };
  });
}

/** What kind of host a connection string names, with nothing of the string itself. */
export function hostKind(url: string): 'neon direct' | 'neon pooled' | 'other' {
  const { hostname } = new URL(url);
  if (!hostname.endsWith('.neon.tech')) return 'other';
  return hostname.split('.')[0].endsWith('-pooler') ? 'neon pooled' : 'neon direct';
}

/** An error as a log may show it: its code and its message with every connection string and host name taken out. */
export function redactError(error: unknown, urls: string[]): string {
  const parts: string[] = [];
  // drizzle wraps the driver's error, and the driver's code (ETIMEDOUT, 28P01, 08P01) is what names the failure.
  for (let e = error as { code?: unknown; message?: unknown; cause?: unknown } | undefined; e && parts.length < 4; e = e.cause as typeof e) {
    parts.push(`${e.code ? `[${String(e.code)}] ` : ''}${String(e.message ?? e).split('\n')[0]}`);
  }
  let text = parts.join(' <- ');
  for (const url of urls) {
    const { hostname, password } = new URL(url);
    for (const secret of [url, hostname, decodeURIComponent(password)]) if (secret.length >= 6) text = text.replaceAll(secret, '…');
  }
  return text.replace(/postgres(ql)?:\/\/\S+/g, '…');
}
