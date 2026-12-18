import { readFileSync } from 'node:fs';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { MIGRATIONS_DIR } from '../migrate.ts';
import * as schema from '../schema.ts';

// Fails when schema.ts has changed without a new migration: the newest snapshot must already describe it.
const journal = JSON.parse(readFileSync(`${MIGRATIONS_DIR}/meta/_journal.json`, 'utf8')) as { entries: { idx: number }[] };
const newest = String(journal.entries.at(-1)!.idx).padStart(4, '0');
const snapshot = JSON.parse(readFileSync(`${MIGRATIONS_DIR}/meta/${newest}_snapshot.json`, 'utf8'));
const statements = await generateMigration(snapshot, generateDrizzleJson(schema, snapshot.id, undefined, 'snake_case'));
if (statements.length) {
  console.error(`schema.ts is ahead of the migrations by ${statements.length} statement(s). Run pnpm --filter @aftershock/db generate.\n${statements.join('\n')}`);
  process.exit(1);
}
console.log('The migrations match schema.ts.');
