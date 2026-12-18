import { z } from 'zod';
import { abPhotoRequest } from '@/lib/server/contract';
import { body, json, uuidParam, withScope } from '@/lib/server/http';
import { loadAbPhoto, saveAbPhoto } from '@/lib/server/repo/ab';

export const dynamic = 'force-dynamic';

const slot = z.object({ pair: z.coerce.number().int().min(0), position: z.coerce.number().int().min(0).max(1) });

/** B14. The photo of the scene as a run of the session started, which the next reset is matched against. */
export const GET = (request: Request, context: { params: Promise<{ sessionId: string }> }) =>
  withScope(async (db, scope) => {
    const query = new URL(request.url).searchParams;
    const { pair, position } = slot.parse({ pair: query.get('pair'), position: query.get('position') });
    const jpeg = await loadAbPhoto(db, scope, uuidParam((await context.params).sessionId), pair, position);
    return new Response(new Uint8Array(jpeg), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' } });
  });

export const POST = (request: Request, context: { params: Promise<{ sessionId: string }> }) =>
  withScope(async (db, scope) => {
    const saved = await saveAbPhoto(db, scope, uuidParam((await context.params).sessionId), await body(request, abPhotoRequest));
    return json(saved, saved.applied ? 201 : 200);
  });
