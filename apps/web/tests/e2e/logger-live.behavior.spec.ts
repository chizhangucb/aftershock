import type { Page } from '@playwright/test';
import { expect, open, saved, test } from './harness';
import { startLoggerSession } from './logger-session';
import { keyHolder } from './runner';
import { TARGET } from './target';

// What a logger says while it records, on the real app: who drives its open episode shows in the station list, and the failure
// events its control loop marked show on the run in Review like the ones placed by hand. The control loop is
// tests/live/logger-session.py, which logs through the real aftershock.Logger; its frames are made up, and there is no robot.
test.skip(TARGET === 'prototype', 'the prototype has no logger');
test.use({ viewport: { width: 1280, height: 800 }, frozen: false });
test.describe.configure({ timeout: 240_000 });

const MODEL = 'logger session';
const row = (page: Page) => page.locator('#stlist [role="menuitemradio"]');
const state = (page: Page) => page.locator('#stlist [role="menuitemradio"] small');
const marks = (page: Page) => page.locator('#lanes .emark');
/** The rows of the events box as a reader sees them, without the delete button. */
const listed = (page: Page) => page.locator('#revents tbody tr[data-event]').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent!.trim()).join(' | ')));
const time = (frame: number) => `${(frame / 30).toFixed(1)} s`;

test('a logger that records shows who drives in the station list, and the failure events it marked show in Review and in the export, next to one placed by hand', { tag: '@header' }, async ({ page, baseURL, appServer }) => {
  const holder = await keyHolder(page, baseURL!);
  const session = await startLoggerSession(baseURL!, holder.key, MODEL);
  try {
    await open(page, '/?log#station');
    await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1));
    await page.locator('#mebtn').click();
    await expect(row(page)).toHaveText(['so101-01idle · 100 runs']);

    // The open menu reads the list again every 3 s, so each change of driver shows without a reload.
    await session.cue('policy');
    await expect(row(page)).toHaveText(['so101-01policy running · 100 runs'], { timeout: 20_000 });
    await expect(state(page)).toHaveAttribute('data-state', 'recording');
    await expect(state(page)).toHaveAttribute('data-driver', 'policy');
    // A logger is no runner link: there is nothing to take over through this browser.
    await expect(page.locator('#stlist [data-take]')).toHaveCount(0);

    await session.cue('human');
    await expect(row(page)).toHaveText(['so101-01human driving · 100 runs'], { timeout: 20_000 });
    await expect(state(page)).toHaveAttribute('data-driver', 'human');
    const [, dropFrame] = await session.cue('event drop');

    await session.cue('policy');
    await expect(row(page)).toHaveText(['so101-01policy running · 100 runs'], { timeout: 20_000 });
    const [, collisionFrame] = await session.cue('event collision');
    expect(Number(collisionFrame)).toBeGreaterThan(Number(dropFrame));

    const [episodeId, frames] = await session.cue('end failure');
    await expect(row(page)).toHaveText(['so101-01idle · 101 runs'], { timeout: 20_000 });
    await expect(state(page)).not.toHaveAttribute('data-driver');
    await page.keyboard.press('Escape');

    const [run] = await appServer!.query<{ id: string; frames: number; outcome: string }>(`select r.id, r.frames, r.outcome from run r join episode e on e.run_id = r.id where e.id = '${episodeId}'`);
    expect([run.frames, run.outcome]).toEqual([Number(frames), 'failed']);
    const sent = [`drop ${dropFrame}`, `collision ${collisionFrame}`];
    const stored = async () => (await appServer!.query<{ kind: string; frame: number }>(`select kind, frame from failure_event where run_id = '${run.id}' order by frame, kind`)).map((e) => `${e.kind} ${e.frame}`);
    expect(await stored()).toEqual(sent);

    // Review got the run from the watch poll, with its events as marks above the lanes.
    await page.locator('nav a[href="#review"]').click();
    await page.locator('#rlist .pack').click();
    await page.locator('#rlist .pmenu').getByRole('menuitemradio').filter({ hasText: MODEL }).click();
    await expect(page.locator('#rlist .pack')).toContainText(MODEL);
    await page.locator('#rlist [data-e="0"]').click();
    await expect(marks(page)).toHaveCount(2);
    expect(await marks(page).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.kind))).toEqual(['drop', 'collision']);
    await expect(marks(page).first()).toHaveAccessibleName(`Drop, ${(Number(dropFrame) / 30).toFixed(1)} seconds`);

    // In the editor they are rows of the same box a hand-placed event is, and take the same edits.
    await page.locator('#edit').click();
    expect(await listed(page)).toEqual([`Drop | ${time(Number(dropFrame))}`, `Collision | ${time(Number(collisionFrame))}`]);
    await page.locator('#revents [data-add-event="wrong_grasp"]').click();
    await saved(page);
    expect(await stored()).toEqual(['wrong_grasp 0', ...sent]);
    await expect(marks(page)).toHaveCount(3);
    await page.locator('#revents tbody tr[data-event]').nth(1).locator('.tdel').click();
    await saved(page);
    expect(await stored()).toEqual(['wrong_grasp 0', sent[1]]);
    await expect(marks(page)).toHaveCount(2);

    // What export reads is what Review left.
    const exported = (await holder.v1(`/api/v1/runs/${run.id}`)).body.run;
    expect(exported.events).toEqual([{ kind: 'wrong_grasp', frame: 0 }, { kind: 'collision', frame: Number(collisionFrame) }]);
    expect(exported.outcome).toBe('failed');
    expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark), 'the page was never reloaded').toBe(1);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.stack : error}\n\nThe logger session printed:\n${session.output()}`);
  } finally {
    await session.stop();
  }
});
