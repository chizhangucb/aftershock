import type { PersistedState } from '../contract';
import type { SubtaskAgreement } from '../domain';
import type { WatchStart } from '../server/ingest/contract';
import type { Action } from './actions';
import { reducer } from './reducer';
import { initialState, type AppState } from './state';
import { createSync, type SyncIo } from './sync';

export interface Store {
  /** The state the store was made with, which is what the server rendered. */
  initial: AppState;
  getState(): AppState;
  dispatch(action: Action): void;
  subscribe(listener: () => void): () => void;
}

/** A store on its own: actions only change the page. `after` sees every action with the states around it. */
export function createStore(initial: AppState = initialState(), after?: (action: Action, prev: AppState, next: AppState) => void): Store {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    initial,
    getState: () => state,
    dispatch(action) {
      const prev = state;
      state = reducer(prev, action);
      if (state !== prev) listeners.forEach((l) => l());
      after?.(action, prev, state);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The store of one page: it starts from what the database holds and sends every persisted action back to it. */
export function createAppStore(persisted: PersistedState, io: SyncIo, watch?: WatchStart, agreement?: SubtaskAgreement[]): Store {
  const store = createStore(initialState(persisted, watch, agreement), (action, prev, next) => sync(action, prev, next));
  const sync = createSync(store, io);
  return store;
}
