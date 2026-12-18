import type { Page } from '@playwright/test';

export interface LowContrast {
  where: string;
  text: string;
  ratio: number;
  color: string;
  surface: string;
}

/**
 * Every piece of visible text on the page whose color is under 4.5 to 1 against the surface it is drawn on, or under 3 to 1 for
 * large text (WCAG 1.4.3). A color with alpha is laid over what is under it first. Text of a disabled control is exempt, as in
 * WCAG; text drawn over a camera picture or a film is measured against its own pill or plate when it has one and left out when
 * it has none, since the picture under it is not a color.
 */
export const lowContrastText = (page: Page): Promise<LowContrast[]> =>
  page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const parse = (css: string): Rgba => {
      const m = (css.match(/[\d.]+/g) ?? ['0', '0', '0', '0']).map(Number);
      const [r, g, b, a = 1] = m;
      return css.startsWith('color(srgb') ? [r * 255, g * 255, b * 255, a] : [r, g, b, a];
    };
    const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;
    const lum = ([r, g, b]: Rgba) => {
      const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    /** The color under an element, and whether a picture or a film lies under it before an opaque color does. */
    const surface = (el: Element) => {
      const layers: Rgba[] = [];
      let picture = false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const style = getComputedStyle(n);
        const c = parse(style.backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] === 1) break;
        if (style.backgroundImage !== 'none' || n.querySelector(':scope > video, :scope > img, :scope > canvas')) picture = true;
      }
      let bg: Rgba = [255, 255, 255, 1];
      for (const c of layers.reverse()) bg = over(c, bg);
      return { bg, picture };
    };
    const out: LowContrast[] = [];
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.textContent!.trim() || !el || seen.has(el)) continue;
      seen.add(el);
      if (el.closest('[hidden], [aria-hidden="true"], script, style, noscript, .sr, :disabled, [aria-disabled="true"], [data-allowed-difference]')) continue;
      const style = getComputedStyle(el);
      const range = document.createRange();
      range.selectNodeContents(t);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height || style.visibility === 'hidden') continue;
      let opacity = 1;
      for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
      if (opacity === 0) continue;
      const { bg, picture } = surface(el);
      if (picture) continue;
      const ink = parse(style.color);
      ink[3] *= opacity;
      const fg = over(ink, bg);
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      const px = parseFloat(style.fontSize);
      const large = px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio >= (large ? 3 : 4.5)) continue;
      const path: string[] = [];
      for (let n: Element | null = el; n && n !== document.body && path.length < 3; n = n.parentElement) path.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\s+/).join('.') : ''));
      const hex = (c: Rgba) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      out.push({ where: path.join(' > '), text: t.textContent!.trim().slice(0, 40), ratio: +ratio.toFixed(2), color: hex(fg), surface: hex(bg) });
    }
    return out;
  });

/** The contrast of one element's own text color against its own background color, both opaque. */
export const ownContrast = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).first().evaluate((el) => {
    const rgb = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const style = getComputedStyle(el);
    const [a, b] = [lum(rgb(style.color)), lum(rgb(style.backgroundColor))].sort((x, y) => y - x);
    return +((a + 0.05) / (b + 0.05)).toFixed(2);
  });
