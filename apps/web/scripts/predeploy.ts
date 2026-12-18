// Runs before `next build` (see the build script). Off Vercel it does nothing.
// On Vercel it migrates the database named by DATABASE_URL_UNPOOLED over the direct host and reports what the database holds,
// and on a preview it sends one object through the Blob driver. A failed step fails the build, so a deployment never
// starts on a database behind its code. The log carries no connection string, host name, token or signed URL.
import { hostKind, journalLines, readFacts, redactError, type Facts } from '@aftershock/db/facts';
import { migrateDatabase } from '@aftershock/db/migrate';
import { checkStore } from '../lib/server/blob/check';
import { BLOB_ENV } from '../lib/server/blob/store';
import { vercelBlobStore } from '../lib/server/blob/vercel';

const say = (line: string) => console.log(`[predeploy] ${line}`);
const passed: string[] = [];
const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (ok) passed.push(what);
  else {
    say(`FAIL ${what}`);
    failures.push(what);
  }
};

const rows = (facts: Facts, name: keyof Facts) => (facts[name] === 'absent' ? [] : facts[name]);
const digests = (facts: Facts) => JSON.stringify([facts.runs, facts.subtask_segments, facts.failures]);
const applied = (facts: Facts) => journalLines(facts).filter((line) => line.applied).map((line) => line.tag);

async function database(label: string, url: string) {
  say(`database ${label}: ${hostKind(url)} host`);
  try {
    const before = await readFacts(url);
    await migrateDatabase(url);
    const after = await readFacts(url);
    await migrateDatabase(url);
    const again = await readFacts(url);

    say(`server_version ${JSON.stringify(rows(after, 'server')[0]?.server_version)}`);
    const had = new Set(applied(before));
    const ran = applied(after).filter((tag) => !had.has(tag));
    say(`journal rows before ${rows(before, 'journal').length}, after ${rows(after, 'journal').length}; files this build applied: ${ran.length ? ran.join(', ') : 'none'}`);
    const missing = journalLines(after).filter((line) => !line.applied).map((line) => line.tag);
    say(`files of this commit not in the journal: ${missing.length ? missing.join(', ') : 'none'}`);
    const rewritten = journalLines(before).filter((line) => line.applied && line.hashMatches === false).map((line) => line.tag);
    say(`files applied earlier under another hash, skipped by journal time: ${rewritten.length ? rewritten.join(', ') : 'none'}`);
    say(`triggers ${JSON.stringify(rows(after, 'triggers'))}`);
    say(`exclusion constraints ${JSON.stringify(rows(after, 'exclusion_constraints'))}`);
    say(`results v2 ${JSON.stringify(rows(after, 'results_v2')[0])}`);
    say(`run data before ${digests(before)}`);
    say(`run data after  ${digests(again)}`);

    expect(journalLines(after).every((line) => line.applied), `${label}: every migration file of this commit is in the journal`);
    expect(JSON.stringify(after) === JSON.stringify(again), `${label}: a second migrate changed nothing`);
    expect(rows(after, 'btree_gist').length === 1, `${label}: btree_gist is installed`);
    expect(rows(after, 'exclusion_constraints').length === 2, `${label}: both no-overlap exclusion constraints of 0001 exist`);
    const triggers = rows(after, 'triggers').map((t) => `${t.table}.${t.trigger}`);
    expect(
      ['failure.failure_human_label_is_confirmed', 'subtask_segment.subtask_segment_human_label_is_confirmed'].every((t) => triggers.includes(t)),
      `${label}: the "human label is confirmed" triggers of 0008 and 0012 exist on failure and subtask_segment`,
    );
    const v2 = rows(after, 'results_v2')[0] ?? {};
    expect(v2.ab_run === true && v2.ab_session === true && v2.ab_arm_enum === true && v2.pack_same_setup_nullable === 'YES', `${label}: 0011 left ab_run, ab_session, the ab_arm enum and a nullable pack.same_setup`);
    if (!ran.length) expect(digests(before) === digests(again), `${label}: runs, subtask segments and failures are the same rows as before the migrate`);
  } catch (error) {
    expect(false, `${label}: ${redactError(error, [url])}`);
  }
}

async function main() {
  if (process.env.VERCEL !== '1') return;
  const preview = process.env.VERCEL_ENV === 'preview';
  say(`commit ${process.env.VERCEL_GIT_COMMIT_SHA ?? '?'} on ${process.env.VERCEL_GIT_COMMIT_REF ?? '?'} (${process.env.VERCEL_ENV})`);

  const main = process.env.DATABASE_URL_UNPOOLED;
  if (main) await database('DATABASE_URL_UNPOOLED', main);
  else say('DATABASE_URL_UNPOOLED is not set: this build does not migrate.');
  // A proof database beside the deployment's own, named PROOF_DATABASE_URL_<label>, on previews only.
  if (preview) for (const [name, url] of Object.entries(process.env)) if (name.startsWith('PROOF_DATABASE_URL_') && url) await database(name, url);

  say(`file store check: ${preview && process.env[BLOB_ENV.driver] === 'vercel-blob' ? 'runs' : `skipped (VERCEL_ENV ${process.env.VERCEL_ENV}, ${BLOB_ENV.driver} ${process.env[BLOB_ENV.driver] ?? 'unset'})`}`);
  if (preview && process.env[BLOB_ENV.driver] === 'vercel-blob') {
    const check = await checkStore(vercelBlobStore(), `selfcheck/build/${(process.env.VERCEL_GIT_COMMIT_SHA ?? 'unknown').slice(0, 12)}-${Date.now()}/`);
    for (const step of check.steps) expect(step.ok, `file store vercel-blob under ${check.prefix}: ${step.step} (${step.detail})`);
  }

  // One line that carries the whole verdict, for a log viewer that cuts a long log short.
  say(`RESULT ${JSON.stringify({ ok: failures.length === 0, passed, failed: failures })}`);
  if (failures.length) process.exit(1);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
