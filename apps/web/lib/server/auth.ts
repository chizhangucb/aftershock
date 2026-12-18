import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { ACCOUNT } from '../domain';
import { schema, type Db } from './db';
import { keyDisplay, type Scope } from './repo/state';

const s = schema;

export const KEY_PREFIX = 'aftr_';
const KEY_PATTERN = /^aftr_[A-Za-z0-9_-]{32}$/;

/** `aftr_` plus 32 url-safe random characters (192 bits). */
export const newKey = () => KEY_PREFIX + randomBytes(24).toString('base64url');
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export interface IssuedKey {
  /** The key itself. This response is the only place it ever appears. */
  key: string;
  display: string;
  suffix: string;
  createdAt: string;
  /** True when an earlier key was revoked by this request. */
  rotated: boolean;
}

/** Makes the company's API key, revoking the one it had in the same transaction. Only the hash and the last 4 characters are stored. */
export async function issueApiKey(db: Db, scope: Scope): Promise<IssuedKey> {
  return db.transaction(async (tx) => {
    const revoked = await tx
      .update(s.apiKey)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(s.apiKey.companyId, scope.companyId), isNull(s.apiKey.revokedAt)))
      .returning({ id: s.apiKey.id });
    const key = newKey();
    const suffix = key.slice(-4);
    const [row] = await tx.insert(s.apiKey).values({ companyId: scope.companyId, keyHash: hashKey(key), suffix }).returning();
    return { key, display: keyDisplay(suffix), suffix, createdAt: row.createdAt.toISOString(), rotated: revoked.length > 0 };
  });
}

export interface Principal {
  company: { id: string; name: string };
  stations: { id: string; name: string }[];
}

export const bearerToken = (header: string | null) => /^Bearer (\S+)$/.exec(header ?? '')?.[1] ?? null;

/** The company a key belongs to, or null for a missing, malformed, unknown or revoked key. */
export async function verifyApiKey(db: Db, presented: string | null): Promise<Principal | null> {
  if (!presented || !KEY_PATTERN.test(presented)) return null;
  const hash = hashKey(presented);
  const [row] = await db
    .select({ keyHash: s.apiKey.keyHash, id: s.company.id, name: s.company.name })
    .from(s.apiKey)
    .innerJoin(s.company, eq(s.company.id, s.apiKey.companyId))
    .where(and(eq(s.apiKey.keyHash, hash), isNull(s.apiKey.revokedAt)));
  // The lookup is by a hash the caller cannot steer; the comparison itself still runs in constant time.
  if (!row || !timingSafeEqual(Buffer.from(row.keyHash, 'hex'), Buffer.from(hash, 'hex'))) return null;
  const stations = await db.select({ id: s.station.id, name: s.station.name }).from(s.station).where(eq(s.station.companyId, row.id)).orderBy(asc(s.station.name));
  return { company: { id: row.id, name: row.name }, stations };
}

export interface Account {
  company: string;
  stations: string[];
  /** The masked key and its note. Until a key exists this is the prototype's seed look, and `exists` is false. */
  apiKey: { display: string; note: string; exists: boolean; createdAt: string | null };
}

export async function loadAccount(db: Db, scope: Scope): Promise<Account> {
  const stations = await db.select({ name: s.station.name }).from(s.station).where(eq(s.station.companyId, scope.companyId)).orderBy(asc(s.station.name));
  const [key] = await db.select().from(s.apiKey).where(and(eq(s.apiKey.companyId, scope.companyId), isNull(s.apiKey.revokedAt)));
  return {
    company: scope.companyName,
    stations: stations.map((x) => x.name),
    apiKey: { display: key ? keyDisplay(key.suffix) : ACCOUNT.key, note: ACCOUNT.keyNote, exists: !!key, createdAt: key?.createdAt.toISOString() ?? null },
  };
}
