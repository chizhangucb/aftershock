import pg from 'pg';
import { openDb } from '../../apps/web/lib/server/db.ts';
import { PERF_RUNS, seedPerfPack } from '../../apps/web/lib/server/seed-perf.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const { seeded, packId } = await seedPerfPack(openDb(pool));
  console.log(seeded ? `Added the performance pack: ${PERF_RUNS} runs in pack ${packId}.` : `The performance pack is already there (pack ${packId}); nothing changed.`);
} finally {
  await pool.end();
}
