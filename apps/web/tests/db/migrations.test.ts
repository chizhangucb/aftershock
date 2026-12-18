import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrateDatabase } from '@aftershock/db/migrate';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { seedDatabase } from '../../lib/server/seed';
import { perfRuns, seedPerfPack } from '../../lib/server/seed-perf';
import pg from 'pg';
import { TABLES, copyTestDatabase, createSeededDatabase, createTestDatabase, dump, type TestDatabase } from '../server/database';

const DB_PACKAGE = fileURLToPath(new URL('../../../../db', import.meta.url));

describe('migrations', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.drop());

  test('an empty database migrates up from zero to the 32 tables and 19 enums', async () => {
    expect(await database.query(`select 1 from pg_tables where schemaname = 'public'`)).toEqual([]);
    await migrateDatabase(database.url);
    const tables = await database.query<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' order by 1`);
    expect(tables.map((t) => t.tablename)).toEqual([...TABLES]);
    const enums = await database.query<{ typname: string; labels: string }>(
      `select t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder) as labels from pg_type t join pg_enum e on e.enumtypid = t.oid group by 1 order by 1`,
    );
    expect(enums).toHaveLength(19);
    expect(enums.find((e) => e.typname === 'episode_driver')?.labels).toBe('policy,human');
    expect(enums.find((e) => e.typname === 'failure_event_kind')?.labels).toBe('drop,wrong_grasp,collision');
    expect(enums.find((e) => e.typname === 'arm_state')?.labels).toBe('idle,policy_running,needs_help,human_driving');
    expect(enums.find((e) => e.typname === 'run_outcome')?.labels).toBe('autonomous_success,completed_with_help,failed,aborted');
    expect(enums.find((e) => e.typname === 'segment_kind')?.labels).toBe('policy,recovery,correction');
  });

  test('migrating again applies nothing', async () => {
    const applied = () => database.query<{ n: number }>(`select count(*)::int as n from drizzle.__drizzle_migrations`);
    const before = await applied();
    await migrateDatabase(database.url);
    const journal = JSON.parse(readFileSync(`${DB_PACKAGE}/migrations/meta/_journal.json`, 'utf8')) as { entries: unknown[] };
    expect(before).toEqual([{ n: journal.entries.length }]);
    expect(await applied()).toEqual(before);
  });

  test('a file edited after a database recorded it is not run there again: the migrator goes by the time in the journal, never by the hash', async () => {
    const recorded = await database.query(`update drizzle.__drizzle_migrations set hash = 'the file as it was' returning id`);
    expect(recorded).toHaveLength(migrationFiles().length);
    const tables = () => database.query(`select tablename from pg_tables where schemaname = 'public' order by 1`);
    const was = await tables();
    await migrateDatabase(database.url);
    expect(await database.query(`select count(*)::int as n, count(*) filter (where hash = 'the file as it was')::int as kept from drizzle.__drizzle_migrations`)).toEqual([{ n: recorded.length, kept: recorded.length }]);
    expect(await tables()).toEqual(was);
  });

  test('the migration journal is consistent and matches schema.ts', () => {
    const out = execFileSync('pnpm', ['check'], { cwd: DB_PACKAGE, encoding: 'utf8' });
    expect(out).toContain("Everything's fine");
    expect(out).toContain('The migrations match schema.ts.');
  });
});

describe('migration 0005, for rows the first pass wrote before it knew the outcome', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createSeededDatabase();
  });
  afterAll(() => database.drop());

  test('takes the auto-labeled failure off runs that did not fail and leaves every other failure row', async () => {
    const run = async (index: number) => (await database.query<{ id: string; frames: number; outcome: string }>(`select r.id, r.frames, r.outcome from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = ${index}`))[0];
    const put = (r: { id: string; frames: number }, source: string) => database.query(`insert into failure (run_id, run_frames, frame, source, confirmed) values ($1, $2, 10, $3, $4)`, [r.id, r.frames, source, source === 'human']);
    const [success, helped, aborted, reviewed, failed] = [await run(0), await run(2), await run(3), await run(4), await run(1)];
    expect([success.outcome, helped.outcome, aborted.outcome, reviewed.outcome, failed.outcome]).toEqual(Array(4).fill('autonomous_success').concat('failed'));
    await database.query(`update run set outcome = 'completed_with_help' where id = $1`, [helped.id]);
    await database.query(`update run set outcome = 'aborted' where id = $1`, [aborted.id]);
    for (const r of [success, helped, aborted]) await put(r, 'auto');
    // A marker a reviewer placed before marking the run a success is theirs and stays, hidden.
    await put(reviewed, 'human');
    const rows = () => database.query(`select r.index, r.outcome, f.source from failure f join run r on r.id = f.run_id join pack p on p.id = r.pack_id where p.position = 0 order by r.index`);
    const failedRows = (await rows()).filter((r) => r.outcome === 'failed');
    expect(failedRows).toHaveLength(9);

    const sql = readFileSync(`${DB_PACKAGE}/migrations/0005_no_first_pass_failure_on_runs_that_did_not_fail.sql`, 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) await database.query(statement);

    expect(await rows()).toEqual([...failedRows, { index: 4, outcome: 'autonomous_success', source: 'human' }].sort((a, b) => a.index - b.index));
    expect(await database.query(`select source, count(*)::int as n from failure group by 1 order by 1`)).toEqual([{ source: 'auto', n: 28 }, { source: 'human', n: 1 }]);
  });
});

describe('seed', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createSeededDatabase();
  });
  afterAll(() => database.drop());

  test('seeding twice leaves the rows of seeding once', async () => {
    const once = await dump(database);
    expect(await seedDatabase(database.db)).toEqual({ seeded: false });
    expect(await dump(database)).toEqual(once);
    expect(once.run).toHaveLength(100);
  });

  test('only the real session carries a batch name', async () => {
    expect(await database.query(`select position, batch from pack order by position`)).toEqual([
      { position: 0, batch: 'round 2b' },
      { position: 1, batch: null },
      { position: 2, batch: null },
      { position: 3, batch: null },
    ]);
  });

  test('the real session has 40 runs: 31 autonomous successes and the 9 rescued failures', async () => {
    const runs = await database.query<{ index: number; outcome: string; rescue: number }>(
      `select r.index, r.outcome, coalesce((select sum(d.end_frame - d.start_frame) from drive_segment d where d.run_id = r.id and d.kind <> 'policy'), 0)::int as rescue
       from run r join pack p on p.id = r.pack_id where p.position = 0 order by r.index`,
    );
    expect(runs).toHaveLength(40);
    expect(runs.filter((r) => r.outcome === 'autonomous_success')).toHaveLength(31);
    expect(runs.filter((r) => r.outcome === 'failed').map((r) => r.index)).toEqual([1, 10, 15, 16, 17, 24, 26, 28, 38]);
    expect(runs.filter((r) => r.rescue > 0).map((r) => r.index)).toEqual([1, 10, 15, 16, 17, 24, 26, 28, 38]);
    expect(runs.reduce((a, r) => a + r.rescue, 0)).toBe(3119);
  });

  test('each rescue is stored as recovery up to the next subtask boundary and correction after it', async () => {
    expect(await database.query(`select kind, count(*)::int as n from drive_segment group by 1 order by 1`)).toEqual([
      { kind: 'policy', n: 100 },
      { kind: 'recovery', n: 21 },
      { kind: 'correction', n: 28 },
    ]);
    // 28 rescues, and 21 of them hold a subtask boundary.
    expect(
      await database.query(
        `select count(*)::int as n from (select run_id, min(start_frame) as a, max(end_frame) as b from drive_segment where kind <> 'policy' group by run_id) h
         where exists (select 1 from subtask_segment x where x.run_id = h.run_id and x.start_frame > h.a and x.start_frame < h.b)`,
      ),
    ).toEqual([{ n: 21 }]);
    expect(await database.query(`select sum(end_frame - start_frame)::int as frames from drive_segment d join run r on r.id = d.run_id join pack p on p.id = r.pack_id where p.position = 0 and d.kind <> 'policy'`)).toEqual([{ frames: 3119 }]);
    // Run #1: takeover at 428, and "hold" starts at 452.
    expect(
      await database.query(
        `select d.position, d.kind, d.start_frame, d.end_frame from drive_segment d join run r on r.id = d.run_id join pack p on p.id = r.pack_id
         where p.position = 0 and r.index = 1 order by d.position`,
      ),
    ).toEqual([
      { position: 0, kind: 'policy', start_frame: 0, end_frame: 428 },
      { position: 1, kind: 'recovery', start_frame: 428, end_frame: 452 },
      { position: 2, kind: 'correction', start_frame: 452, end_frame: 685 },
    ]);
  });

  test('the real session is labelled, the example packs are proposals, and every run keeps the rules proposal', async () => {
    expect(
      await database.query(
        `select p.position, count(*) filter (where r.outcome_confirmed)::int as outcomes, count(*) filter (where r.outcome_source = 'human')::int as by_hand,
                (select count(*) from subtask_segment x join run r2 on r2.id = x.run_id where r2.pack_id = p.id and x.confirmed)::int as labels,
                (select count(*) from failure f join run r2 on r2.id = f.run_id where r2.pack_id = p.id and f.confirmed)::int as markers
         from pack p join run r on r.pack_id = p.id group by p.id order by p.position`,
      ),
    ).toEqual([
      { position: 0, outcomes: 40, by_hand: 0, labels: 160, markers: 9 },
      { position: 1, outcomes: 0, by_hand: 0, labels: 0, markers: 0 },
      { position: 2, outcomes: 0, by_hand: 0, labels: 0, markers: 0 },
      { position: 3, outcomes: 0, by_hand: 0, labels: 0, markers: 0 },
    ]);
    expect(await database.query(`select detector, count(*)::int as n from label_proposal group by 1`)).toEqual([{ detector: 'rules', n: 100 }]);
    const [{ proposal }] = await database.query<{ proposal: { boundaries: { label: string; subtaskId: string; start: number; end: number }[]; failure: object } }>(
      `select lp.proposal from label_proposal lp join run r on r.id = lp.run_id join pack p on p.id = r.pack_id where p.position = 0 and r.index = 1`,
    );
    expect(proposal.boundaries.map((b) => [b.label, b.start, b.end])).toEqual([['reach', 0, 151], ['grasp', 151, 288], ['lift', 288, 452], ['hold', 452, 685]]);
    expect(proposal.boundaries.every((b) => /^[0-9a-f-]{36}$/.test(b.subtaskId))).toBe(true);
    expect(proposal.failure).toEqual({ frame: 388, reason: 'Grasp slip' });
    expect(await database.query(`select count(*)::int as n from outcome_override`)).toEqual([{ n: 0 }]);
  });

  test('the example packs score 17, 10 and 14 of 20', async () => {
    const packs = await database.query(
      `select p.position, m.name as model, p.planner, p.day::text as day, p.is_example as ex, count(*)::int as n,
              count(*) filter (where r.outcome in ('autonomous_success', 'completed_with_help'))::int as k
       from pack p join model m on m.id = p.model_id join run r on r.pack_id = p.id group by p.id, m.name order by p.position`,
    );
    expect(packs).toEqual([
      { position: 0, model: 'pi0.5 LoRA v2', planner: null, day: '2026-10-26', ex: false, n: 40, k: 31 },
      { position: 1, model: 'pi0.5 LoRA v2', planner: 'Rules', day: '2026-10-26', ex: true, n: 20, k: 17 },
      { position: 2, model: 'pi0.5 LoRA v1b', planner: null, day: '2026-10-25', ex: true, n: 20, k: 10 },
      { position: 3, model: 'pi0.5 LoRA v1', planner: null, day: '2026-10-24', ex: true, n: 20, k: 14 },
    ]);
  });

  test('the demos are 20 episodes of 11,610 frames and 8 example episodes', async () => {
    expect(
      await database.query(
        `select d.position, d.day::text as day, d.is_example as ex, count(*)::int as episodes, sum(e.frames)::int as frames, count(*) filter (where e.train_selected)::int as picked
         from dataset d join dataset_episode e on e.dataset_id = d.id group by d.id order by d.position`,
      ),
    ).toEqual([
      { position: 0, day: '2026-10-28', ex: false, episodes: 20, frames: 11610, picked: 20 },
      { position: 1, day: '2026-10-21', ex: true, episodes: 8, frames: 4140, picked: 0 },
    ]);
  });

  test('the first-pass labels are materialized and marked auto', async () => {
    expect(await database.query(`select source, count(*)::int as n from subtask_segment group by 1`)).toEqual([{ source: 'auto', n: 400 }]);
    expect(await database.query(`select source, count(*)::int as n from failure group by 1`)).toEqual([{ source: 'auto', n: 28 }]);
    // Run #1: takeover at frame 428, so the marker sits 40 frames earlier, inside "lift" (288 to 452).
    expect(
      await database.query(
        `select f.frame, fr.name as reason from failure f join run r on r.id = f.run_id join pack p on p.id = r.pack_id
         left join failure_reason fr on fr.id = f.reason_id where p.position = 0 and r.index = 1`,
      ),
    ).toEqual([{ frame: 388, reason: 'Grasp slip' }]);
  });

  test('the account, station and task copy is the prototype copy', async () => {
    expect(await database.query(`select c.name as company, s.name as station, s.robot, s.policy_host, s.rules from company c join station s on s.company_id = c.id`)).toEqual([
      { company: 'Chad Tube Pick', station: 'so101-01', robot: 'so101', policy_host: 'local', rules: 'agent' },
    ]);
    expect(await database.query(`select name, in_use, demo from task order by position`)).toEqual([
      { name: 'Pick up the tube by the cap and lift it', in_use: true, demo: 'img/demo_t0' },
      { name: 'Put the tube back in the rack', in_use: false, demo: '' },
    ]);
    expect((await database.query<{ name: string }>(`select name from failure_reason order by position`)).map((r) => r.name)).toEqual([
      'Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach",
    ]);
    expect(await database.query(`select count(*)::int as n from api_key`)).toEqual([{ n: 0 }]);
    expect(await database.query(`select count(*)::int as n from hardware`)).toEqual([{ n: 5 }]);
  });

  test('the camera cards carry the names a logger uses, and the last real run is the one logger episode, with a passing check and no files', async () => {
    expect(await database.query(`select title, camera from hardware order by position`)).toEqual([
      { title: 'Robot arm', camera: null },
      { title: 'Leader arm', camera: null },
      { title: 'Top camera', camera: 'top' },
      { title: 'Side camera', camera: 'side' },
      { title: 'Wrist camera', camera: 'wrist' },
    ]);
    expect(
      await database.query(
        `select e.source, e.status, e.outcome, e.task, e.fps, e.model, e.cameras, e.manifest, e."check", e.started_wall::text as started, e.arrival::int as arrival, p.position as pack, r.index as run
         from episode e join run r on r.id = e.run_id join pack p on p.id = r.pack_id`,
      ),
    ).toEqual([
      {
        source: 'logger', status: 'complete', outcome: 'success', task: 'Pick up the tube by the cap and lift it', fps: 30, model: 'pi0.5 LoRA v2',
        cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'side', width: 640, height: 480 }, { name: 'wrist', width: 640, height: 480 }],
        manifest: null, check: { ok: true, fields: { cameras: true, joints: true, driver: true, policy_action: true, outcome: true }, reasons: [] },
        started: '2026-10-26 09:07:00', arrival: 1, pack: 0, run: 39,
      },
    ]);
    expect(await database.query(`select count(*)::int as n from episode_file`)).toEqual([{ n: 0 }]);
  });
});

describe('constraints reject illegal rows', () => {
  let database: TestDatabase;
  let run: { id: string; frames: number; pack_id: string };
  let company: string;
  beforeAll(async () => {
    database = await createSeededDatabase();
    // Run #0 of the real session: 337 frames, one policy segment over all of it.
    [run] = await database.query(`select r.id, r.frames, r.pack_id from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = 0`);
    [{ id: company }] = await database.query<{ id: string }>(`select id from company`);
  });
  afterAll(() => database.drop());

  const rejects = async (sql: string, values: unknown[], constraint: string) => {
    await expect(database.query(sql, values)).rejects.toMatchObject({ constraint });
  };
  const SEGMENT = `insert into drive_segment (run_id, run_frames, position, kind, start_frame, end_frame) values ($1, $2, $3, 'policy', $4, $5)`;

  test('a segment that ends at or before its start', async () => {
    expect(run.frames).toBe(337);
    await rejects(SEGMENT, [run.id, 337, 5, 100, 100], 'drive_segment_order');
    await rejects(SEGMENT, [run.id, 337, 5, 100, 90], 'drive_segment_order');
  });

  test('a segment past the end of its run', async () => {
    await rejects(SEGMENT, [run.id, 337, 5, 300, 338], 'drive_segment_within_run');
  });

  test('a segment that claims a different run length than the run has', async () => {
    await rejects(SEGMENT, [run.id, 9999, 5, 337, 400], 'drive_segment_run_id_run_frames_run_id_frames_fk');
  });

  test('a subtask segment that ends before it starts', async () => {
    await rejects(
      `insert into subtask_segment (run_id, run_frames, position, label, start_frame, end_frame, source) values ($1, 337, 9, 'reach', 20, 19, 'auto')`,
      [run.id],
      'subtask_segment_order',
    );
  });

  test('a segment that overlaps another segment of the same run', async () => {
    await rejects(SEGMENT, [run.id, 337, 5, 300, 337], 'drive_segment_no_overlap');
    await rejects(
      `insert into subtask_segment (run_id, run_frames, position, label, start_frame, end_frame, source) values ($1, 337, 9, 'reach', 10, 20, 'auto')`,
      [run.id],
      'subtask_segment_no_overlap',
    );
  });

  test('a run shortened below its segments', async () => {
    await expect(database.query(`update run set frames = 100 where id = $1`, [run.id])).rejects.toMatchObject({ constraint: expect.stringMatching(/_within_run$/) });
  });

  test('a second run with the same number in a pack', async () => {
    await rejects(
      `insert into run (pack_id, index, outcome, frames, started_at) values ($1, 0, 'failed', 10, '2026-10-26 10:00')`,
      [run.pack_id],
      'run_pack_id_index_unique',
    );
  });

  test('a run of fewer than no frames or an outcome outside the four values', async () => {
    await rejects(`insert into run (pack_id, index, outcome, frames, started_at) values ($1, 900, 'failed', -1, '2026-10-26 10:00')`, [run.pack_id], 'run_frames');
    await expect(
      database.query(`insert into run (pack_id, index, outcome, frames, started_at) values ($1, 901, 'rescued', 10, '2026-10-26 10:00')`, [run.pack_id]),
    ).rejects.toThrow(/invalid input value for enum run_outcome/);
    await expect(database.query(`insert into run (pack_id, index, frames, started_at) values ($1, 902, 10, '2026-10-26 10:00')`, [run.pack_id])).rejects.toMatchObject({
      column: 'outcome',
    });
  });

  test('a failure marker outside its run', async () => {
    await rejects(`insert into failure (run_id, run_frames, frame, source) values ($1, 337, 337, 'auto')`, [run.id], 'failure_within_run');
    await rejects(`insert into failure (run_id, run_frames, frame, source) values ($1, 337, -1, 'auto')`, [run.id], 'failure_within_run');
  });

  test('a human outcome that is not confirmed', async () => {
    await rejects(`update run set outcome_source = 'human', outcome_confirmed = false where id = $1`, [run.id], 'run_outcome_human_is_confirmed');
  });

  test('a quality outside 1 to 5', async () => {
    await rejects(`update run set quality = 0 where id = $1`, [run.id], 'run_quality');
    await rejects(`update run set quality = 6 where id = $1`, [run.id], 'run_quality');
    expect(await database.query(`update run set quality = 5 where id = $1 returning quality`, [run.id])).toEqual([{ quality: 5 }]);
    await database.query(`update run set quality = null where id = $1`, [run.id]);
  });

  test('an outcome override that changes nothing or names nobody, or one of a run that does not exist', async () => {
    const OVERRIDE = `insert into outcome_override (run_id, from_outcome, to_outcome, by) values ($1, $2, $3, $4)`;
    await rejects(OVERRIDE, [run.id, 'failed', 'failed', 'gate-user'], 'outcome_override_changes');
    await rejects(OVERRIDE, [run.id, 'failed', 'aborted', ''], 'outcome_override_by');
    await rejects(OVERRIDE, ['00000000-0000-4000-8000-000000000000', 'failed', 'aborted', 'gate-user'], 'outcome_override_run_id_run_id_fk');
  });

  test('a second proposal of one detector for a run, or a proposal of an unnamed detector', async () => {
    await rejects(`insert into label_proposal (run_id, detector, proposal) values ($1, 'rules', '{"boundaries": []}')`, [run.id], 'label_proposal_run_id_detector_pk');
    await rejects(`insert into label_proposal (run_id, detector, proposal) values ($1, '', '{"boundaries": []}')`, [run.id], 'label_proposal_detector');
    expect(await database.query(`insert into label_proposal (run_id, detector, proposal) values ($1, 'reward-model', '{"boundaries": []}') returning detector`, [run.id])).toEqual([
      { detector: 'reward-model' },
    ]);
    await database.query(`delete from label_proposal where detector = 'reward-model'`);
  });

  test('an edit discarded from redo that was never undone', async () => {
    await rejects(
      `insert into edit_log (run_id, edit_id, edit, inverse, discarded_at) values ($1, gen_random_uuid(), '{}', '{}', now())`,
      [run.id],
      'edit_log_discarded_was_undone',
    );
  });

  test('a second active API key, or a key hash that is not a sha256', async () => {
    const hash = 'a'.repeat(64);
    await database.query(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, 'aaaa')`, [company, hash]);
    await rejects(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, 'bbbb')`, [company, 'b'.repeat(64)], 'api_key_one_active');
    await database.query(`update api_key set revoked_at = now() where key_hash = $1`, [hash]);
    await rejects(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, 'cccc')`, [company, 'aftr_plaintext'], 'api_key_hash');
    await rejects(`insert into api_key (company_id, key_hash, suffix) values ($1, $2, 'dddd')`, [company, hash], 'api_key_key_hash_unique');
  });

  test('two tasks in use on one station', async () => {
    await rejects(`update task set in_use = true`, [], 'task_one_in_use');
  });

  test('a training source that names both an episode and a run, or neither', async () => {
    const [{ id: job }] = await database.query<{ id: string }>(`select id from train_job limit 1`);
    await rejects(`insert into train_job_source (job_id, kind, run_id) values ($1, 'teleop', $2)`, [job, run.id], 'train_job_source_one_target');
    await rejects(`insert into train_job_source (job_id, kind) values ($1, 'rec')`, [job], 'train_job_source_one_target');
  });

  test('a planner key stored without the provider being connected', async () => {
    await rejects(`update planner_llm set key_hash = $1 where not connected`, ['c'.repeat(64)], 'planner_llm_key_means_connected');
  });

  test('deleting a model that a pack ran', async () => {
    await rejects(`delete from model where name = 'pi0.5 LoRA v2'`, [], 'pack_model_id_model_id_fk');
  });

  test('deleting a run removes its segments and failure marker', async () => {
    const [{ id }] = await database.query<{ id: string }>(`select r.id from run r join pack p on p.id = r.pack_id where p.position = 3 and r.index = 0`);
    const count = async () =>
      (await database.query<{ n: number }>(`select (select count(*) from drive_segment where run_id = $1)::int + (select count(*) from subtask_segment where run_id = $1)::int as n`, [id]))[0].n;
    expect(await count()).toBeGreaterThan(0);
    // The run trained pi0.5 LoRA v1b only if it was rescued; either way the receipt keeps it from vanishing silently.
    await database.query(`delete from train_job_source where run_id = $1`, [id]);
    await database.query(`delete from run where id = $1`, [id]);
    expect(await count()).toBe(0);
  });
});

// Previews of every open pull request share one database. The code of the branches before migration 0008 does not know the
// "confirmed" column, so these statements leave it out, exactly as that code's inserts and updates do.
describe('0012 lets code from before 0008 write human labels', () => {
  let database: TestDatabase;
  let failed: { id: string; frames: number };
  let clean: { id: string; frames: number };
  beforeAll(async () => {
    database = await createSeededDatabase();
    [failed] = await database.query(`select r.id, r.frames from run r join pack p on p.id = r.pack_id where p.position = 1 and r.outcome = 'failed' order by r.index limit 1`);
    [clean] = await database.query(`select r.id, r.frames from run r join pack p on p.id = r.pack_id where p.position = 0 and r.index = 0`);
  });
  afterAll(() => database.drop());

  const labels = (table: string, runId: string) => database.query<{ source: string; confirmed: boolean }>(`select source, confirmed from ${table} where run_id = $1 order by 1, 2`, [runId]);

  test('the example packs start as unconfirmed auto labels, which is what the two checks protect', async () => {
    expect(await labels('failure', failed.id)).toEqual([{ source: 'auto', confirmed: false }]);
    expect(new Set((await labels('subtask_segment', failed.id)).map((l) => `${l.source} ${l.confirmed}`))).toEqual(new Set(['auto false']));
  });

  test('a failure marker moved by hand, as an update that names only frame and source, is stored confirmed', async () => {
    await database.query(`update failure set frame = 12, source = 'human' where run_id = $1`, [failed.id]);
    expect(await labels('failure', failed.id)).toEqual([{ source: 'human', confirmed: true }]);
  });

  test('a failure marker placed by hand, as an insert without the column, is stored confirmed', async () => {
    await database.query(`insert into failure (run_id, run_frames, frame, source) values ($1, $2, 10, 'human')`, [clean.id, clean.frames]);
    expect(await labels('failure', clean.id)).toEqual([{ source: 'human', confirmed: true }]);
  });

  test('subtask segments rewritten by hand, as a delete and inserts without the column, are stored confirmed', async () => {
    await database.query(`delete from subtask_segment where run_id = $1`, [failed.id]);
    await database.query(`insert into subtask_segment (run_id, run_frames, position, label, start_frame, end_frame, source) values ($1, $2, 0, 'reach', 0, 5, 'human'), ($1, $2, 1, 'grasp', 5, $2, 'human')`, [failed.id, failed.frames]);
    expect(await labels('subtask_segment', failed.id)).toEqual([{ source: 'human', confirmed: true }, { source: 'human', confirmed: true }]);
  });

  test('a segment relabelled by hand, as an update of label and source, is stored confirmed, and one that says false is too', async () => {
    await database.query(`update subtask_segment set label = 'lift', source = 'human' where run_id = $1 and position = 0`, [clean.id]);
    await database.query(`update subtask_segment set source = 'human', confirmed = false where run_id = $1 and position = 1`, [clean.id]);
    expect((await labels('subtask_segment', clean.id)).filter((l) => l.source === 'human')).toEqual([{ source: 'human', confirmed: true }, { source: 'human', confirmed: true }]);
  });

  test('auto labels are left as written: a proposal stays unconfirmed and a confirmed proposal stays confirmed', async () => {
    const [other] = await database.query<{ id: string; frames: number }>(`select r.id, r.frames from run r join pack p on p.id = r.pack_id where p.position = 2 and r.index = 0`);
    await database.query(`update subtask_segment set label = 'hold' where run_id = $1 and position = 0`, [other.id]);
    await database.query(`update subtask_segment set confirmed = true where run_id = $1 and position = 1`, [other.id]);
    const rows = await database.query(`select position, source, confirmed from subtask_segment where run_id = $1 and position in (0, 1) order by position`, [other.id]);
    expect(rows).toEqual([{ position: 0, source: 'auto', confirmed: false }, { position: 1, source: 'auto', confirmed: true }]);
  });

  test('a training job as the code before 0010 queues it, without backend, options or reason, is accepted', async () => {
    const [{ company, base }] = await database.query<{ company: string; base: string }>(`select company_id as company, id as base from model order by created_at, name limit 1`);
    const [{ id: model }] = await database.query<{ id: string }>(`insert into model (company_id, name) values ($1, 'older preview model') returning id`, [company]);
    await database.query(`insert into train_job (company_id, model_id, base_model_id, method, steps, recipe, data, prompts) values ($1, $2, $3, 'lora', 10000, 'Teleop', '20 episodes', 'Task only')`, [company, model, base]);
    expect(await database.query(`select state, failure_reason, options from train_job where model_id = $1`, [model])).toEqual([{ state: 'queued', failure_reason: null, options: {} }]);
  });
});

// The code of every branch before 0013 never names the arm state or the Take over target, so these statements leave them out.
describe('0013 leaves stations written by older code idle, and keeps one Take over target per company', () => {
  let database: TestDatabase;
  let company = '';
  beforeAll(async () => {
    database = await createSeededDatabase();
    [{ company }] = await database.query<{ company: string }>(`select id as company from company`);
  });
  afterAll(() => database.drop());

  test('a station inserted and updated without the new columns is idle, never reported and no target', async () => {
    await database.query(`insert into station (company_id, name, rules) values ($1, 'older-preview', 'none')`, [company]);
    await database.query(`update station set robot = 'koch' where name = 'older-preview'`);
    expect(await database.query(`select arm_state, arm_state_at, takeover_target from station order by name`)).toEqual([
      { arm_state: 'idle', arm_state_at: null, takeover_target: false },
      { arm_state: 'idle', arm_state_at: null, takeover_target: false },
    ]);
  });

  test('a second target in one company is refused, and an arm state outside the four is too', async () => {
    await database.query(`update station set takeover_target = true where name = 'so101-01'`);
    await expect(database.query(`update station set takeover_target = true where name = 'older-preview'`)).rejects.toThrow(/station_one_takeover_target/);
    await expect(database.query(`update station set arm_state = 'recording' where name = 'so101-01'`)).rejects.toThrow(/arm_state/);
  });

  test('every statement of the migration can run again on its own connection and changes nothing', async () => {
    const before = await dump(database, ['station']);
    const file = migrationFiles().find((f) => f.startsWith('0013_'))!;
    await applyEachOnItsOwnConnection(database, statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8')));
    expect(await dump(database, ['station'])).toEqual(before);
  });
});

// Code from before 0015 opens and ends episodes without naming the driver columns, so these statements leave them out.
describe('0015 leaves episodes written by older code without a driver, and keeps a driver with the time it was said', () => {
  let database: TestDatabase;
  const older = '60000000-0000-4000-8000-000000000001';
  beforeAll(async () => {
    database = await createSeededDatabase();
    await database.query(
      `insert into episode (id, station_id, task, fps, cameras, features, source, started_at, started_wall, request_hash)
       select $1, id, 'Pick up the tube', 30, '[]', '{}', 'logger', now(), '2026-11-13 10:00:00', repeat('a', 64) from station`,
      [older],
    );
  });
  afterAll(() => database.drop());

  test('an episode opened without the new columns is open and has no driver', async () => {
    expect(await database.query(`select status, driver, driver_at from episode where id = $1`, [older])).toEqual([{ status: 'open', driver: null, driver_at: null }]);
  });

  test('a driver outside the two, a driver without its time and a time without a driver are refused', async () => {
    await expect(database.query(`update episode set driver = 'robot', driver_at = now() where id = $1`, [older])).rejects.toThrow(/episode_driver/);
    await expect(database.query(`update episode set driver = 'human' where id = $1`, [older])).rejects.toThrow(/episode_driver_said/);
    await expect(database.query(`update episode set driver_at = now() where id = $1`, [older])).rejects.toThrow(/episode_driver_said/);
  });

  test('every statement of the migration can run again on its own connection and keeps what a logger said', async () => {
    await database.query(`update episode set driver = 'human', driver_at = '2026-11-13 10:00:05+00' where id = $1`, [older]);
    const before = await dump(database, ['episode']);
    const file = migrationFiles().find((f) => f.startsWith('0015_'))!;
    await applyEachOnItsOwnConnection(database, statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8')));
    expect(await dump(database, ['episode'])).toEqual(before);
    expect(await database.query(`select driver from episode where id = $1`, [older])).toEqual([{ driver: 'human' }]);
  });
});

// Code from before 0016 never names the take-over request, so a Take over it handles picks the target and asks nothing of a Run screen.
describe('0016 leaves stations written by older code with no take-over request', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createSeededDatabase();
  });
  afterAll(() => database.drop());

  test('a station inserted, reported on and taken over without the new column has no request', async () => {
    await database.query(`insert into station (company_id, name, rules) select id, 'older-preview', 'none' from company`);
    await database.query(`update station set arm_state = 'needs_help', arm_state_at = now(), takeover_target = true where name = 'older-preview'`);
    expect(await database.query(`select name, takeover_requested_at from station order by name`)).toEqual([
      { name: 'older-preview', takeover_requested_at: null },
      { name: 'so101-01', takeover_requested_at: null },
    ]);
  });

  test('the statement of the migration can run again on its own connection and keeps a request that is there', async () => {
    await database.query(`update station set takeover_requested_at = '2026-11-25T10:00:00Z' where name = 'so101-01'`);
    const before = await dump(database, ['station']);
    const file = migrationFiles().find((f) => f.startsWith('0016_'))!;
    await applyEachOnItsOwnConnection(database, statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8')));
    expect(await dump(database, ['station'])).toEqual(before);
    expect(await database.query(`select takeover_requested_at from station where name = 'so101-01'`)).toEqual([{ takeover_requested_at: new Date('2026-11-25T10:00:00Z') }]);
  });
});

// Code from before 0014 edits, undoes and redoes a run by deleting and writing its segments and its failure row. It never names
// the failure events, so the statements below are that code's, and the events must come through them untouched.
describe('0014 keeps failure events through the label writes of older code, and with their run', () => {
  let database: TestDatabase;
  let failed: { id: string; frames: number };
  const event = '50000000-0000-4000-8000-000000000001';
  const events = () => database.query(`select id, frame, kind, run_frames from failure_event order by frame`);
  beforeAll(async () => {
    database = await createSeededDatabase();
    [failed] = await database.query(`select r.id, r.frames from run r join pack p on p.id = r.pack_id where p.position = 1 and r.outcome = 'failed' order by r.index limit 1`);
    await database.query(`insert into failure_event (id, run_id, run_frames, frame, kind) values ($1, $2, $3, 12, 'drop'), (gen_random_uuid(), $2, $3, 40, 'collision')`, [event, failed.id, failed.frames]);
  });
  afterAll(() => database.drop());

  test('an edit as older code writes it leaves both events where they are', async () => {
    await database.query(`delete from failure where run_id = $1`, [failed.id]);
    await database.query(`insert into failure (run_id, run_frames, frame, source) values ($1, $2, 20, 'human')`, [failed.id, failed.frames]);
    await database.query(`delete from subtask_segment where run_id = $1`, [failed.id]);
    await database.query(`insert into subtask_segment (run_id, run_frames, position, label, start_frame, end_frame, source) values ($1, $2, 0, 'reach', 0, $2, 'human')`, [failed.id, failed.frames]);
    await database.query(`update run set outcome = 'completed_with_help', outcome_source = 'human', outcome_confirmed = true where id = $1`, [failed.id]);
    expect(await events()).toEqual([{ id: event, frame: 12, kind: 'drop', run_frames: failed.frames }, { id: expect.any(String), frame: 40, kind: 'collision', run_frames: failed.frames }]);
  });

  test('an event outside its run, of a kind outside the three, or with a run length the run does not have is refused', async () => {
    const add = (frame: number, kind: string, frames = failed.frames) => database.query(`insert into failure_event (id, run_id, run_frames, frame, kind) values (gen_random_uuid(), $1, $2, $3, $4)`, [failed.id, frames, frame, kind]);
    await expect(add(failed.frames, 'drop')).rejects.toThrow(/failure_event_within_run/);
    await expect(add(-1, 'drop')).rejects.toThrow(/failure_event_within_run/);
    await expect(add(1, 'slip')).rejects.toThrow(/failure_event_kind/);
    await expect(add(1, 'drop', failed.frames + 1)).rejects.toThrow(/failure_event_run_id_run_frames_run_id_frames_fk/);
  });

  test('every statement of the migration can run again on its own connection and changes nothing', async () => {
    const before = await dump(database, ['failure_event']);
    const file = migrationFiles().find((f) => f.startsWith('0014_'))!;
    await applyEachOnItsOwnConnection(database, statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8')));
    expect(await dump(database, ['failure_event'])).toEqual(before);
    expect(before.failure_event).toHaveLength(2);
  });

  test('deleting the run removes its events', async () => {
    await database.query(`delete from train_job_source where run_id = $1`, [failed.id]);
    await database.query(`delete from run where id = $1`, [failed.id]);
    expect(await events()).toEqual([]);
  });
});

/** Runs the statements of the migration files numbered `from` to `to`, each file in one transaction, as the migrator would. */
async function applyMigrationFiles(database: TestDatabase, from: number, to: number) {
  const dir = `${DB_PACKAGE}/migrations`;
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().filter((f) => Number(f.slice(0, 4)) >= from && Number(f.slice(0, 4)) <= to);
  const client = await database.pool.connect();
  try {
    for (const file of files) {
      await client.query('begin');
      for (const statement of readFileSync(`${dir}/${file}`, 'utf8').split('--> statement-breakpoint')) if (statement.trim()) await client.query(statement);
      await client.query('commit');
    }
  } finally {
    client.release();
  }
}

const migrationFiles = () => readdirSync(`${DB_PACKAGE}/migrations`).filter((f) => f.endsWith('.sql')).sort();
const statementsOf = (sql: string) => sql.split('--> statement-breakpoint').filter((statement) => statement.trim());

/**
 * Runs statements the way drizzle's neon-http migrator does: each one alone on a connection of its own, committed when it returns.
 * Nothing of a session reaches the next statement: no open transaction, no temporary table, no SET.
 */
async function applyEachOnItsOwnConnection(database: TestDatabase, statements: string[]) {
  for (const statement of statements) {
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      await client.query(statement);
    } catch (error) {
      throw new Error(`${(error as Error).message}\nin the statement:\n${statement.trim()}`);
    } finally {
      await client.end();
    }
  }
}

const SEEDED = '2026-11-01 10:00:00+00';
const LATER = '2026-11-02 10:00:00+00';
const ids = { company: '10000000-0000-4000-8000-000000000001', station: '10000000-0000-4000-8000-000000000002', task: '10000000-0000-4000-8000-000000000003', model: '10000000-0000-4000-8000-000000000004' };
const pack = { real: '20000000-0000-4000-8000-000000000001', example: '20000000-0000-4000-8000-000000000002' };
const run = {
  seeded: '30000000-0000-4000-8000-000000000001', example: '30000000-0000-4000-8000-000000000002', browser: '30000000-0000-4000-8000-000000000003',
  edited: '30000000-0000-4000-8000-000000000004', ingested: '30000000-0000-4000-8000-000000000005', imported: '30000000-0000-4000-8000-000000000006',
  twice: '30000000-0000-4000-8000-000000000007', recovered: '30000000-0000-4000-8000-000000000008',
};
const subtask = (i: number) => `40000000-0000-4000-8000-00000000000${i}`;

/** A database at migration 0007 that holds runs of every kind 0008 tells apart. */
async function databaseBefore0008(): Promise<TestDatabase> {
  const database = await createTestDatabase();
  await applyMigrationFiles(database, 0, 7);
  const q = (text: string, values?: unknown[]) => database.query(text, values);
  await q(`insert into company (id, slug, name, created_at) values ($1, 'acme', 'Acme', $2)`, [ids.company, SEEDED]);
  await q(`insert into station (id, company_id, name) values ($1, $2, 'so101-01')`, [ids.station, ids.company]);
  await q(`insert into task (id, station_id, position, name, in_use) values ($1, $2, 0, 'Pick', true)`, [ids.task, ids.station]);
  for (const [i, name] of ['reach', 'grasp', 'lift', 'hold'].entries()) await q(`insert into subtask (id, task_id, position, name) values ($1, $2, $3, $4)`, [subtask(i), ids.task, i, name]);
  await q(`insert into model (id, company_id, name) values ($1, $2, 'm')`, [ids.model, ids.company]);
  await q(`insert into pack (id, station_id, position, model_id, day) values ($1, $2, 0, $3, '2026-11-01')`, [pack.real, ids.station, ids.model]);
  await q(`insert into pack (id, station_id, position, model_id, day, is_example) values ($1, $2, 1, $3, '2026-11-01', true)`, [pack.example, ids.station, ids.model]);

  const addRun = (id: string, packId: string, index: number, frames: number, outcome: string, createdAt: string) =>
    q(`insert into run (id, pack_id, index, outcome, frames, started_at, task_id, created_at) values ($1, $2, $3, $4, $5, '2026-11-01 10:00', $6, $7)`, [id, packId, index, outcome, frames, ids.task, createdAt]);
  const addDrive = (runId: string, frames: number, segs: [string, number, number][]) =>
    Promise.all(segs.map(([kind, a, b], i) => q(`insert into drive_segment (run_id, run_frames, position, kind, start_frame, end_frame) values ($1, $2, $3, $4, $5, $6)`, [runId, frames, i, kind, a, b])));
  const addSubtasks = (runId: string, frames: number, cuts: number[], sources: string[] = []) =>
    Promise.all(cuts.slice(0, -1).map((a, i) =>
      q(`insert into subtask_segment (run_id, run_frames, position, label, subtask_id, start_frame, end_frame, source) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [runId, frames, i, ['reach', 'grasp', 'lift', 'hold'][i], subtask(i), a, cuts[i + 1], sources[i] ?? 'auto'])));

  await addRun(run.seeded, pack.real, 0, 685, 'failed', SEEDED);
  await addDrive(run.seeded, 685, [['policy', 0, 428], ['correction', 428, 685]]);
  await addSubtasks(run.seeded, 685, [0, 151, 288, 452, 685]);
  await q(`insert into failure (run_id, run_frames, frame, source) values ($1, 685, 388, 'auto')`, [run.seeded]);

  await addRun(run.example, pack.example, 0, 100, 'autonomous_success', SEEDED);
  await addDrive(run.example, 100, [['policy', 0, 100]]);
  await addSubtasks(run.example, 100, [0, 22, 42, 66, 100]);

  await addRun(run.browser, pack.real, 1, 100, 'failed', LATER);
  await addDrive(run.browser, 100, [['policy', 0, 70], ['correction', 70, 100]]);
  await addSubtasks(run.browser, 100, [0, 22, 42, 66, 100]);
  await q(`insert into failure (run_id, run_frames, frame, source) values ($1, 100, 30, 'human')`, [run.browser]);

  // A person moved the grasp-to-lift boundary from 42 to 50 and flipped the outcome in Review. Two rescues, one with a boundary inside.
  await addRun(run.edited, pack.real, 2, 100, 'completed_with_help', SEEDED);
  await addDrive(run.edited, 100, [['policy', 0, 10], ['correction', 10, 20], ['policy', 20, 60], ['correction', 60, 100]]);
  await addSubtasks(run.edited, 100, [0, 22, 50, 66, 100], ['auto', 'human', 'human', 'auto']);
  await q(`insert into edit_log (run_id, edit_id, edit, inverse) values ($1, gen_random_uuid(), '{"type": "set_outcome", "outcome": "completed_with_help"}', '{}')`, [run.edited]);

  await addRun(run.ingested, pack.real, 3, 100, 'autonomous_success', LATER);
  await addDrive(run.ingested, 100, [['policy', 0, 100]]);
  await addSubtasks(run.ingested, 100, [0, 22, 42, 66, 100]);
  await q(
    `insert into episode (id, station_id, task, fps, cameras, features, source, started_at, started_wall, request_hash, run_id)
     values (gen_random_uuid(), $1, 'Pick', 30, '[]', '{}', 'logger', now(), '2026-11-01 10:00', $2, $3)`,
    [ids.station, 'a'.repeat(64), run.ingested],
  );

  // An import whose task the station does not list: one unlabeled segment.
  await q(`insert into run (id, pack_id, index, outcome, frames, started_at, created_at) values ($1, $2, 4, 'autonomous_success', 100, '2026-11-01 10:00', $3)`, [run.imported, pack.real, LATER]);
  await addDrive(run.imported, 100, [['policy', 0, 100]]);
  await q(`insert into subtask_segment (run_id, run_frames, position, label, start_frame, end_frame, source) values ($1, 100, 0, '', 0, 100, 'auto')`, [run.imported]);

  // Two rescues with a boundary inside, in the middle of the run: every later row moves up by one, then by two.
  await addRun(run.twice, pack.real, 5, 100, 'completed_with_help', LATER);
  await addDrive(run.twice, 100, [['policy', 0, 10], ['correction', 10, 40], ['policy', 40, 50], ['correction', 50, 80], ['policy', 80, 100]]);
  await addSubtasks(run.twice, 100, [0, 22, 42, 66, 100]);

  // A rescue that already has its recovery: the correction holds the boundary at 66 and stays whole.
  await addRun(run.recovered, pack.real, 6, 100, 'completed_with_help', LATER);
  await addDrive(run.recovered, 100, [['policy', 0, 30], ['recovery', 30, 45], ['correction', 45, 90], ['policy', 90, 100]]);
  await addSubtasks(run.recovered, 100, [0, 22, 42, 66, 100]);
  return database;
}

describe('0008 backfills a database that already holds runs', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await databaseBefore0008();
    await applyMigrationFiles(database, 8, 8);
  });
  afterAll(() => database.drop());

  test('the seeded real session is confirmed, a Run-screen or Review outcome is a person\'s, an ingested or example run stays a proposal', async () => {
    const found = await database.query(
      `select r.id, r.outcome_source as source, r.outcome_confirmed as confirmed,
              (select string_agg(case when x.confirmed then 'y' else 'n' end, '' order by x.position) from subtask_segment x where x.run_id = r.id) as labels,
              (select f.confirmed from failure f where f.run_id = r.id) as marker
       from run r order by r.id`,
    );
    expect(found).toEqual([
      { id: run.seeded, source: 'auto', confirmed: true, labels: 'yyyy', marker: true },
      { id: run.example, source: 'auto', confirmed: false, labels: 'nnnn', marker: null },
      { id: run.browser, source: 'human', confirmed: true, labels: 'nnnn', marker: true },
      { id: run.edited, source: 'human', confirmed: true, labels: 'yyyy', marker: null },
      { id: run.ingested, source: 'auto', confirmed: false, labels: 'nnnn', marker: null },
      { id: run.imported, source: 'human', confirmed: true, labels: 'n', marker: null },
      { id: run.twice, source: 'human', confirmed: true, labels: 'nnnn', marker: null },
      { id: run.recovered, source: 'human', confirmed: true, labels: 'nnnn', marker: null },
    ]);
  });

  test('each rescue is split at the first subtask boundary inside it, and the rows are numbered again in order', async () => {
    const drive = async (id: string) => (await database.query(`select position, kind, start_frame as a, end_frame as b from drive_segment where run_id = $1 order by position`, [id])).map((d) => [d.position, d.kind, d.a, d.b]);
    expect(await drive(run.seeded)).toEqual([[0, 'policy', 0, 428], [1, 'recovery', 428, 452], [2, 'correction', 452, 685]]);
    // 10 to 20 holds no boundary; 60 to 100 holds the one at 66.
    expect(await drive(run.edited)).toEqual([[0, 'policy', 0, 10], [1, 'correction', 10, 20], [2, 'policy', 20, 60], [3, 'recovery', 60, 66], [4, 'correction', 66, 100]]);
    // 70 to 100 holds no boundary: the last one is at 66.
    expect(await drive(run.browser)).toEqual([[0, 'policy', 0, 70], [1, 'correction', 70, 100]]);
    expect(await drive(run.example)).toEqual([[0, 'policy', 0, 100]]);
    expect(await drive(run.twice)).toEqual([[0, 'policy', 0, 10], [1, 'recovery', 10, 22], [2, 'correction', 22, 40], [3, 'policy', 40, 50], [4, 'recovery', 50, 66], [5, 'correction', 66, 80], [6, 'policy', 80, 100]]);
    expect(await drive(run.recovered)).toEqual([[0, 'policy', 0, 30], [1, 'recovery', 30, 45], [2, 'correction', 45, 90], [3, 'policy', 90, 100]]);
  });

  test('every run gets the rules proposal: its own labels when nobody edited them, the fixed cuts again when somebody did', async () => {
    const proposal = async (id: string) =>
      (await database.query<{ detector: string; proposal: { boundaries: { label: string; subtaskId: string; start: number; end: number }[] } }>(`select detector, proposal from label_proposal where run_id = $1`, [id]))[0];
    expect(await database.query(`select count(*)::int as n from label_proposal`)).toEqual([{ n: 8 }]);
    expect((await proposal(run.imported)).proposal).toEqual({ boundaries: [] });
    expect(await proposal(run.seeded)).toEqual({
      detector: 'rules',
      proposal: { boundaries: [
        { label: 'reach', subtaskId: subtask(0), start: 0, end: 151 }, { label: 'grasp', subtaskId: subtask(1), start: 151, end: 288 },
        { label: 'lift', subtaskId: subtask(2), start: 288, end: 452 }, { label: 'hold', subtaskId: subtask(3), start: 452, end: 685 },
      ] },
    });
    expect((await proposal(run.edited)).proposal.boundaries).toEqual([
      { label: 'reach', subtaskId: subtask(0), start: 0, end: 22 }, { label: 'grasp', subtaskId: subtask(1), start: 22, end: 42 },
      { label: 'lift', subtaskId: subtask(2), start: 42, end: 66 }, { label: 'hold', subtaskId: subtask(3), start: 66, end: 100 },
    ]);
  });

  test('migrating twice from the journal ends at the same schema as the files applied by hand', async () => {
    const columns = (db: TestDatabase) => db.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' order by 1, 2`);
    const fresh = await createTestDatabase();
    try {
      await migrateDatabase(fresh.url);
      await applyMigrationFiles(database, 9, 9999);
      expect(await columns(database)).toEqual(await columns(fresh));
    } finally {
      await fresh.drop();
    }
  });
});

describe('0008 without a transaction around it', () => {
  // The file as it was first shipped: the rescue split went through a temporary table over six statements, right only inside one transaction.
  const FIRST_SHIPPED = fileURLToPath(new URL('./fixtures/0008_review_pro.before-single-statement.sql', import.meta.url));
  const current = () => statementsOf(readFileSync(`${DB_PACKAGE}/migrations/0008_review_pro.sql`, 'utf8'));
  let before: TestDatabase;
  let inTransaction: TestDatabase;
  let onItsOwn: TestDatabase;
  let firstShippedOnItsOwn: TestDatabase;
  let existing: string[];

  beforeAll(async () => {
    before = await databaseBefore0008();
    existing = (await before.query<{ id: string }>(`select id from drive_segment`)).map((r) => r.id);
    inTransaction = await copyTestDatabase(before);
    onItsOwn = await copyTestDatabase(before);
    firstShippedOnItsOwn = await copyTestDatabase(before);
  });
  afterAll(() => Promise.all([before, inTransaction, onItsOwn, firstShippedOnItsOwn].map((database) => database.drop())));

  /**
   * Every row of every table. Two things differ from one application to the next and are left out: the random id of a drive segment
   * the migration made, which is told by its place instead, and the time a proposal was written.
   */
  async function rows(database: TestDatabase) {
    const tables = await database.query<{ name: string }>(`select tablename as name from pg_tables where schemaname = 'public' and tablename not in ('drive_segment', 'label_proposal') order by 1`);
    expect(tables.length).toBeGreaterThan(20);
    const rest = await dump(database, tables.map((t) => t.name));
    const drive = await database.query<{ id: string }>(`select id, run_id, run_frames, position, kind, start_frame, end_frame from drive_segment order by run_id, position`);
    const proposals = await database.query(`select run_id, detector, proposal from label_proposal order by run_id, detector`);
    return { ...rest, label_proposal: proposals, drive_segment: drive.map((d) => ({ ...d, id: existing.includes(d.id) ? d.id : 'made by the migration' })) };
  }

  test('the first shipped file fails when every statement is committed on its own', async () => {
    await expect(applyEachOnItsOwnConnection(firstShippedOnItsOwn, statementsOf(readFileSync(FIRST_SHIPPED, 'utf8')))).rejects.toThrow('relation "rescue_split" does not exist');
  });

  test('the file ends at the same rows as the first shipped one did in its transaction', async () => {
    const client = await inTransaction.pool.connect();
    try {
      await client.query('begin');
      for (const statement of statementsOf(readFileSync(FIRST_SHIPPED, 'utf8'))) await client.query(statement);
      await client.query('commit');
    } finally {
      client.release();
    }
    await applyEachOnItsOwnConnection(onItsOwn, current());

    const expected = await rows(inTransaction);
    expect(expected.drive_segment.filter((d) => d.id === 'made by the migration')).toHaveLength(4);
    expect(expected.drive_segment).toHaveLength(existing.length + 4);
    expect(await rows(onItsOwn)).toEqual(expected);
  });

  test('the rescue split changes nothing when it runs a second time', async () => {
    const split = current().filter((statement) => statement.includes('WITH "split" AS'));
    expect(split).toHaveLength(1);
    const once = await dump(onItsOwn, ['drive_segment']);
    await applyEachOnItsOwnConnection(onItsOwn, split);
    expect(await dump(onItsOwn, ['drive_segment'])).toEqual(once);
  });

  // The file before it could be run again and before it set "confirmed" for the older code.
  const NOT_AGAIN = fileURLToPath(new URL('./fixtures/0008_review_pro.before-rerun-safe.sql', import.meta.url));
  const notAgain = () => statementsOf(readFileSync(NOT_AGAIN, 'utf8'));
  const state = async (database: TestDatabase) => ({ rows: await rows(database), shape: await shape(database) });
  const unconfirmedHumanLabels = (database: TestDatabase) =>
    database.query(`select 'failure' as "table", count(*)::int as n from failure where source = 'human' and not confirmed union all select 'subtask_segment', count(*)::int from subtask_segment where source = 'human' and not confirmed order by 1`);

  /** `work` on a copy of the database from before 0008, once for every count of statements a stopped migrator can leave committed. */
  async function atEveryBoundary(statements: string[], work: (database: TestDatabase, committed: number) => Promise<void>) {
    for (let committed = 0; committed <= statements.length; committed += 1) {
      const database = await copyTestDatabase(before);
      try {
        await applyEachOnItsOwnConnection(database, statements.slice(0, committed));
        await work(database, committed);
      } catch (error) {
        throw new Error(`with ${committed} of ${statements.length} statements committed: ${(error as Error).message}`);
      } finally {
        await database.drop();
      }
    }
  }

  test('the file before this one could not run again once its first statement was committed', async () => {
    const stopped = await copyTestDatabase(before);
    try {
      await applyEachOnItsOwnConnection(stopped, notAgain().slice(0, 1));
      await expect(applyEachOnItsOwnConnection(stopped, notAgain())).rejects.toThrow('relation "label_proposal" already exists');
    } finally {
      await stopped.drop();
    }
  });

  test('stopped behind any statement and run again from the top, the file ends at the rows and schema of one transaction', async () => {
    const whole = await copyTestDatabase(before);
    let expected: Awaited<ReturnType<typeof state>>;
    try {
      const client = await whole.pool.connect();
      try {
        await client.query('begin');
        for (const statement of current()) await client.query(statement);
        await client.query('commit');
      } finally {
        client.release();
      }
      expected = await state(whole);
    } finally {
      await whole.drop();
    }
    expect(expected.rows.label_proposal).toHaveLength(8);
    expect(expected.shape.triggers.map((t) => t.tgname)).toEqual(expect.arrayContaining(['failure_human_label_is_confirmed', 'subtask_segment_human_label_is_confirmed']));
    expect(current()).toHaveLength(32);

    let checked = 0;
    await atEveryBoundary(current(), async (database) => {
      await applyEachOnItsOwnConnection(database, current());
      expect(await state(database)).toEqual(expected);
      checked += 1;
    });
    expect(checked).toBe(current().length + 1);
  }, 300_000);

  test('the older code, still deployed, writes its labels between any two statements, and the file finishes with every human label confirmed', async () => {
    let checked = 0;
    await atEveryBoundary(current(), async (database, committed) => {
      await writeAsOlderCode(database);
      await applyEachOnItsOwnConnection(database, current().slice(committed));
      expect(await unconfirmedHumanLabels(database)).toEqual([{ table: 'failure', n: 0 }, { table: 'subtask_segment', n: 0 }]);
      expect(await database.query(`select count(*)::int as n from failure where source = 'human'`)).toEqual([{ n: 3 }]);
      expect(await database.query(`select count(*)::int as n from label_proposal`)).toEqual([{ n: 8 }]);
      checked += 1;
    });
    expect(checked).toBe(current().length + 1);
  }, 300_000);

  test('stopped behind any statement, written to by the older code and then run again from the top, the file finishes the same way', async () => {
    let checked = 0;
    await atEveryBoundary(current(), async (database) => {
      await writeAsOlderCode(database);
      await applyEachOnItsOwnConnection(database, current());
      expect(await unconfirmedHumanLabels(database)).toEqual([{ table: 'failure', n: 0 }, { table: 'subtask_segment', n: 0 }]);
      expect((await shape(database)).constraints.map((c) => c.conname)).toEqual(expect.arrayContaining(['failure_human_is_confirmed', 'subtask_segment_human_is_confirmed', 'run_outcome_human_is_confirmed']));
      checked += 1;
    });
    expect(checked).toBe(current().length + 1);
  }, 300_000);

  test('the file before this one let an older-code label stop its check, and refused such labels once the checks were in', async () => {
    const check = notAgain().findIndex((statement) => statement.includes('ADD CONSTRAINT "failure_human_is_confirmed"'));
    expect(check).toBeGreaterThan(0);
    const [between, after] = [await copyTestDatabase(before), await copyTestDatabase(before)];
    try {
      await applyEachOnItsOwnConnection(between, notAgain().slice(0, check));
      await writeAsOlderCode(between);
      await expect(applyEachOnItsOwnConnection(between, notAgain().slice(check))).rejects.toThrow('check constraint "failure_human_is_confirmed" of relation "failure" is violated by some row');
      await applyEachOnItsOwnConnection(after, notAgain());
      await expect(writeAsOlderCode(after)).rejects.toMatchObject({ constraint: 'failure_human_is_confirmed' });
    } finally {
      await Promise.all([between.drop(), after.drop()]);
    }
  });

  test('a database that took the file in its earlier form holds the same rows and the same schema, less the function and its two triggers', async () => {
    const [earlier, now] = [await copyTestDatabase(before), await copyTestDatabase(before)];
    try {
      await applyEachOnItsOwnConnection(earlier, notAgain());
      await applyEachOnItsOwnConnection(now, current());
      const [was, is] = [await state(earlier), await state(now)];
      expect(was.rows).toEqual(is.rows);
      expect(was.shape.functions.map((f) => f.proname)).not.toContain('human_label_is_confirmed');
      expect(was.shape).toEqual({
        ...is.shape,
        triggers: is.shape.triggers.filter((t) => !String(t.tgname).endsWith('_human_label_is_confirmed')),
        functions: is.shape.functions.filter((f) => f.proname !== 'human_label_is_confirmed'),
      });
    } finally {
      await Promise.all([earlier.drop(), now.drop()]);
    }
  });
});

/**
 * What the code of the branches before 0008 writes while it is still deployed, as its statements name the columns:
 * none of 0008's. A marker placed and one moved by hand, labels rewritten and one relabelled, an outcome pressed, an edit logged.
 */
async function writeAsOlderCode(database: TestDatabase) {
  const q = (text: string, values?: unknown[]) => database.query(text, values);
  await q(`insert into failure (run_id, run_frames, frame, source) values ($1, 100, 10, 'human')`, [run.example]);
  await q(`update failure set frame = 390, source = 'human' where run_id = $1`, [run.seeded]);
  await q(`delete from subtask_segment where run_id = $1`, [run.ingested]);
  await q(`insert into subtask_segment (run_id, run_frames, position, label, subtask_id, start_frame, end_frame, source) values ($1, 100, 0, 'reach', $2, 0, 30, 'human'), ($1, 100, 1, 'grasp', $3, 30, 100, 'human')`, [run.ingested, subtask(0), subtask(1)]);
  await q(`update subtask_segment set label = 'lift', source = 'human' where run_id = $1 and position = 0`, [run.example]);
  await q(`update run set outcome = 'failed' where id = $1`, [run.ingested]);
  await q(`insert into edit_log (run_id, edit_id, edit, inverse) values ($1, gen_random_uuid(), '{"type": "set_outcome", "outcome": "failed"}', '{}')`, [run.ingested]);
}

/** The schema as the catalog tells it: columns, constraints, indexes, triggers and functions. */
async function shape(database: TestDatabase) {
  return {
    columns: await database.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' order by 1, 2`),
    constraints: await database.query(`select conrelid::regclass::text as "table", conname, pg_get_constraintdef(oid) as def from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`),
    indexes: await database.query(`select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1`),
    triggers: await database.query(`select tgrelid::regclass::text as "table", tgname, pg_get_triggerdef(oid) as def from pg_trigger where not tgisinternal order by 1, 2`),
    functions: await database.query(`select proname, pg_get_functiondef(oid) as def from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f' and oid not in (select objid from pg_depend where deptype = 'e') order by 1`),
  };
}

/** The database of databaseBefore0008() brought up to the migration before `number`, with training jobs as the code before 0010 writes them. */
async function databaseBefore(number: number): Promise<TestDatabase> {
  const database = await databaseBefore0008();
  await applyMigrationFiles(database, 8, number - 1);
  await queueJobAsOlderCode(database, 'done');
  await queueJobAsOlderCode(database, 'queued');
  return database;
}

/** A training job as the code before 0010 writes one: the seed's finished job, or a job queued from the Train screen. No column of 0010. */
async function queueJobAsOlderCode(database: TestDatabase, state: 'queued' | 'done') {
  const [{ id: model }] = await database.query<{ id: string }>(`insert into model (company_id, name) values ($1, gen_random_uuid()::text) returning id`, [ids.company]);
  await database.query(`insert into train_job (company_id, model_id, base_model_id, method, state, recipe, data, prompts) values ($1, $2, $3, 'lora', $4, 'Teleop', '20 episodes', 'Task only')`, [ids.company, model, ids.model, state]);
}

/**
 * The tests 0008 has, for a later file that only changes the schema: stopped behind each statement and run again from the top,
 * with and without the older code writing in between, it ends at the rows and schema of one transaction.
 * `earlierError` is what the file's first form said when it was run again.
 */
function describeStoppedAndRunAgain(file: { number: number; name: string; statements: number; earlierError: string; writeAsOlderCode: (database: TestDatabase) => Promise<void>; olderRows: string }) {
  describe(`${file.name} without a transaction around it, stopped and run again`, () => {
    const current = () => statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file.name}.sql`, 'utf8'));
    const earlier = () => statementsOf(readFileSync(fileURLToPath(new URL(`./fixtures/${file.name}.before-rerun-safe.sql`, import.meta.url)), 'utf8'));
    const state = async (database: TestDatabase) => {
      const tables = await database.query<{ name: string }>(`select tablename as name from pg_tables where schemaname = 'public' order by 1`);
      return { rows: await dump(database, tables.map((t) => t.name)), shape: await shape(database) };
    };
    let before: TestDatabase;
    let expected: Awaited<ReturnType<typeof state>>;

    beforeAll(async () => {
      before = await databaseBefore(file.number);
      const whole = await copyTestDatabase(before);
      try {
        const client = await whole.pool.connect();
        try {
          await client.query('begin');
          for (const statement of current()) await client.query(statement);
          await client.query('commit');
        } finally {
          client.release();
        }
        expected = await state(whole);
      } finally {
        await whole.drop();
      }
    });
    afterAll(() => before.drop());

    async function atEveryBoundary(work: (database: TestDatabase, committed: number) => Promise<void>) {
      const statements = current();
      for (let committed = 0; committed <= statements.length; committed += 1) {
        const database = await copyTestDatabase(before);
        try {
          await applyEachOnItsOwnConnection(database, statements.slice(0, committed));
          await work(database, committed);
        } catch (error) {
          throw new Error(`with ${committed} of ${statements.length} statements committed: ${(error as Error).message}`);
        } finally {
          await database.drop();
        }
      }
      return statements.length + 1;
    }

    test('the file before this one could not run again once its first statement was committed', async () => {
      const stopped = await copyTestDatabase(before);
      try {
        await applyEachOnItsOwnConnection(stopped, earlier().slice(0, 1));
        await expect(applyEachOnItsOwnConnection(stopped, earlier())).rejects.toThrow(file.earlierError);
      } finally {
        await stopped.drop();
      }
    });

    test('stopped behind any statement and run again from the top, the file ends at the rows and schema of one transaction', async () => {
      expect(current()).toHaveLength(file.statements);
      expect(expected.rows.train_job).toHaveLength(2);
      let checked = 0;
      const boundaries = await atEveryBoundary(async (database) => {
        await applyEachOnItsOwnConnection(database, current());
        expect(await state(database)).toEqual(expected);
        checked += 1;
      });
      expect(checked).toBe(boundaries);
    }, 300_000);

    test('the older code, still deployed, writes between any two statements, and the file finishes from there and from the top', async () => {
      let checked = 0;
      for (const fromTheTop of [false, true]) {
        await atEveryBoundary(async (database, committed) => {
          await file.writeAsOlderCode(database);
          await applyEachOnItsOwnConnection(database, fromTheTop ? current() : current().slice(committed));
          expect((await state(database)).shape).toEqual(expected.shape);
          expect(await database.query(file.olderRows)).toEqual([{ n: 1 }]);
          // And it can still write once every statement is in.
          await file.writeAsOlderCode(database);
          expect(await database.query(file.olderRows)).toEqual([{ n: 2 }]);
          checked += 1;
        });
      }
      expect(checked).toBe(2 * (file.statements + 1));
    }, 300_000);

    test('a database that took the file in its earlier form holds the same rows and the same schema', async () => {
      const took = await copyTestDatabase(before);
      try {
        await applyEachOnItsOwnConnection(took, earlier());
        expect(await state(took)).toEqual(expected);
      } finally {
        await took.drop();
      }
    });
  });
}

describeStoppedAndRunAgain({
  number: 10, name: '0010_train_queue_and_corrections', statements: 47, earlierError: 'type "train_backend" already exists',
  writeAsOlderCode: (database) => queueJobAsOlderCode(database, 'queued'),
  // The two jobs the database held before are one finished and one queued; a job the older code queues on the way is one more.
  olderRows: `select count(*)::int - 1 as n from train_job where state = 'queued'`,
});

describeStoppedAndRunAgain({
  number: 11, name: '0011_results_v2', statements: 10, earlierError: 'type "ab_arm" already exists',
  // A model run as the code before 0011 opens one: no "same_setup". The planner text only keeps the pack apart from the others.
  writeAsOlderCode: async (database) => {
    await database.query(
      `insert into pack (station_id, position, model_id, planner, day) select $1, max(position) + 1, $2, 'older ' || gen_random_uuid(), '2026-11-03' from pack where station_id = $1`,
      [ids.station, ids.model],
    );
  },
  olderRows: `select count(*)::int as n from pack where planner like 'older %'`,
});

describe('every migration, statement by statement', () => {
  test('an empty database comes up to the same schema with each statement on a connection of its own as it does through the migrator', async () => {
    const [byStatement, byMigrator] = [await createTestDatabase(), await createTestDatabase()];
    try {
      await applyEachOnItsOwnConnection(byStatement, migrationFiles().flatMap((file) => statementsOf(readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8'))));
      await migrateDatabase(byMigrator.url);
      expect(await shape(byStatement)).toEqual(await shape(byMigrator));
    } finally {
      await Promise.all([byStatement.drop(), byMigrator.drop()]);
    }
  });

  test('no migration keeps anything in the session: no temporary table, no SET, no transaction control, no lock or cursor', () => {
    // SET CONSTRAINTS is the one statement about the session a file may hold: it only checks earlier, and is nothing outside a transaction.
    const sessionBound = /\b(TEMP|TEMPORARY|UNLOGGED|ON\s+COMMIT|SET\s+(?!CONSTRAINTS\b|DEFAULT\b|NOT\b|NULL\b|DATA\b|"|\()\w+|RESET|BEGIN\s*;|START\s+TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|LOCK\s+TABLE|DECLARE|PREPARE|LISTEN|DISCARD|pg_advisory\w*|set_config|currval|lastval)\b/i;
    const found = (file: string, sql: string) =>
      statementsOf(sql)
        .map((statement) => statement.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n'))
        .filter((statement) => sessionBound.test(statement))
        .map((statement) => `${file}: ${sessionBound.exec(statement)?.[0]}`);
    const firstShipped = readFileSync(fileURLToPath(new URL('./fixtures/0008_review_pro.before-single-statement.sql', import.meta.url)), 'utf8');
    expect(found('0008 as first shipped', firstShipped)).toEqual(['0008 as first shipped: TEMPORARY']);
    expect(migrationFiles().flatMap((file) => found(file, readFileSync(`${DB_PACKAGE}/migrations/${file}`, 'utf8')))).toEqual([]);
  });
});

describe('the performance pack', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createSeededDatabase();
  });
  afterAll(() => database.drop());

  test('the 200 runs are the same on every call: lengths, outcomes, rescues, labelled and rated counts', () => {
    const runs = perfRuns();
    expect(runs.map((r) => r.index)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect([runs[0], runs[199]].map((r) => [r.frames, r.outcome, r.clock, r.confirmed, r.quality])).toEqual([[1005, 'failed', '09:00', true, 1], [591, 'autonomous_success', '12:19', false, null]]);
    expect(runs.reduce((a, r) => a + r.frames, 0)).toBe(141712);
    const count = (of: (r: (typeof runs)[number]) => boolean) => runs.filter(of).length;
    expect(['autonomous_success', 'completed_with_help', 'failed', 'aborted'].map((o) => count((r) => r.outcome === o))).toEqual([136, 23, 35, 6]);
    expect([count((r) => r.segs.length === 2), count((r) => r.confirmed), count((r) => r.quality !== null)]).toEqual([48, 150, 40]);
    expect(runs.every((r) => r.segs[0].start === 0 && r.segs.at(-1)!.end === r.frames && (r.segs.length === 1 || r.segs[0].end === r.segs[1].start))).toBe(true);
  });

  test('the normal seed has no performance pack; the command adds one pack of 200 labelled-or-proposed runs, once', async () => {
    expect(await database.query(`select count(*)::int as n from model where name = 'perf-200'`)).toEqual([{ n: 0 }]);
    const first = await seedPerfPack(database.db);
    expect(first.seeded).toBe(true);
    const once = await dump(database);
    expect(await seedPerfPack(database.db)).toEqual({ seeded: false, packId: first.packId });
    expect(await dump(database)).toEqual(once);
    expect(
      await database.query(
        `select p.position, p.day::text as day, p.is_example as ex, count(*)::int as runs, min(r.index) as lo, max(r.index) as hi, sum(r.frames)::int as frames,
                count(*) filter (where r.outcome_confirmed)::int as labelled,
                (select count(*) from subtask_segment x join run r2 on r2.id = x.run_id where r2.pack_id = p.id)::int as labels,
                (select count(*) from label_proposal lp join run r2 on r2.id = lp.run_id where r2.pack_id = p.id)::int as proposals
         from pack p join run r on r.pack_id = p.id where p.id = $1 group by p.id`,
        [first.packId],
      ),
    ).toEqual([{ position: 4, day: '2026-11-10', ex: false, runs: 200, lo: 0, hi: 199, frames: 141712, labelled: 150, labels: 800, proposals: 200 }]);
    expect(await database.query(`select count(*)::int as n from run`)).toEqual([{ n: 300 }]);
  });

  test('it needs the seeded account', async () => {
    const empty = await createTestDatabase();
    try {
      await migrateDatabase(empty.url);
      await expect(seedPerfPack(empty.db)).rejects.toThrow('The database has no account yet. Run pnpm db:seed first.');
    } finally {
      await empty.drop();
    }
  });
});
