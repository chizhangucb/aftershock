import { loadAccount } from '@/lib/server/auth';
import { json, withScope } from '@/lib/server/http';

export const dynamic = 'force-dynamic';

export const GET = () => withScope(async (db, scope) => json(await loadAccount(db, scope)));
