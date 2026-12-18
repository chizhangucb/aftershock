'use client';

import type { PersistedState } from '@/lib/contract';
import type { SubtaskAgreement } from '@/lib/domain';
import type { WatchStart } from '@/lib/server/ingest/contract';
import { StoreProvider, useAppEffects } from '@/lib/store';
import '@/styles/added.css';
import { Header } from './Header';
import { ServerNotice } from './ServerNotice';
import { Account } from './screens/account/Account';
import { Results } from './screens/results/Results';
import { Review } from './screens/review/Review';
import { Run } from './screens/run/Run';
import { Station } from './screens/station/Station';
import { Train } from './screens/train/Train';

/** The single page. Every screen stays mounted and the route only hides or shows it, so screen state survives navigation. */
export function App({ persisted, watch, agreement }: { persisted: PersistedState; watch?: WatchStart; agreement?: SubtaskAgreement[] }) {
  return (
    <StoreProvider persisted={persisted} watch={watch} agreement={agreement}>
      <Screens />
    </StoreProvider>
  );
}

function Screens() {
  useAppEffects();
  return (
    <>
      <Header />
      <main>
        <Station />
        <Run />
        <Account />
        <Review />
        <Train />
        <Results />
      </main>
      <ServerNotice />
    </>
  );
}
