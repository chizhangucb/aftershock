import * as schema from '@aftershock/db/schema';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';

export { schema };
/** A connection or an open transaction; repositories take either. */
export type Db = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export const openDb = (pool: pg.Pool): Db => drizzle(pool, { schema, casing: 'snake_case' });

interface Handle {
  url: string;
  pool: pg.Pool;
  db: Db;
}
// Kept on globalThis so a dev-server reload reuses the pool and does not leak connections.
const slot = globalThis as { __aftershockDb?: Handle };

/** The app's database, or null when DATABASE_URL is not set. Works unchanged with Neon's pooled string and local Postgres. */
export function getDb(): Db | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  if (slot.__aftershockDb?.url !== url) {
    void slot.__aftershockDb?.pool.end();
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    // An idle client dropped by the server must not crash the process; the next query reconnects.
    pool.on('error', () => {});
    slot.__aftershockDb = { url, pool, db: openDb(pool) };
  }
  return slot.__aftershockDb.db;
}

export type DbStatus = 'unconfigured' | 'ok' | 'down';

export async function dbStatus(): Promise<DbStatus> {
  const db = getDb();
  if (!db) return 'unconfigured';
  try {
    await db.execute(sql`select 1`);
    return 'ok';
  } catch {
    return 'down';
  }
}
