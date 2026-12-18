import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bypassHeaders } from '../live/bypass';

const APP = 'https://aftershock-preview.example.test';
const set = { VERCEL_AUTOMATION_BYPASS_SECRET: 'unit-test-only-value' };

describe('protection bypass header of the live proofs', () => {
  it('goes on a request to the app when the variable is set', () => {
    expect(bypassHeaders(APP, `${APP}/api/v1/packs?station=so101-01`, set)).toEqual({ 'x-vercel-protection-bypass': 'unit-test-only-value' });
    expect(bypassHeaders(APP, '/__login', set)).toEqual({ 'x-vercel-protection-bypass': 'unit-test-only-value' });
  });

  it('is absent when the variable is unset or empty', () => {
    expect(bypassHeaders(APP, `${APP}/api/v1/packs`, {})).toEqual({});
    expect(bypassHeaders(APP, `${APP}/api/v1/packs`, { VERCEL_AUTOMATION_BYPASS_SECRET: '' })).toEqual({});
  });

  it('is absent on a request to another origin: a storage host, another port, another scheme', () => {
    for (const url of ['https://store.blob.example.test/episodes/a/videos/top.mp4', `${APP}:8443/api/v1/packs`, APP.replace('https:', 'http:') + '/', `${APP}.evil.example.test/`]) {
      expect(bypassHeaders(APP, url, set)).toEqual({});
    }
  });

  it('is absent on a request to the local runner, whether the app is a preview or a local server on another port', () => {
    expect(bypassHeaders(APP, 'http://127.0.0.1:8642/status', set)).toEqual({});
    expect(bypassHeaders('http://127.0.0.1:3000', 'http://127.0.0.1:8642/status', set)).toEqual({});
  });

  it('every request the T4, T5 and T6 proofs make outside the page takes its headers from the helper, and the runner calls take none', () => {
    for (const file of ['t4-proof.ts', 't5-proof.ts', 't6-proof.ts']) {
      const lines = readFileSync(new URL(`../live/${file}`, import.meta.url), 'utf8').split('\n');
      const direct = lines.filter((line) => /\.request\.(get|post|put|delete|fetch)\(/.test(line));
      expect(direct.length, file).toBeGreaterThan(0);
      for (const line of direct) expect(line, file).toMatch(/headers: appHeaders\(/);
      for (const line of lines.filter((l) => /\bfetch\(/.test(l) && !/\.request\./.test(l))) {
        expect(line, file).toContain('${address}/');
        expect(line, file).not.toMatch(/appHeaders|bypass/i);
      }
      expect(lines.join('\n'), file).not.toMatch(/VERCEL_AUTOMATION_BYPASS_SECRET|x-vercel-protection-bypass/);
    }
  });
});
