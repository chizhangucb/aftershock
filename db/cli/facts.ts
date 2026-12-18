import { FACT_QUERIES, hostKind, journalLines, readFacts, redactError } from '../facts.ts';
import { migrationUrl } from '../migrate.ts';

if (process.argv.includes('--sql')) {
  for (const [name, sql] of Object.entries(FACT_QUERIES)) console.log(`-- ${name}\n${sql};\n`);
  process.exit(0);
}

const url = migrationUrl();
if (!url) {
  console.error('Neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.');
  process.exit(1);
}
try {
  const facts = await readFacts(url);
  console.log(JSON.stringify({ host: hostKind(url), ...facts, files: journalLines(facts) }, null, 2));
} catch (error) {
  console.error(redactError(error, [url]));
  process.exit(1);
}
