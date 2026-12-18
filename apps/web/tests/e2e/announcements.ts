import type { Page } from '@playwright/test';

/**
 * Keeps every message the Review live region gains from now on, one entry for each element added to it, which is what a
 * screen reader queues from a polite region of additions. "Saved" follows a change as soon as the server answers, so a test
 * starts this before the key and reads `announcements`.
 */
export const keepAnnouncements = (page: Page) =>
  page.evaluate(() => {
    const heard = ((window as unknown as { heard: string[] }).heard = [] as string[]);
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) heard.push(node.textContent ?? '');
    }).observe(document.getElementById('rlive')!, { childList: true });
  });
export const announcements = (page: Page) => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
