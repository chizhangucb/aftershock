// Regenerates styles/tokens.css and styles/app.css from the prototype's <style> block.
// tests/unit/css-port.test.ts fails when the committed files differ from this output.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// Raw color literals in the prototype CSS that equal no token in both color schemes. Longest first.
export const LITERAL_TOKENS = [
  ['#000a', '--black-67'],
  ['#0008', '--black-53'],
  ['#0002', '--black-13'],
  ['#fff6', '--white-40'],
  ['#fff4', '--white-27'],
  ['#fff', '--white'],
  ['#000', '--black'],
];

const ADDED_TOKENS = `/* Added in T1. The prototype writes these as raw literals; they are the same in light and dark. */
:root {
  --white: #fff; --black: #000;
  --black-67: #000a; --black-53: #0008; --black-13: #0002;
  --white-40: #fff6; --white-27: #fff4;
}
/* Added in T1. The password gate page ships two light values of its own; in dark it matches --ink and --line. */
:root { --gate-ink: #1b1e24; --gate-line: #dde1e7; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --gate-ink: #e8eaee; --gate-line: #2a2f38; } }
:root[data-theme="dark"] { --gate-ink: #e8eaee; --gate-line: #2a2f38; }
/* Added in T4 (SPEC B3). The lines of the joint state chart, in this fixed order, each stepped for its surface. */
:root { --series-1: #2a78d6; --series-2: #eb6834; --series-3: #1baf7a; --series-4: #eda100; --series-5: #e87ba4; --series-6: #008300; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --series-1: #3987e5; --series-2: #d95926; --series-3: #199e70; --series-4: #c98500; --series-5: #d55181; --series-6: #008300; } }
:root[data-theme="dark"] { --series-1: #3987e5; --series-2: #d95926; --series-3: #199e70; --series-4: #c98500; --series-5: #d55181; --series-6: #008300; }
/* Added in T7 (SPEC B9, B10). Text on a filled --accent button, and warning text on a panel. The prototype writes white and --expert there: white is 2.66 to 1 on the dark accent, and --expert is 2.35 to 1 on white. */
:root { --on-accent: #fff; --warn-ink: #8f5600; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --on-accent: #111318; --warn-ink: #e8a640; } }
:root[data-theme="dark"] { --on-accent: #111318; --warn-ink: #e8a640; }
`;

/**
 * Token values T4 changes on purpose (SPEC B9, B10), per scheme. Each one is named in tests/e2e/allowed-differences.ts,
 * and tests/unit/allowed-differences.test.ts fails when the two lists differ.
 */
export const CHANGED_TOKENS = { light: { '--ink-3': '#676e7f', '--ok': '#1c7c44' }, dark: { '--ink-3': '#858c9a' } };

const DARK_OPEN = '@media (prefers-color-scheme: dark) { :root {';

/**
 * The prototype's two palette blocks with the T4 changes: the listed values swapped, and the dark palette under both the
 * device's scheme (unless the viewer chose light) and the viewer's own choice of dark (SPEC B9).
 */
function themed(blocks) {
  const at = blocks.indexOf(DARK_OPEN);
  if (at < 0 || blocks.at(-1) !== '} }') throw new Error('prototype CSS layout changed');
  const swap = (lines, changes) =>
    lines.map((line) => Object.entries(changes).reduce((out, [name, value]) => out.replace(new RegExp(`(${name}: )#[0-9a-f]+;`), `$1${value};`), line));
  const light = swap(blocks.slice(0, at), CHANGED_TOKENS.light);
  const dark = swap(blocks.slice(at + 1, -1), CHANGED_TOKENS.dark);
  return [...light, '@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {', ...dark, '} }', ':root[data-theme="dark"] {', ...dark, '}'];
}

export function portCss(html) {
  const lines = html.split('\n');
  const start = lines.indexOf('<style>') + 1;
  const end = lines.indexOf('</style>');
  const css = lines.slice(start, end);
  const rootEnd = css.findIndex((l) => l === '} }') + 1;
  const scale = css.filter((l) => /^\.t[0-7] \{ background: #/.test(l));
  if (rootEnd !== 14 || scale.length !== 2) throw new Error('prototype CSS layout changed');
  const tokens = [...themed(css.slice(0, rootEnd)), ...scale, ADDED_TOKENS].join('\n');
  const rest = css.slice(rootEnd).filter((l) => !scale.includes(l)).join('\n') + '\n';
  const app = LITERAL_TOKENS.reduce((out, [lit, name]) => out.replace(new RegExp(`${lit}(?![0-9a-fA-F])`, 'g'), `var(${name})`), rest);
  return { tokens, app };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { tokens, app } = portCss(readFileSync(here('../../../reference/prototype/index.html'), 'utf8'));
  writeFileSync(here('../styles/tokens.css'), tokens);
  writeFileSync(here('../styles/app.css'), app);
}
