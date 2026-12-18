import { z } from 'zod';
import { json, todayOf, withScope } from '@/lib/server/http';
import { watch } from '@/lib/server/repo/episodes';

export const dynamic = 'force-dynamic';

const after = z.coerce.number().int().min(0);

/** What a page in Watch mode polls: runs that arrived from the logger after `after`, and the station's last check. */
export const GET = (request: Request) =>
  withScope(async (db, scope) => json(await watch(db, scope, after.parse(new URL(request.url).searchParams.get('after') ?? '0'), todayOf(request))));
