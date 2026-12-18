import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATE_CSS } from '../../lib/gate/gate-css.generated';
import { gatePage } from '../../lib/gate/page';
import { cookieMatches, passwordMatches, sessionToken } from '../../lib/gate/session';
// @ts-expect-error plain .mjs build script without types
import { gateCss, gateCssModule } from '../../scripts/gen-gate-css.mjs';

// Throwaway values for this test file only.
const PASSWORD = 'unit-test-only-' + Math.random().toString(36).slice(2);

describe('gate session', () => {
  it('accepts only the exact password', () => {
    expect(passwordMatches(PASSWORD, PASSWORD)).toBe(true);
    expect(passwordMatches(PASSWORD + ' ', PASSWORD)).toBe(false);
    expect(passwordMatches('', PASSWORD)).toBe(false);
  });

  it('admits nobody when no gate password is configured', () => {
    expect(passwordMatches('', undefined)).toBe(false);
    expect(passwordMatches('', '')).toBe(false);
    expect(cookieMatches(sessionToken('').toString('hex'), '')).toBe(false);
    expect(cookieMatches(undefined, PASSWORD)).toBe(false);
  });

  it('issues a 64 hex cookie that is not the password and checks it back', () => {
    const cookie = sessionToken(PASSWORD).toString('hex');
    expect(cookie).toMatch(/^[0-9a-f]{64}$/);
    expect(cookie).not.toContain(PASSWORD);
    expect(cookieMatches(cookie, PASSWORD)).toBe(true);
    expect(cookieMatches(cookie.replace(/.$/, (c) => (c === '0' ? '1' : '0')), PASSWORD)).toBe(false);
    expect(cookieMatches(PASSWORD, PASSWORD)).toBe(false);
    expect(cookieMatches(cookie, PASSWORD + 'x')).toBe(false);
  });
});

describe('gate page', () => {
  it('is the card that posts the password to /__login', () => {
    const html = gatePage();
    expect(html).toContain('<title>AfterShock</title>');
    expect(html).toContain('<form method="post" action="/__login"><b>AfterShock</b>');
    expect(html).toContain('<input name="password" type="password" placeholder="Password" aria-label="Password" autofocus required>');
    expect(html).toContain('<button id="enter">Enter</button><small></small>');
  });

  it('shows the error line escaped', () => {
    expect(gatePage('Wrong <password>')).toContain('<small>Wrong &lt;password&gt;</small>');
  });

  it('loads nothing from the app', () => {
    expect(gatePage()).not.toMatch(/<script|<link|src=|url\(/);
  });

  it('inlines the current tokens.css and gate.css', () => {
    expect(GATE_CSS).toBe(gateCss());
    expect(readFileSync(new URL('../../lib/gate/gate-css.generated.ts', import.meta.url), 'utf8')).toBe(gateCssModule());
  });
});
