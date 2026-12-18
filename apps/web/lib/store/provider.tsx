'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { localToday, type SubtaskAgreement } from '../domain';
import type { PersistedState } from '../contract';
import type { WatchStart } from '../server/ingest/contract';
import { createAppStore, type Store } from './store';
import type { SyncIo } from './sync';

/** Fired on `document` each time saving starts (`detail` true) or everything is saved (false). */
export const SYNC_EVENT = 'aftershock:sync';

/** Fired on `document` when a save gets no answer (`detail` false) and when the server answers again (true). */
export const REACH_EVENT = 'aftershock:reach';

/** The browser side of the sync layer. Nothing here runs while the server renders, because nothing dispatches there. */
const browserIo: SyncIo = {
  async post(path, body) {
    // keepalive lets a request finish after the page is closed or reloaded.
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
    return { status: response.status, body: await response.json().catch(() => null) };
  },
  newId: () => crypto.randomUUID(),
  today: () => localToday(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onLeave(flush) {
    if (typeof window !== 'undefined') addEventListener('pagehide', flush);
  },
  fail: () => location.reload(),
  reach(answering) {
    if ((document.documentElement.dataset.server !== 'unreachable') === answering) return;
    document.documentElement.dataset.server = answering ? 'ok' : 'unreachable';
    document.dispatchEvent(new CustomEvent(REACH_EVENT, { detail: answering }));
  },
  saving(busy) {
    document.documentElement.dataset.sync = busy ? 'saving' : 'saved';
    document.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: busy }));
  },
};

const StoreContext = createContext<Store | null>(null);

/** Gives the screens below one store, started from what the server component read from the database. */
export function StoreProvider({ persisted, watch, agreement, children }: { persisted: PersistedState; watch?: WatchStart; agreement?: SubtaskAgreement[]; children: ReactNode }) {
  const [store] = useState(() => createAppStore(persisted, browserIo, watch, agreement));
  return <StoreContext value={store}>{children}</StoreContext>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('the screen is not inside a StoreProvider');
  return store;
}
