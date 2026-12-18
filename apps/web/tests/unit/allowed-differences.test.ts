import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_DIFFERENCES, type AllowedDifference, type TokenDifference } from '../e2e/allowed-differences';
import { covers, tokenOverride } from '../e2e/differences';
import { appPalette, prototypePalette } from '../e2e/tokens';

const E2E = path.resolve(__dirname, '../e2e');
const source = (file: string) => readFileSync(path.join(E2E, file), 'utf8');

/** Everything a screenshot passes through before it is compared: the spec, the state drivers and the harness under them. */
const COMPARISON_FILES = ['visual.spec.ts', 'states.ts', 'harness.ts', 'target.ts'];
/** Any way a page or a picture can be altered before it is compared. */
const ALTERS = /\bmasks?\b|addStyleTag|addInitScript|addScriptTag|\.evaluate\(|emulateMedia|setProperty|\bclip\b|omitBackground|stylePath|maxDiffPixel|threshold/;

describe('allowed differences', () => {
  it('the comparison alters a page only through the manifest and the masks of SPEC D.2', () => {
    const found = COMPARISON_FILES.flatMap((file) =>
      source(file)
        .split('\n')
        .filter((line) => ALTERS.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(found).toEqual([
      "visual.spec.ts: import { SCHEMES, VIEWPORTS, expect, masks, open, test } from './harness';",
      'visual.spec.ts: await expect(page).toHaveScreenshot(file(state.name), { fullPage: false, mask: masks(page) });',
      'harness.ts: await page.addInitScript(seedRandom);',
      'harness.ts: await expect.poll(() => page.evaluate(() => Array.from(document.images).every((img) => img.complete))).toBe(true);',
      "harness.ts: expect.poll(() => page.evaluate(() => document.documentElement.dataset.sync !== 'saving').catch(() => false), 'every change reached the server').toBe(true);",
      "harness.ts: export const masks = (page: Page): Locator[] => [page.locator('video'), page.locator('#lclock')];",
    ]);
  });

  it('every screenshot goes through the manifest, and the code that applies it names no element or token of its own', () => {
    const spec = source('visual.spec.ts');
    expect(spec.match(/toHaveScreenshot\(/g)).toHaveLength(2);
    expect(spec.match(/await applyDifferences\(page, /g)).toHaveLength(2);
    const applier = source('differences.ts');
    expect(applier).not.toMatch(/locator\(|querySelector|--[a-z]/);
    expect(applier).toContain("import { ALLOWED_DIFFERENCES,");
  });

  it('every entry names a SPEC B item, gives a one-line reason and points at a behavior test that exists', () => {
    for (const entry of ALLOWED_DIFFERENCES) {
      const label = `${entry.kind} ${entry.state}`;
      expect(entry.spec, label).toMatch(/^B([1-9]|1[0-8])$/);
      expect(entry.reason, label).toMatch(/^\S[^\n]{10,}$/);
      const [file, title] = entry.proof.split(' › ');
      expect(existsSync(path.join(E2E, file)), `${label}: ${file}`).toBe(true);
      expect(source(file), `${label}: ${title}`).toContain(`'${title}'`);
      if (entry.kind === 'mask') expect(entry.selector, label).toMatch(/^#[\w-]+$/);
      else expect(entry.tokens.length, label).toBeGreaterThan(0);
    }
  });

  it('the app palette differs from the prototype palette in exactly the tokens the manifest names', () => {
    const app = appPalette();
    const prototype = prototypePalette();
    for (const scheme of ['light', 'dark'] as const) {
      const changed = [...prototype[scheme]].filter(([name, value]) => app[scheme].get(name) !== value).map(([name]) => name);
      const named = ALLOWED_DIFFERENCES.filter((e) => e.kind === 'token' && (e.scheme ?? scheme) === scheme).flatMap((e) => (e.kind === 'token' ? e.tokens : []));
      expect(changed.sort(), scheme).toEqual([...new Set(named)].sort());
    }
  });

  it('a token entry covers every state behind the gate, since a token is global', () => {
    for (const entry of ALLOWED_DIFFERENCES) if (entry.kind === 'token') expect([entry.state, entry.viewport]).toEqual(['*', undefined]);
  });

  it('matches entries to screenshots by state, screen, viewport and scheme', () => {
    const entry = (over: Partial<AllowedDifference>): AllowedDifference => ({ kind: 'token', tokens: ['--ink-3'], state: '*', spec: 'B9', reason: 'a reason long enough', proof: 'a › b', ...over }) as AllowedDifference;
    expect(covers(entry({}), 'station drive', 1920, 'light')).toBe(true);
    expect(covers(entry({}), 'header on train', 390, 'dark')).toBe(true);
    expect(covers(entry({}), 'gate', 1920, 'light')).toBe(false);
    expect(covers(entry({ state: '@review' }), 'review rescued filter', 1280, 'dark')).toBe(true);
    expect(covers(entry({ state: '@review' }), 'header on review', 1280, 'dark')).toBe(true);
    expect(covers(entry({ state: '@review' }), 'results', 1280, 'dark')).toBe(false);
    expect(covers(entry({ state: 'results', viewport: 390 }), 'results', 1280, 'light')).toBe(false);
    expect(covers(entry({ state: 'results', scheme: 'dark' }), 'results', 1280, 'dark')).toBe(true);
    expect(covers(entry({ state: 'results', scheme: 'dark' }), 'results', 1280, 'light')).toBe(false);
  });

  it('a token override carries the value the app ships for the scheme being pictured', () => {
    const app = appPalette();
    const entry: TokenDifference = { kind: 'token', tokens: ['--ink-3', '--accent'], state: '*', spec: 'B9', reason: '', proof: '' };
    expect(tokenOverride([entry], 'light')).toBe(`html:root { --ink-3: ${app.light.get('--ink-3')}; --accent: ${app.light.get('--accent')}; }`);
    expect(tokenOverride([entry], 'dark')).toBe(`html:root { --ink-3: ${app.dark.get('--ink-3')}; --accent: ${app.dark.get('--accent')}; }`);
    expect(tokenOverride([], 'light')).toBe('');
  });
});
