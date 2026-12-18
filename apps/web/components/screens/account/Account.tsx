'use client';

import { ACCOUNT } from '@/lib/domain';
import { useAppState, useDispatch, useRoute } from '@/lib/store';

export function Account() {
  const route = useRoute();
  const account = useAppState((s) => s.account);
  const station = useAppState((s) => s.station.name);
  const dispatch = useDispatch();
  return (
    <section className="view" id="v-account" hidden={route !== 'account'}>
      <div className="acct">
        <h2>My account</h2>
        <dl>
          <dt>Company</dt>
          <dd>{account.company}</dd>
          <dt>Stations</dt>
          <dd className="mono" id="acstations">{(account.stations ?? [station]).join(', ')}</dd>
          <dt>API key</dt>
          <dd>
            <span className="mono" id="key">
              {account.key}
            </span>{' '}
            <span className="muted" id="keynote">
              {account.note}
            </span>
          </dd>
        </dl>
        <details>
          <summary>Connect your agent</summary>
          <pre className="mono">{ACCOUNT.mcpCommand}</pre>
        </details>
        <button className="btn" type="button" id="newkey" onClick={() => dispatch({ type: 'account/requestKey' })}>
          New API key
        </button>
      </div>
    </section>
  );
}
