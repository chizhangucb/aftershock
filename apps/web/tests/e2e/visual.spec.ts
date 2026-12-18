import { applyDifferences } from './differences';
import { SCHEMES, VIEWPORTS, expect, masks, open, test } from './harness';
import { STATES, slug } from './states';

const ROUTES = ['station', 'run', 'review', 'train', 'results', 'account'] as const;

for (const viewport of VIEWPORTS) {
  for (const colorScheme of SCHEMES) {
    const suffix = `@${viewport.width} ${colorScheme}`;
    const file = (name: string) => `${slug(name)}-${viewport.width}-${colorScheme}.png`;

    test.describe(suffix, () => {
      test.use({ viewport, colorScheme });

      for (const state of STATES) {
        test(`${state.name} ${suffix}`, { tag: '@' + state.screen }, async ({ page }) => {
          await state.drive(page);
          await applyDifferences(page, state.name, viewport.width, colorScheme);
          await expect(page).toHaveScreenshot(file(state.name), { fullPage: false, mask: masks(page) });
        });
      }

      for (const route of ROUTES) {
        test(`header on ${route} ${suffix}`, { tag: '@header' }, async ({ page }) => {
          await open(page, '/#' + route);
          await applyDifferences(page, `header on ${route}`, viewport.width, colorScheme);
          await expect(page.locator('header')).toHaveScreenshot(file(`header on ${route}`));
        });
      }
    });
  }
}
