import { json, packOf, withScope } from '@/lib/server/http';
import { reviewAgreement } from '@/lib/server/repo/labels';

export const dynamic = 'force-dynamic';

export const GET = (request: Request) =>
  withScope(async (db, scope) => {
    const { detector, toleranceS, runs, suspects } = await reviewAgreement(db, scope, packOf(request));
    return json({ detector, toleranceS, runs, runIds: suspects });
  });
