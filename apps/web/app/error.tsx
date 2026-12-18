'use client';

import { NoDatabase } from '@/components/NoDatabase';

/** Shown in place of the page when drawing it failed in the browser. What was saved is on the server; a reload reads it again. */
export default function PageError() {
  return <NoDatabase reason="This page stopped working. Everything that was saved is still on the server. Load the page again to carry on." link={{ href: '/', text: 'Load AfterShock again' }} />;
}
