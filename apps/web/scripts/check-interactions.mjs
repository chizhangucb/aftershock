// Checks tests/e2e/INTERACTIONS.md against the films of the last `pnpm e2e:behavior`:
// every film it names exists, and every film is named. Run from apps/web.
import { readFileSync, readdirSync } from 'node:fs';

const dir = 'test-results-recordings/app';
const cited = new Set(readFileSync('tests/e2e/INTERACTIONS.md', 'utf8').match(/[a-z0-9.-]+--[a-z0-9-]+\.webm/g) ?? []);
const filmed = new Set(readdirSync(dir).filter((f) => f.endsWith('.webm')));
const missing = [...cited].filter((f) => !filmed.has(f));
const uncited = [...filmed].filter((f) => !cited.has(f));
for (const f of missing) console.error(`named in INTERACTIONS.md, not filmed: ${f}`);
for (const f of uncited) console.error(`filmed, not named in INTERACTIONS.md: ${f}`);
console.log(`${cited.size} films named, ${filmed.size} films in ${dir}`);
process.exit(missing.length || uncited.length ? 1 : 0);
