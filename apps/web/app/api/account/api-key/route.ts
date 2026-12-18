import { issueApiKey } from '@/lib/server/auth';
import { json, withScope } from '@/lib/server/http';

export const dynamic = 'force-dynamic';

/** "New API key": makes the key, or rotates it when one exists. The answer is the only time the key is shown. */
export const POST = () => withScope(async (db, scope) => json(await issueApiKey(db, scope), 201));
