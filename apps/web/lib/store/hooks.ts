'use client';

import { useSyncExternalStore } from 'react';
import type { Task } from '../domain';
import { useStore } from './provider';
import { activeTask, type AppState, type Mode, type Route } from './state';

/**
 * Subscribes to one part of the app state.
 * The selector must return a slice or a primitive as stored, never a fresh object, or the component re-renders forever.
 * Derive view data from the selected slices with the pure functions in lib/domain.
 */
export function useAppState<T>(select: (state: AppState) => T): T {
  const store = useStore();
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.getState()),
    () => select(store.initial),
  );
}

export const useDispatch = () => useStore().dispatch;

export const useRoute = (): Route | null => useAppState((s) => s.route);
export const useMode = (): Mode => useAppState((s) => s.mode);
export const useActiveTask = (): Task => activeTask(useAppState((s) => s.tasks));
