import { json, withScope } from '@/lib/server/http';
import { stationResults } from '@/lib/server/repo/stations';

export const dynamic = 'force-dynamic';

/** B12. The outcome counts of every model and planner at every station of the company, for Results to pool or split by station. */
export const GET = () => withScope(async (db, scope) => json({ rows: await stationResults(db, scope) }));
