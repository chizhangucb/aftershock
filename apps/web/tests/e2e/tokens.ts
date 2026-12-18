import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import type { Scheme } from './allowed-differences';

export type Palette = Record<Scheme, Map<string, string>>;

/** The custom properties of a token stylesheet: the plain `:root` blocks are light, any block that names dark is dark. */
export function paletteOf(css: string): Palette {
  const palette: Palette = { light: new Map(), dark: new Map() };
  postcss.parse(css).walkDecls(/^--/, (decl) => {
    const rule = decl.parent as postcss.Rule;
    // Only the palette: the stylesheets also set properties of their own per element, such as --mode.
    if (!rule.selector.startsWith(':root')) return;
    const media = rule.parent?.type === 'atrule' ? (rule.parent as postcss.AtRule).params : '';
    const dark = /dark/.test(rule.selector) || /dark/.test(media);
    palette[dark ? 'dark' : 'light'].set(decl.prop, decl.value);
  });
  return palette;
}

export const appPalette = () => paletteOf(readFileSync(path.resolve(__dirname, '../../styles/tokens.css'), 'utf8'));

/** The prototype's own palette, from the `<style>` block of reference/prototype/index.html. */
export function prototypePalette(): Palette {
  const html = readFileSync(path.resolve(__dirname, '../../../../reference/prototype/index.html'), 'utf8');
  return paletteOf(html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')));
}
