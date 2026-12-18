import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

/**
 * The database the migrate commands work on. DATABASE_URL_UNPOOLED wins: on Neon it is the direct host, and the app's own
 * DATABASE_URL is the pooled one.
 */
export const migrationUrl = (env: Record<string, string | undefined> = process.env) => env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;

/** Brings a database up to the newest migration. Running it again changes nothing. */
export async function migrateDatabase(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR });
  } finally {
    await pool.end();
  }
}
