import type { Page } from '@playwright/test';
import { ALLOWED_DIFFERENCES, type AllowedDifference, type MaskDifference, type Rect, type Scheme, type TokenDifference } from './allowed-differences';
import { STATES } from './states';
import { TARGET } from './target';
import { appPalette } from './tokens';

/** Whether an entry covers a screenshot, named as visual.spec.ts names it: a state of states.ts or `header on <route>`. */
export function covers(entry: AllowedDifference, shot: string, width: number, scheme: Scheme): boolean {
  if (entry.viewport !== undefined && entry.viewport !== width) return false;
  if (entry.scheme !== undefined && entry.scheme !== scheme) return false;
  if (entry.state === shot) return true;
  const state = STATES.find((s) => s.name === shot);
  const screen = state ? state.screen : shot.replace(/^header on /, '');
  if (entry.state === '*') return screen !== 'gate';
  return entry.state === '@' + screen;
}

export const differencesFor = (shot: string, width: number, scheme: Scheme) => ALLOWED_DIFFERENCES.filter((entry) => covers(entry, shot, width, scheme));

/** The style rule that gives the prototype the app's value of each named token. */
export function tokenOverride(entries: TokenDifference[], scheme: Scheme): string {
  const palette = appPalette()[scheme];
  const names = [...new Set(entries.flatMap((e) => e.tokens))];
  return names.length ? `html:root { ${names.map((name) => `${name}: ${palette.get(name)};`).join(' ')} }` : '';
}

export const boxOf = (page: Page, entry: MaskDifference): Promise<Rect | null> => page.evaluate(`(${entry.box.toString()})()`) as Promise<Rect | null>;

/**
 * Applies the manifest to the page about to be pictured, and nothing else: the token entries to the prototype only,
 * since the app already ships those values, and the mask entries to both targets as one opaque box each.
 */
export async function applyDifferences(page: Page, shot: string, width: number, scheme: Scheme) {
  const entries = differencesFor(shot, width, scheme);
  const css = TARGET === 'prototype' ? tokenOverride(entries.filter((e) => e.kind === 'token'), scheme) : '';
  if (css) await page.addStyleTag({ content: css });
  for (const entry of entries) {
    if (entry.kind !== 'mask') continue;
    const box = await boxOf(page, entry);
    if (!box) continue;
    await page.evaluate(({ x, y, width, height }) => {
      const cover = document.createElement('div');
      cover.dataset.allowedDifference = '';
      cover.setAttribute('style', `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px;background:#f0f;z-index:2147483647;pointer-events:none`);
      document.body.append(cover);
    }, box);
  }
}
