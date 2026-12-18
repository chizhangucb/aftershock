import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script without types
import { portCss } from '../../scripts/port-css.mjs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const proto = read('../../../../reference/prototype/index.html');
const ported = portCss(proto) as { tokens: string; app: string };

describe('ported CSS', () => {
  it('tokens.css is the prototype token blocks with the dark palette under either theme switch, the values T4 changed, and the listed additions', () => {
    expect(read('../../styles/tokens.css')).toBe(ported.tokens);
  });

  it('app.css is the rest of the prototype CSS, in order, with literals swapped for tokens', () => {
    expect(read('../../styles/app.css')).toBe(ported.app);
  });

  it('keeps every prototype rule: undoing the token swap gives back the source lines', () => {
    const literal: Record<string, string> = { white: '#fff', black: '#000', 'black-67': '#000a', 'black-53': '#0008', 'black-13': '#0002', 'white-40': '#fff6', 'white-27': '#fff4' };
    const undone = read('../../styles/app.css').replace(/var\(--((?:white|black)(?:-\d+)?)\)/g, (_, name: string) => literal[name]);
    const source = proto.split('\n').slice(22, 401).filter((l) => !/^\.t[0-7] /.test(l)).join('\n') + '\n';
    expect(undone).toBe(source);
  });
});
