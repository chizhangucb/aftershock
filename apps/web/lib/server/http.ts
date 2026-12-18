import { cookies } from 'next/headers';
import { z } from 'zod';
import { getDb, type Db } from './db';
import { HttpError } from './errors';
import { findScope, localToday, type Scope } from './repo/state';
import { packQuery, todayQuery } from './contract';
import { PAGE_STATION_HEADER } from '../contract';

const NO_STORE = { 'cache-control': 'no-store' };

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const problem = (status: number, error: string, reason: string, extra: object = {}) => json({ error, reason, ...extra }, status);

export const UNCONFIGURED = 'DATABASE_URL is not set, so this deployment has no database. Set it and run pnpm db:migrate and pnpm db:seed.';
export const NOT_SEEDED = 'The database has no account yet. Run pnpm db:migrate and pnpm db:seed.';

export const DOWN = 'The database did not answer.';

// node-postgres reports a refused or dropped connection with these codes; Postgres itself uses class 08 and 57P.
const isDown = (error: unknown) => {
  const code = String((error as { code?: unknown; cause?: { code?: unknown } })?.code ?? (error as { cause?: { code?: unknown } })?.cause?.code ?? '');
  return /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|08|57P)/.test(code);
};

function failure(error: unknown): Response {
  if (error instanceof HttpError) return problem(error.status, error.code, error.message);
  if (error instanceof z.ZodError) return problem(400, 'invalid_request', 'The request does not match the API contract.', { issues: error.issues });
  if (isDown(error)) return problem(503, 'database_down', DOWN);
  console.error(error);
  return problem(500, 'server_error', 'The server failed on this request.');
}

/** Runs a handler against the database, or answers 503 with a readable reason when there is none. */
export async function withDb(handler: (db: Db) => Promise<Response>): Promise<Response> {
  const db = getDb();
  if (!db) return problem(503, 'database_unconfigured', UNCONFIGURED);
  try {
    return await handler(db);
  } catch (error) {
    return failure(error);
  }
}

/** The cookie that names the station this browser works on. It is a choice, not a credential: findScope checks it against the company. */
export const STATION_COOKIE = 'as_station';
const YEAR = 60 * 60 * 24 * 365;
/** Makes `stationId` the station this browser works on, on the response of the request that picked it. */
export function chooseStation(request: Request, response: Response, stationId: string): Response {
  const secure = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  response.headers.append('set-cookie', `${STATION_COOKIE}=${stationId}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  return response;
}
export const chosenStation = async () => (await cookies()).get(STATION_COOKIE)?.value ?? null;

/** A browser data route: the gate cookie was already checked by the proxy, and the request works on the one company and the station the browser picked. */
export const withScope = (handler: (db: Db, scope: Scope) => Promise<Response>) =>
  withDb(async (db) => {
    const scope = await findScope(db, await chosenStation());
    if (!scope) return problem(503, 'database_not_seeded', NOT_SEEDED);
    return handler(db, scope);
  });

export const stationChanged = (page: string, now: string) =>
  `This page works on ${page}, and this browser has switched to ${now} since it was loaded. Reload the page.`;

/**
 * A browser data route that acts for the station of the page that calls it: the page names its station, and a page of
 * any other station than the one this browser works on is refused. The arm routes use it, so a Run screen left open on one
 * station never reports the arm of another or relays another station's Take over to its runner.
 */
export const withPageScope = (request: Request, handler: (db: Db, scope: Scope) => Promise<Response>) =>
  withScope(async (db, scope) => {
    const page = request.headers.get(PAGE_STATION_HEADER);
    if (!page) return problem(400, 'invalid_request', `The page names the station it works on in the ${PAGE_STATION_HEADER} header.`);
    if (page !== scope.stationName) return problem(409, 'station_changed', stationChanged(page, scope.stationName));
    return handler(db, scope);
  });

export async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  const raw = await request.json().catch(() => {
    throw new HttpError(400, 'invalid_request', 'The request body is not JSON.');
  });
  return schema.parse(raw);
}

export const uuidParam = (value: string) => z.uuid().parse(value);

/** The viewer's local date from `?today=YYYY-MM-DD`, or the server's. */
export const todayOf = (request: Request) => todayQuery.parse(new URL(request.url).searchParams.get('today') ?? undefined) ?? localToday();
/** The pack a Review read is about, from `?pack=<id>`; undefined when the request names none. */
export const packOf = (request: Request) => packQuery.parse(new URL(request.url).searchParams.get('pack') ?? undefined);
