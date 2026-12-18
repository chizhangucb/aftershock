'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/** The address this page is open at. Empty while the server renders, so the first client render matches it. */
export const useOrigin = () => useSyncExternalStore(never, () => location.origin, () => '');
