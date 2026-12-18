import { App } from '@/components/App';
import { NoDatabase } from '@/components/NoDatabase';
import { getDb } from '@/lib/server/db';
import { DOWN, NOT_SEEDED, UNCONFIGURED, chosenStation } from '@/lib/server/http';
import { NO_TODAY, atOneMoment, findScope, loadState } from '@/lib/server/repo/state';
import type { PersistedState } from '@/lib/contract';
import type { WatchStart } from '@/lib/server/ingest/contract';
import { watchStart } from '@/lib/server/repo/episodes';
import { reviewAgreement } from '@/lib/server/repo/labels';
import type { SubtaskAgreement } from '@/lib/domain';

// The page is read from the database on every request, never at build time.
export const dynamic = 'force-dynamic';

// Postgres class 42: a table or column is missing, so the migrations have not run.
const notMigrated = (error: unknown) => /^42/.test(String((error as { cause?: { code?: unknown } })?.cause?.code ?? (error as { code?: unknown })?.code ?? ''));

/** What the store starts from, or the sentence to show when the database cannot give it. */
async function load(): Promise<{ persisted: PersistedState; watch: WatchStart; agreement: SubtaskAgreement[] } | string> {
  const db = getDb();
  if (!db) return UNCONFIGURED;
  try {
    const scope = await findScope(db, await chosenStation());
    if (!scope) return NOT_SEEDED;
    const watch = await watchStart(db, scope);
    // The Rules card on Run shows the agreement from the first paint; the page asks again each time Run shows.
    const { agreement } = await reviewAgreement(db, scope);
    return { persisted: await atOneMoment(db, (tx) => loadState(tx, scope, NO_TODAY)), watch, agreement };
  } catch (error) {
    if (notMigrated(error)) return NOT_SEEDED;
    console.error(error);
    return DOWN;
  }
}

export default async function Page() {
  const loaded = await load();
  return typeof loaded === 'string' ? <NoDatabase reason={loaded} /> : <App persisted={loaded.persisted} watch={loaded.watch} agreement={loaded.agreement} />;
}
