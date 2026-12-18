import { createHmac, timingSafeEqual } from 'node:crypto';

export const GATE_COOKIE = 'as_gate';
export const LOGIN_PATH = '/__login';
const SESSION_LABEL = 'aftershock-gate-session-v1';

/** The cookie value: an HMAC keyed by the password, so the password itself never leaves the server. */
export const sessionToken = (password: string) => createHmac('sha256', password).update(SESSION_LABEL).digest();

const sameToken = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Constant-time check of a submitted password. An unset gate password admits nobody. */
export function passwordMatches(submitted: string, password: string | undefined): boolean {
  if (!password) return false;
  return sameToken(sessionToken(submitted), sessionToken(password));
}

export function cookieMatches(cookie: string | undefined, password: string | undefined): boolean {
  if (!password || !cookie) return false;
  return sameToken(Buffer.from(cookie, 'hex'), sessionToken(password));
}
