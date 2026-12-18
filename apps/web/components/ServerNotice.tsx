'use client';

import { useSyncExternalStore } from 'react';
import { REACH_EVENT } from '@/lib/store';

const subscribe = (changed: () => void) => {
  document.addEventListener(REACH_EVENT, changed);
  return () => document.removeEventListener(REACH_EVENT, changed);
};

/** One line at the foot of every screen while a change waits for a server that does not answer. Nothing is drawn otherwise. */
export function ServerNotice() {
  const unreachable = useSyncExternalStore(subscribe, () => document.documentElement.dataset.server === 'unreachable', () => false);
  if (!unreachable) return null;
  return (
    <p className="offline" id="offline" role="status">
      Not saved yet. The server is not answering. Your changes stay on this page and are sent as soon as it answers.
    </p>
  );
}
