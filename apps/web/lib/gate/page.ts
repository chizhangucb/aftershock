import { GATE_CSS } from './gate-css.generated';
import { LOGIN_PATH } from './session';

export const WRONG_PASSWORD = 'Wrong password';

const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** The whole gate page as one self-contained document. */
export function gatePage(error = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AfterShock</title>
<style>
${GATE_CSS}
</style></head>
<body><form method="post" action="${LOGIN_PATH}"><b>AfterShock</b>
<input name="password" type="password" placeholder="Password" aria-label="Password" autofocus required>
<button id="enter">Enter</button><small>${esc(error)}</small></form></body></html>
`;
}
