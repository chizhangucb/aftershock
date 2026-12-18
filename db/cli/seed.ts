import pg from 'pg';
// The seed reads the prototype's data from the web app's domain modules, so it lives next to them.
import { openDb } from '../../apps/web/lib/server/db.ts';
import { seedDatabase } from '../../apps/web/lib/server/seed.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const { seeded } = await seedDatabase(openDb(pool));
  console.log(seeded ? 'Seeded the prototype account.' : 'The prototype account is already there; nothing changed.');
} finally {
  await pool.end();
}
