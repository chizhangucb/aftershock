'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { WatchAnswer } from '../server/ingest/contract';
import type { Action } from './actions';
import { localToday } from '../domain';
import { useAppState, useDispatch } from './hooks';
import { useStore } from './provider';
import { MODE_STORAGE_KEY, THEME_STORAGE_KEY, parseLink, parseRoute } from './state';

export const TICK_MS = 100;
export const TAKEOVER_END_MS = 2500;
/** How long Run's pill shows a run the logger just sent. */
export const ARRIVAL_SHOWN_MS = 1800;
export const REGENERATE_MS = 1200;
export const AUTO_DETECT_MS = 1000;
export const RECORD_DEMO_MS = 700;
export const WATCH_POLL_MS = 2000;

/** Wall-clock "HH:MM" for a run saved now. */
export const clockNow = () => new Date().toTimeString().slice(0, 5);

function useInterval(active: boolean, ms: number, action: () => Action, key: unknown = 0) {
  const dispatch = useDispatch();
  const make = useRef(action);
  useEffect(() => {
    make.current = action;
  });
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => dispatch(make.current()), ms);
    return () => clearInterval(id);
  }, [active, ms, key, dispatch]);
}

function useTimeout(active: boolean, ms: number, action: () => Action, key: unknown = 0) {
  const dispatch = useDispatch();
  const make = useRef(action);
  useEffect(() => {
    make.current = action;
  });
  useEffect(() => {
    if (!active) return;
    const id = setTimeout(() => dispatch(make.current()), ms);
    return () => clearTimeout(id);
  }, [active, ms, key, dispatch]);
}

/**
 * Watch mode: asks every two seconds which runs arrived from the logger and what its last check said.
 * Station, Run and Review ask; a hidden tab does not, and asks once when it shows again.
 */
function useWatchPolling() {
  const store = useStore();
  const dispatch = useDispatch();
  const active = useAppState((s) => s.ready && s.mode === 'log' && (s.route === 'station' || s.route === 'run' || s.route === 'review'));
  useEffect(() => {
    if (!active) return;
    let asking = false;
    const ask = async () => {
      if (asking || document.visibilityState === 'hidden') return;
      asking = true;
      try {
        const response = await fetch(`/api/watch?after=${store.getState().watch.cursor}&today=${localToday()}`);
        if (response.ok) dispatch({ type: 'server/watch', ...((await response.json()) as WatchAnswer) });
      } catch {
        // The server could not be reached; the next poll asks again from the same arrival number.
      } finally {
        asking = false;
      }
    };
    const id = setInterval(ask, WATCH_POLL_MS);
    document.addEventListener('visibilitychange', ask);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [active, store, dispatch]);
}

/**
 * Everything the store needs from the browser: the URL, saved mode, document attributes and every timer.
 * Mounted once by the shell. Timers only dispatch actions, so a mocked clock drives the whole app.
 */
export function useAppEffects() {
  const dispatch = useDispatch();
  const ready = useAppState((s) => s.ready);
  const route = useAppState((s) => s.route);
  const mode = useAppState((s) => s.mode);
  const theme = useAppState((s) => s.theme);
  const live = useAppState((s) => s.run.live);
  const takeovers = useAppState((s) => s.run.takeovers);
  const gen = useAppState((s) => s.planner.gen);
  const arrived = useAppState((s) => s.watch.arrived);
  const detecting = useAppState((s) => s.station.detectN !== null);
  const recTasks = useAppState((s) => s.station.rec.map((r) => r.task).join(','));

  useEffect(() => {
    let storedMode: string | null = null;
    try {
      storedMode = localStorage.getItem(MODE_STORAGE_KEY);
    } catch {}
    let storedTheme: string | null = null;
    try {
      storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {}
    dispatch({ type: 'app/init', hash: location.hash, search: location.search, storedMode, storedTheme, today: localToday() });
    const onHash = () => dispatch({ type: 'route/set', ...parseLink(location.hash) });
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, [dispatch]);

  // Navigation that starts in the store (a Results run opening in Review) moves the URL to match.
  useEffect(() => {
    if (ready && route && parseRoute(location.hash) !== route) location.hash = '#' + route;
  }, [ready, route]);

  // "system" leaves the attribute off, so the device's own scheme picks the palette, as in the prototype.
  useLayoutEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [ready, theme]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {}
    const root = document.documentElement;
    root.dataset.mode = mode;
    const color = getComputedStyle(root).getPropertyValue(mode === 'log' ? '--watch' : '--drive').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    // The theme decides which palette --drive and --watch come from, so the meta tag follows it too.
  }, [ready, mode, theme]);

  useInterval(live.phase === 'running', TICK_MS, () => ({ type: 'run/tick' }), live.phase === 'running' ? live.id : 0);
  useTimeout(gen, REGENERATE_MS, () => ({ type: 'planner/regenerated' }));
  useWatchPolling();
  useTimeout(arrived !== null, ARRIVAL_SHOWN_MS, () => ({ type: 'watch/arrivalShown' }), arrived?.n);
  useInterval(detecting, AUTO_DETECT_MS, () => ({ type: 'station/autoDetectTick' }));

  // The prototype ends a run 2.5 s after each takeover and never cancels that timer on hand-back.
  const firstTakeover = useRef(takeovers);
  useEffect(() => {
    if (takeovers === firstTakeover.current) return;
    setTimeout(() => dispatch({ type: 'run/autoEnd' }), TAKEOVER_END_MS);
  }, [takeovers, dispatch]);

  const recTimers = useRef(new Map<number, ReturnType<typeof setInterval>>());
  useEffect(() => {
    const timers = recTimers.current;
    const tasks = recTasks ? recTasks.split(',').map(Number) : [];
    for (const task of tasks) {
      if (!timers.has(task)) timers.set(task, setInterval(() => dispatch({ type: 'station/recordDemoTick', task }), RECORD_DEMO_MS));
    }
    for (const [task, id] of timers) {
      if (!tasks.includes(task)) {
        clearInterval(id);
        timers.delete(task);
      }
    }
  }, [recTasks, dispatch]);
}
