import { hostKind, redactError } from '../facts.ts';
import { migrateDatabase, migrationUrl } from '../migrate.ts';

const url = migrationUrl();
if (!url) {
  console.error('Neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.');
  process.exit(1);
}
const kind = hostKind(url);
if (kind === 'neon pooled') console.warn("This is Neon's pooled host. Migrations belong on the direct host: set DATABASE_URL_UNPOOLED to the connection string without -pooler.");
try {
  await migrateDatabase(url);
  console.log(`Migrations are up to date (${kind} host).`);
} catch (error) {
  console.error(`Migration failed (${kind} host): ${redactError(error, [url])}`);
  process.exit(1);
}
