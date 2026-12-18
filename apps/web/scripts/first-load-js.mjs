// Prints the JavaScript a first visit to "/" downloads, from the output of `next build`: the framework's root chunks
// plus the chunks of the page's client components. Next 16 no longer prints "First Load JS", so this stands in for it.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';

const NEXT = new URL('../.next/', import.meta.url);
const build = JSON.parse(readFileSync(new URL('build-manifest.json', NEXT), 'utf8'));
globalThis.__RSC_MANIFEST = {};
createRequire(import.meta.url)(new URL('server/app/page_client-reference-manifest.js', NEXT).pathname);
const entries = globalThis.__RSC_MANIFEST['/page'].entryJSFiles;
const files = [...new Set([...build.rootMainFiles, ...Object.values(entries).flat()])];

let raw = 0;
let gzip = 0;
for (const file of files) {
  const bytes = readFileSync(new URL(file, NEXT));
  const zipped = gzipSync(bytes).length;
  raw += bytes.length;
  gzip += zipped;
  const zod = bytes.includes('ZodError') ? '  contains zod' : '';
  console.log(`${String(bytes.length).padStart(8)} B  ${String(zipped).padStart(7)} B gzip  ${file}${zod}`);
}
console.log(`${String(raw).padStart(8)} B  ${String(gzip).padStart(7)} B gzip  First Load JS of / (${files.length} files)`);
