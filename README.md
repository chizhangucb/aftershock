# AfterShock

AfterShock is a tool for robot-learning engineers: drive or watch a robot arm, review its runs and the moments a person took over, train on them, and compare models with honest statistics. It started as a replica of a single-page prototype (kept in `reference/prototype/`) and was then improved as laid out in `docs/SPEC.md`.

> **Safety.** `aftershock-runner drive` can move a real robot arm. The SO-101 hardware path has not been tested on a robot by its authors; the tests run a recording played back, never hardware. Keep a hand on the e-stop, and use it at your own risk (see the MIT license: no warranty).

## What's in this repo

- `apps/web/`: the app. Next.js (App Router), plain CSS with the prototype's tokens, and the test harness under `apps/web/tests/e2e/`.
- `db/`: the Postgres schema (`schema.ts`, Drizzle), its migrations and the migrate and seed commands.
- `reference/prototype/`: original prototype source (`index.html`, `runs.js`, `img/`). Reference only. Do not serve these files as the app.
- `docs/SPEC.md`: the build spec (faithful replica scope, improvements B1 to B18, stack, look and feel).
- `docs/RESEARCH.md`: research notes with sources.
- `docs/screens/`: 19 reference screenshots of the prototype (1920 by 1072).

## Quick start

You need Node 22 or newer, pnpm 10 and a Postgres 16 or newer that you may create a database in. Run every command from the repository root.

```
pnpm install --frozen-lockfile
cp .env.example apps/web/.env.local    # then set GATE_PASSWORD and DATABASE_URL in that file, which git ignores
export DATABASE_URL=postgres://<user>@127.0.0.1:5432/aftershock    # the same value as in the file
pnpm db:migrate && pnpm db:seed        # creates the tables and loads the prototype account
pnpm dev                               # http://localhost:3000, behind the password gate
```

Open http://localhost:3000, type the gate password, and the app opens on Review with the 40 seeded runs. `curl localhost:3000/api/health` answers `{"ok":true,"sha":"dev","db":"ok"}` once the database is reached. Without a database the app shows one card that says what is missing.

From there:

- **Log your own runs.** Make an API key on My account, then follow `packages/logger-py/README.md`: three lines in your control loop send each episode to the station named in `Logger(station=...)`.
- **Train and drive.** `packages/runner-py/README.md` covers `aftershock-runner train` and `aftershock-runner drive` on your own machine.
- **Add a station.** Open the AfterShock menu at the top left and pick "+ New station". See Stations below.

## Tests

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | Types. |
| `pnpm lint` | ESLint. |
| `pnpm test` | Unit tests (Vitest). |
| `pnpm test:stats` | The statistics package (`packages/stats`) against published numbers. |
| `pnpm build` | Production build. |
| `pnpm db:check` | The migration journal is consistent and matches `db/schema.ts`. |
| `pnpm test:db` | Migrations from zero, the backfill of migration 0008 on a database that already holds runs, the seed (twice), the performance pack, and the schema's constraints, on a real Postgres. Needs `TEST_DATABASE_URL`. |
| `pnpm test:api` | Builds the app, runs it with `next start` on a seeded database and drives every data route over HTTP. Needs `TEST_DATABASE_URL`. |
| `pnpm e2e:baseline` | Renders `reference/prototype` and writes the screenshot baselines. Run it before `pnpm e2e`. |
| `pnpm e2e` | Builds the app and compares 18 states and the header on 6 routes, at 3 widths and 2 color schemes, with the baselines. Needs `TEST_DATABASE_URL`, like every app command below. |
| `pnpm e2e:behavior` | Every interaction, on the app. Films each test. |
| `pnpm e2e:behavior:prototype` | The same interaction tests on the prototype. |
| `pnpm e2e:interactions` | Checks the interaction checklist against the films of the last `pnpm e2e:behavior`. |
| `pnpm e2e:allowed` | Writes the evidence for the allowed differences from the prototype, and checks that each mask of the manifest covers its own element and no more. |
| `pnpm axe` | axe on each screen and on every state the tickets added, light and dark, and each screen again at phone width. No rule is exempt anywhere: a serious or critical finding fails. |
| `pnpm e2e:perf` | The measured targets of Review, on one worker: camera sync, scrolling the 200-run pack of `pnpm db:seed:perf`, time to the first frame of a 25 MB clip. Needs `ffmpeg`. |
| `pnpm e2e:ingest` | Episodes sent through the ingest API, seen on Station, Run and Review without a reload. |
| `pnpm e2e:persistence` | Changes made on each screen, seen again after a reload and after a server restart; Review undo; API key rotation. |

`pnpm e2e:behavior` includes three checks that cover every screen at once: `contrast.behavior.spec.ts` (no text under 4.5 to 1 in either theme), `targets.behavior.spec.ts` (every control takes the pointer over at least 24 by 24 px) and `stations.behavior.spec.ts`. The specs of the Run screen start the real `aftershock-runner`; set `AFTERSHOCK_RUNNER_PYTHON` to a Python that has it installed.

`pnpm --filter @aftershock/web load` is not a test with a pass rule: it measures a server you started (see Load below).

The Playwright commands need Chromium once per machine: `pnpm --filter @aftershock/web exec playwright install chromium`. They make up their own throwaway gate password, so they need no `.env.local`. Every command that runs the app makes its own seeded databases through `TEST_DATABASE_URL` and drops them at the end. `apps/web/tests/e2e/README.md` explains the harness and `apps/web/tests/e2e/INTERACTIONS.md` lists every interaction with its test.

CI (`.github/workflows/ci.yml`) runs all of the above on every push to main and on every pull request that changes more than docs (docs-only pull requests run only the `changes` and `static` jobs: typecheck, lint, unit tests and build), splits the Playwright runs into three parallel groups (visual, behavior, state), and uploads the films as `interaction-recordings` and the allowed-difference evidence as `allowed-differences`.

## Database

The app keeps its data in Postgres through Drizzle and `pg`: 16 locally and in CI, 18 on Neon. The app reads `DATABASE_URL`, which on Neon is the pooled connection string. The migrate commands read `DATABASE_URL_UNPOOLED` first and fall back to `DATABASE_URL`; see Migrating a Neon database below.

```
export DATABASE_URL=postgres://<user>@127.0.0.1:5432/aftershock    # any Postgres 16 you can create tables in
pnpm db:migrate    # creates or updates the tables; safe to run again
pnpm db:seed       # loads the prototype account: 40 real runs, 3 example packs, demos, tasks, station; a second run changes nothing
pnpm db:seed:perf  # optional: adds one pack of 200 deterministic runs (model "perf-200"), which the run-list performance test scrolls
```

- `db/schema.ts` is the schema. After changing it, run `pnpm --filter @aftershock/db generate` and commit the new file under `db/migrations/`. `pnpm db:check` fails when the two disagree.
- A migration is written so that it is right when every statement is committed on its own. `pnpm db:migrate` runs the pending files in one transaction, but a migrator that goes over HTTP (drizzle's neon-http one) commits after each statement and gives each a new session. So a migration file holds no temporary table, no `SET`, no lock, and no statement that only works because an earlier one in the file has not been committed yet. A change that needs several steps to be atomic goes into one statement, with CTEs. `pnpm test:db` runs every file statement by statement on separate connections and scans the files for session state.
- A migration that stopped halfway through such a migrator leaves its earlier statements applied and no row in `drizzle.__drizzle_migrations`, so the next `pnpm db:migrate` starts the file from the top. Migrations 0008, 0010 and 0011 are written for that: `IF NOT EXISTS` on what they create, an enum type made in a block that passes over "already exists", each constraint dropped and added in one `ALTER`, `OR REPLACE`, and a backfill that changes nothing the second time. 0008 also sets `confirmed` by trigger on a label with source `human`, so the code deployed before it can write between any two of its statements and after them. `pnpm test:db` stops each of these files behind every statement, with and without writes of the older code, runs it again and compares the end with one transaction. Write a new migration the same way.
- Migrations 0000 to 0007 are not written that way: stopped halfway, they fail on the first `CREATE` that already exists. To finish one, run the statements of the file that did not run, in order, by hand. Then record it, so the migrator does not try the file again: `insert into drizzle.__drizzle_migrations (hash, created_at) values ('<any text>', <"when" of the file in db/migrations/meta/_journal.json>)`.
- The migrator compares only `created_at` with the journal; it never reads the hash. So editing a migration file changes nothing on a database that has already recorded it. A database that took 0008 before it set `confirmed` by trigger has the same tables and rows and no trigger from it.
- The seed reads its data from `apps/web/lib/domain`, the same modules the screens use. It holds no copy of that data.
- Without `DATABASE_URL` the app still starts. `/api/health` reports `"db": "unconfigured"`, every data route answers 503 with the reason in JSON, and the page shows that reason in a card. The same card shows when the database is not migrated, not seeded or does not answer.
- The page is a server component that reads the persisted state through `apps/web/lib/server/repo` and hands it to the client store. `apps/web/lib/store/sync.ts` is the one place that maps store actions to data routes.
- The tests need a real Postgres. Set `TEST_DATABASE_URL` to a connection that may create databases, for example `postgres://<user>@127.0.0.1:5432/postgres`. Each test file creates its own database and drops it. Nothing mocks the database.

### Migrating a Neon database

Neon gives every branch two hosts. The pooled one (`…-pooler…`) is for the app. Migrations go to the direct one, on port 5432 with TLS.

```
export DATABASE_URL_UNPOOLED='<the direct connection string, from the Neon console or `vercel env pull`>'    # never commit it or paste it into a log
pnpm db:migrate    # prints "Migrations are up to date (neon direct host)." and warns when the host is the pooled one
pnpm db:facts      # read-only: server version, btree_gist, the journal against the files of this checkout, triggers, the tables of 0011, digests of the run tables
pnpm db:facts --sql    # prints the same questions as plain SQL, for a console that has no shell
```

- Neither command prints a connection string, a host name or a password. A failure prints the driver's error code (`ETIMEDOUT`, `ENOTFOUND`, `28P01` and so on) with those taken out.
- drizzle skips a migration file by the journal time of the newest row in `drizzle.__drizzle_migrations`, never by its hash. So a file that was rewritten after a database took it (0008, 0010 and 0011 on the shared preview database) is not run there again, and `pnpm db:facts` shows it as `"applied": true, "hashMatches": false`. What such a file gained in the rewrite reaches those databases through a later file: 0012 carries the trigger of 0008.
- Try a migration on a copy first: make a Neon branch from the database, migrate the branch, read `pnpm db:facts`, delete the branch. Never try one on `main`.
- A Vercel preview build also migrates and reports every variable named `PROOF_DATABASE_URL_<label>`. Set one on a single git branch's preview environment to take a disposable Neon branch through the migrations in the build log, then remove it.

### Data API

Browser routes need the gate cookie. `/api/v1/*` takes an API key instead and ignores the cookie. The plain types and the outcome rules live in `apps/web/lib/contract.ts`, which the page imports too. The request schemas (zod) live in `apps/web/lib/server/contract.ts`; the page may only `import type` from `lib/server`, and lint fails on anything else.

| Route | What it does |
| --- | --- |
| `GET /api/bootstrap?today=YYYY-MM-DD` | Everything the client store persists, in the store's own shape. |
| `POST /api/station/actions` | One Station or Run setup action of the store (`task/rename`, `subtask/add`, `crit/edit`, and so on). |
| `GET /api/runs/{id}` | One run with its labels, its Review pro state (`run.review`) and how many edits undo and redo can still apply (`undoDepth`, `redoDepth`). |
| `POST /api/runs/{id}/edits` | One typed Review edit, applied in one transaction and logged with its inverse. The types are listed below. |
| `POST /api/runs/{id}/undo` | Reverts the newest edit of that run. 409 when there is none. |
| `POST /api/runs/{id}/redo` | Applies again the oldest undone edit. A new edit after an undo empties what redo can do. 409 when there is none. |
| `POST /api/runs/{id}/confirm` | Confirms the run's proposed outcome and labels in one call (the edit `confirm_labels`). |
| `GET /api/runs/{id}/overrides` | Every change of the run's outcome made by hand: `{ overrides: [{ from, to, at, by }] }`. |
| `POST /api/review/bulk-outcome` | `{ id, runIds, outcome }`: one outcome for many runs in one transaction, one undo entry per run. `s` and `f` are resolved per run by who drove it. |
| `POST /api/review/bulk` | `{ id, runIds, edit }` with `edit` one of `set_outcome`, `confirm_labels`, `set_quality`, `set_excluded`. The answer names the runs it changed (`changed`), which is what the page's Undo reverts. |
| `POST /api/review/apply-range` | `{ id, sourceRunId, from, to, apply }`: applies the source run's subtask boundaries (scaled to each run's length) or one relabel to the runs of its pack numbered `from` to `to`. |
| `GET /api/review/agreement?pack=` | Per subtask of the task in use: how many labelled runs the detector ended within 0.3 s of the label, and the ids of the suspect runs. A run the detector proposed no boundaries for, as an import whose task the station does not list, is neither counted nor suspect. |
| `GET /api/review/suspects?pack=` | Only the suspect run ids of the answer above. |
| `GET /api/review/counts?pack=` | The filter chip counts per pack: all, autonomous, helped, failed, aborted. |
| `GET /api/review/next-unlabelled?pack=` | The most recent run that is not labelled yet, and how many remain. |
| `GET /api/review/flags?pack=` | The flagged episodes: low movement, jerky motion, outlier length. |
| `GET, POST /api/train/options` | Whether packs take the recovery part of each rescue, and the rescue frame counts by kind. |
| `POST /api/runs` | Saves a finished run into the pack of its model and planner. |
| `POST /api/batch` | A list of the POST requests above, applied in order, each as its own route would. It stops at the first refusal. A leaving page sends its queue here. |
| `POST /api/train/selection` | Ticks or clears training data, a whole source or one episode or run. |
| `GET, POST /api/train/jobs`, `GET /api/train/jobs/{id}` | Lists training jobs, queues one, reads one. |
| `GET /api/stations` | The stations of the company: name, robot, whether a logger has an episode open now and who that logger says drives it (`driver`: `policy`, `human` or null), the arm's state (`idle`, `policy_running`, `needs_help`, `human_driving`), whether it is the Take over target, the number of runs, the task in use, and which one this browser works on. |
| `POST /api/stations` | `{ id, name }`: adds a station with five hardware slots that are not set up, no criteria and one task to rename. 409 when the name is taken. |
| `POST /api/stations/arm` | `{ state }`, with the page's station in the `X-AfterShock-Station` header: the Run screen says what the arm of its station is doing. A page of a station this browser has switched away from is answered 409 `station_changed`, and one that names no station 400. It repeats the report every 5 s while a run is on; 15 s without one and the arm reads as idle. An arm a person starts to drive becomes the Take over target, and an idle arm stops being it; the repeats of a report claim nothing. A report of `human_driving` or `idle` also ends a take-over request that waits. |
| `GET /api/stations/arm` | `{ command }`: what the station list asks of the Run screen of the station this browser works on. The page names its station in the `X-AfterShock-Station` header and is refused as for the report when that is not the station the browser works on, so a Run screen left open on one station never relays another's Take over. `{ kind: "takeover", id }` while a Take over waits and a policy holds the arm, else null. Reading it changes nothing; `id` names the press, and the Run screen tells its runner once per id. The Run screen asks every second while a policy holds the arm. |
| `POST /api/stations/takeover` | `{ station }`: makes that station the company's one Take over target and the station this browser works on, and leaves a take-over request for the Run screen that drives its arm. A press while a request waits keeps that request. A request nobody acts on is dropped after 15 s. 409 with the reason when its arm is idle or a person already drives it. |
| `GET /api/results/stations` | Outcome counts of every model and planner at every station of the company, from saved runs, example model runs left out. The Stations tab of Results pools and splits them. |
| `POST /api/stations/current` | `{ station }`: makes that station the one this browser works on, by an http-only cookie. 404 for a station that is not the company's. |
| `GET /api/account` | Company, stations and the masked API key. |
| `POST /api/account/api-key` | Makes the API key, or rotates it. The answer shows the key once. |
| `GET /api/v1/whoami` | With `Authorization: Bearer <key>`: the key's company and stations. 401 otherwise. |

Every `POST` except the API key takes a client-made `id` (a UUID). Sending the same `id` again changes nothing.

### Review pro

**Labels are proposed until a person confirms them.** The outcome, every subtask segment and the failure marker of a run each carry a source (`auto` or `human`) and are either `proposed` or `confirmed`. An ingested run arrives all proposed. A run saved from the Run screen has a person's outcome and proposed labels. An edit confirms what it touches; `confirm_labels` confirms the rest. A run is **labelled** when its outcome and every label are confirmed (a failure marker counts only while the run is failed). The seeded real session of 40 runs is labelled; the example packs are proposals. Every run in a bootstrap or run answer carries this in `review`:

```ts
review: {
  labelled: boolean;
  outcome: { source: 'auto' | 'human'; state: 'proposed' | 'confirmed' };
  task: { source; state }[];        // one per span of labels.task, same order
  fail?: { source; state };         // missing when the run has no failure row
  detector: string | null;          // 'rules'
  quality: number | null;           // 1 to 5
  excluded: boolean;                // left out of training packs; such a run always has tr: false
  rescues: { start; split; end }[]; // one per 'e' stretch of s: recovery start..split, correction split..end
  events?: { id; kind; frame }[];   // failure events on the timeline, in frame order; missing when the run has none
}
```

**Edit types** of `POST /api/runs/{id}/edits`, beyond the T2 ones: `confirm_labels`; `set_quality { quality: 1..5 | null }`; `set_excluded { excluded }`; `move_split { rescue, frame }` moves where rescue number `rescue` turns from recovery into correction, clamped to the rescue; `set_subtask_segments { segments: [{ label, start, end }] }` replaces the subtask lane and must cover the run with no gap. All of them go through the edit log, so undo and redo cover them.

**Detectors.** A first pass comes from a `LabelDetector` (`apps/web/lib/domain/review.ts`): `{ id, propose(run) -> { outcome?, boundaries, failure? } }`. `DETECTORS` is the registry, keyed by id, and `rules` (the prototype's fixed cuts) is its one entry. Each proposal is stored in `label_proposal` with its detector id, so later edits can be compared with it. Adding a reward model or a remote API is one more entry; Review does not change.

**Agreement.** A detector agrees with a label when the subtask ends within 0.3 s (9 frames at 30 fps) of where the detector ended it. `GET /api/review/agreement` answers `{ detector, toleranceS, runs, agreement: [{ subtask, agree, total }], suspects: [runId] }` over the labelled runs of every pack that is not an example, or of the pack named in `?pack=`. A run is suspect when any boundary differs by more than the tolerance, or exists on one side only.

**Recovery and correction (B16).** Each rescue is stored as a `recovery` drive segment followed by a `correction` one, split at the first subtask boundary inside the rescue; with none inside, the whole rescue is correction. Migration 0008 splits the rescues already stored. The T1 shape (`s`, `labels.drive`) still shows one stretch per rescue.

**Failure events (B6).** Apart from the one failure marker of a failed run, a run of any outcome can hold up to 50 failure events, each a `kind` (`drop`, `wrong_grasp`, `collision`) on a frame. In the segment editor of Review a box under the editor places one at the play-head; each shows as a mark above the lanes (a diamond, a square, a circle) that is dragged or moved with the arrow keys. The edits are `add_failure_event { eventId, kind, frame }`, `move_failure_event { eventId, frame }` and `delete_failure_event { eventId }`; the page makes `eventId`, so the same edit sent twice places one event, and undo and redo bring events back with their ids. An event does not change the outcome, the failure marker or whether the run is labelled. The Failures tab of Results counts them by kind, with a run to open for each kind.

A control loop marks the same events while it records: `log.failure_event(kind)` in `aftershock-logger`, `POST /event {kind}` on the drive server of `aftershock-runner`. They arrive in the end manifest as `failure_events: [{ kind, frame }]` and land on the run's timeline with the ones placed by hand: Review shows, moves, deletes, undoes and counts both the same way, and does not tell them apart. The server refuses an event on a frame the episode does not have, and a manifest with more than 50. `GET /api/v1/runs/{id}` lists the events as Review left them (`events`), and `aftershock export` and the dataset a training job builds write them per episode into `meta/aftershock_episodes.jsonl` as `failure_events`, with frames counted from the start of the exported episode. The Run screen has no button for `POST /event` yet, and the runner detects no failure by itself: an event is what the operator or the control loop says.

**Outcome (B15).** Ingest sets the outcome from what the logger said and who drove. Any change by hand, also through undo, redo or a bulk edit, writes a row to `outcome_override` (`by` is `gate-user` until accounts exist).

**Flagged episodes.** Computed per pack by `flagEpisodes`: a length beyond 1.5 interquartile ranges of the pack's quartiles; movement below a quarter of the pack's median; jerk above the upper fence. Movement and jerk need the optional `quality_stats: { movement_sum, jerk_rms }` of the ingest manifest (`POST /api/v1/episodes/{id}/end`); a run without it is judged on length alone. `aftershock-logger` sends both for every episode it logs or imports (`packages/logger-py/docs/schema.md`).

### API keys

A key is `aftr_` plus 32 random characters. The database stores its SHA-256 hash and its last 4 characters, never the key. Rotating makes the new key and revokes the old one in one transaction.

## Environment variables

| Name | Where | What it is |
| --- | --- | --- |
| `GATE_PASSWORD` | Vercel, and `apps/web/.env.local` for local runs | The password of the gate. Without it nobody can sign in. |
| `DATABASE_URL` | Vercel, and `apps/web/.env.local` or the shell for local runs | The Postgres connection string. It carries a password on Neon, so treat it as a secret. |
| `DATABASE_URL_UNPOOLED` | Vercel, or the shell of whoever migrates a Neon database | Neon's direct connection string, the one whose host has no `-pooler`. Only `pnpm db:migrate`, `pnpm db:facts` and the predeploy step of a Vercel build read it. The running app never does. A secret, like `DATABASE_URL`. |
| `TEST_DATABASE_URL` | The shell or CI, for `pnpm test:db`, `pnpm test:api` and every Playwright command that runs the app | A local Postgres connection that may create and drop databases. |

| `AFTERSHOCK_BLOB_STORE`, `AFTERSHOCK_BLOB_DIR`, `AFTERSHOCK_BLOB_SECRET` | The server, when episodes are uploaded | Where episode files are kept (`fs` or `vercel-blob`), the directory of the fs store, and the secret that signs its URLs (at least 32 characters). |
| `AFTERSHOCK_RUNNER_PYTHON` | The shell or CI, for `pnpm e2e:behavior` and `pnpm axe` | A Python with `aftershock-runner` installed, which the Run screen tests start. |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | The shell of a live proof, a logger or a runner, only against a deployment behind Vercel Deployment Protection | Sent as `x-vercel-protection-bypass` to the app's own origin and to no other. |

`.env.example` lists the names. It never holds a value.

## Deploy (Vercel)

- Root directory: `apps/web`.
- Production branch: `main`.
- Environment variables: `GATE_PASSWORD` and `DATABASE_URL`, set in the Vercel project for Production and Preview.
- An environment that has `DATABASE_URL_UNPOOLED` migrates its database in every build, before `next build` (`apps/web/scripts/predeploy.ts`). A migration that fails, or a database that does not hold what the migrations promise, fails the build, and the deployment before it stays live. An environment without the variable is not migrated by a build: there, run `pnpm db:migrate` after the first deploy and after any change under `db/migrations/`. Run `pnpm db:seed` once.
- On a preview build the same step sends one small object through the Vercel Blob driver (signed PUT, head, GET, a Range read, list, delete) under `selfcheck/build/`, and fails the build when a step fails.
- Framework preset: Next.js. The install and build commands stay at their defaults.

## Ingest: the logger, imports and exports

The Python package in `packages/logger-py` (`aftershock-logger`, command `aftershock`) is the client of the ingest protocol v1. Every route takes `Authorization: Bearer <key>` with a key from My account.

| Route | What it does |
| --- | --- |
| `POST /api/v1/episodes` | Opens an episode by a client-made id. An import (`source: "import"`) is known by its station and `source_ref` (`owner/name@revision#episode`): starting it again answers the episode it already is, with that episode's id and status, and never a second run. Without a task it takes the task the station has in use. A logger episode with a camera the station does not have is refused (422 with `reasons`); an import with other camera names is accepted and the mismatch fails its check. |
| `POST /api/v1/episodes/{id}/driver` | `{ driver: "policy" \| "human" }`: who drives the open episode now. The station list names that driver for 15 seconds after each report, so a logger repeats it every 5 while it logs frames. Answers `{ status }`; an episode that has ended takes no driver. |
| `POST /api/v1/episodes/{id}/uploads` | One signed PUT URL per file (`frames.parquet`, `videos/<camera>.mp4`). A file already stored answers `"stored": true`, which is how an upload resumes. |
| `POST /api/v1/episodes/{id}/end` | Checks the manifest against the stored files and files the episode as a run. The run is cut into subtasks only when its task is one the station lists; otherwise it is one unlabeled segment. A failure marker is first-passed only on a failed run. The `failure_events` of the manifest become the run's failure events. A missing required field refuses it with one sentence per reason. |
| `GET /api/v1/stations/{name}`, `GET /api/v1/stations/{name}/check` | The station's task in use and cameras; the check of its last episode, which the Station Check line shows. |
| `GET /api/v1/packs?station=`, `GET /api/v1/runs/{id}`, `GET /api/v1/runs/{id}/files` | What `aftershock export` reads. File URLs are signed, need no key and answer Range. |

Episode files live behind the `BlobStore` interface (`apps/web/lib/server/blob`). `AFTERSHOCK_BLOB_STORE=fs` keeps them under `AFTERSHOCK_BLOB_DIR` and signs URLs with `AFTERSHOCK_BLOB_SECRET` (at least 32 characters; never commit a value). This is what development, CI and the tests use. `AFTERSHOCK_BLOB_STORE=vercel-blob` is for Vercel. Every preview build sends one object through it on the real store (signed PUT, head, GET, a Range read, list, delete), and `POST /api/v1/store/check` does the same on a running deployment for an API key holder. Whole episodes of real size through it are covered only by the B1 proof of the owner.

`pnpm --filter @aftershock/web live` starts the built app on a fresh seeded database with the fs store and prints one JSON line with its address and an API key. The Python live suite (`pytest -m live`) and the live proofs in `apps/web/tests/live` run against it (`t7-proof.ts` is the one for the driver in the station list and the failure events of a logger); `packages/logger-py/examples/replay_so101.py` replays real SO-101 episodes from the Hugging Face Hub through the Logger. To run the proofs or the logger against a Vercel preview behind Deployment Protection, set `VERCEL_AUTOMATION_BYPASS_SECRET` (name only here; never commit a value): the proofs' browser and API helper and the logger send it as `x-vercel-protection-bypass` to the app's own origin and to no other.

`aftershock.Logger` opens its episode on the server when the first frame is logged, from a thread beside the control loop, and says who drives on every change and every 5 seconds while frames are logged. So a station whose logger records has an open episode for as long as the run lasts, and the station list names its driver. An episode whose logger never ends it (a crash, an episode the encoder dropped) stays open; its station reads "run in progress" for 10 minutes after it began and idle from then on.

In Watch mode, Station, Run and Review ask `/api/watch` every two seconds for runs that arrived. Run simulates nothing in Watch mode and the page saves nothing there: it reads "Waiting for a run" until the logger sends one.

## Health check

`GET /api/health` answers without the gate cookie with `{ "ok": true, "sha": "<commit>", "db": "ok" }`. `sha` is the deployed commit on Vercel and `dev` elsewhere. `db` is `unconfigured` without `DATABASE_URL`, `ok` when the database answers and `down` when it does not. Every other path answers 401 with the gate until you sign in, except `/api/v1/*`, which checks an API key.

## Secrets

Do not put secrets in this repository. The prototype password gate is backed by a Vercel environment variable named `GATE_PASSWORD`. That value must never be committed, logged, or written into docs or pull requests. The same holds for `DATABASE_URL` and for API keys, which the app shows once and stores only as a hash.

## Review: player, keys, charts and links

- **Player.** One state machine (`apps/web/lib/domain/player.ts`: paused, playing, seeking) drives both cameras. The top camera is the clock, read frame by frame with `requestVideoFrameCallback`; the corner camera is held to it. Speeds are 0.5x, 1x and 2x. The frame number shows next to the time.
- **Keys.** `apps/web/lib/domain/shortcuts.ts` is the one table. The key handler looks keys up in it and the sheet behind `?` lists it. No key fires in a text field, in an open menu or under the sheet.

| Key | Does |
| --- | --- |
| Space | Play or pause |
| ← → | One frame back or forward |
| Shift ← → | One second back or forward |
| J K L | Slower, pause, faster |
| [ ] | Previous or next segment boundary |
| N P | Next or previous run |
| S F E | Mark Success, mark Fail, open or close the segment editor |
| Ctrl or Cmd Z, with Shift | Undo, redo |
| C | Confirm the proposed outcome and labels of the open run |
| 1 to 5, 0 | Quality of the open run; 0 clears it |
| U | Next unlabelled run |
| X | Add the open run to the selection, or take it out |
| ? | The shortcut sheet |

- **Charts.** A run with stored files shows joint state and, for one joint, the action sent to the robot over the action the policy proposed. The browser reads `frames.parquet` from its signed URL with `hyparquet`, which loads when the first such run opens. A file of up to 512 KB is one ranged request; a longer one is read footer first and then by column.
- **Links.** `#review/<run id>?t=12.4` opens that run at that time. The address follows the run you pick and the frame you pause on. An unknown run id opens Review as usual.
- **List.** Only the rows near the view are in the page (`apps/web/lib/domain/window.ts`), 30 rows either side.
- **Theme.** The header button goes System, Light, Dark. The choice is kept in this browser (`localStorage` key `as_theme`) and set as `html[data-theme]`; System sets no attribute and follows the device.

## Review: labeling

- **Proposed and confirmed.** A label the first pass or the logger made is a proposal: hatched on the subtask lane, tagged "proposed" in the control row and in the editor, and said so in tooltips and to screen readers. Moving a boundary or picking a name makes that label a person's. **Confirm** or `C` confirms the rest. Undo brings proposals back.
- **Where Review opens.** On the most recent run that is not labelled yet, in the packs that are not examples. With none it opens as before, on the first failed run of the first pack. **Next unlabelled** or `U` goes to the next one of the open pack, newest first, and the button is there only while one is left.
- **Four outcomes (B15).** The chips are All, Autonomous, Helped and Failed with the counts of `GET /api/review/counts`, then Suspect and Flagged. Success and Fail stay the two buttons: Success on a run a human drove part of is "completed with help", shown as a green dot with an orange ring and a "with help" tag. An aborted run has the muted dot, an "aborted" tag and neither button pressed. Every change by hand is listed in the details drawer with who and when.
- **Picking runs.** Click opens a run. Ctrl or Cmd-click adds or removes one, Shift-click takes every row from the last one picked, `X` takes the open run, and Shift with the up or down arrow grows the selection from a focused row. Escape clears it. The bar under the chips then offers Success, Fail, Confirm, Exclude or Include, quality 1 to 5, and the two range actions below. Each action is one request; its **Undo** reverts exactly the runs it changed.
- **Apply to all runs in range.** With runs picked, "Boundaries of #n to #a to #b" gives every run numbered a to b the open run's subtask boundaries, scaled to its length; "Name to range" gives them the name of one of its segments.
- **Suspect and agreement (B7).** Suspect lists the labelled runs where a boundary is more than 0.3 s from where the rules put it. The Rules card on Run shows, per subtask, how many labelled runs the rules ended within 0.3 s of the label, from `GET /api/review/agreement`.
- **Quality and exclusion (B3).** `1` to `5` rate the open run, `0` clears it; the details drawer has the same five buttons and "Exclude from packs". Flagged lists the episodes with low movement, jerky motion or an outlier length, each with why and an Exclude button. An excluded run is in no training pack and Train stops counting it.
- **Recovery and correction (B16).** A rescue with a recovery part has a thin line in the drive lane where correction starts, and its tooltip names the part under the pointer. In the editor a box lists Recovery and Correction of each rescue; the split handle on the drive lane drags, and moves with the arrow keys (a second at a time with Shift).
- **First-pass cuts.** `firstPassCuts` (`apps/web/lib/domain/labels.ts`) reads the prototype's four-subtask curve at even steps, so a task with any number of subtasks is cut end to end and four subtasks get exactly 22, 42 and 66 percent.
- **Saved.** The control row says "Saving…" while a change is on its way and "Saved" once the server has it. The same words go to the live region.
- **Phones.** Below 760 px the chip row starts with **Select**. With it on, a tap on a run picks it instead of opening it, and the bar under the chips sets the outcome, the quality (1 to 5) or the exclusion of the picked runs. The details drawer is not shown on a phone, as in the prototype, so quality is set through Select there.
- **Announcements.** The live region of Review is a log: each message is added as its own element and only additions are announced, so "Saved" queues behind "Undo" or "Quality 4 of 5" instead of replacing it.


## Train and Run with a runner

Training and driving happen on your own machine, in `aftershock-runner` (`packages/runner-py`). AfterShock rents nothing.

**Train.** Pressing Train puts a job in a queue (`POST /api/train/jobs`). `aftershock-runner train` on the machine that will train asks for jobs, downloads the picked runs, builds the dataset, trains and reports. The Train screen follows the job on a card under the green notice:

| The card says | When |
| --- | --- |
| Cannot start | No picked run has stored files, or the model to start from has no checkpoint. The sentence says which. |
| Waiting for a runner | No runner has asked for work in the last 45 seconds. The card gives the command that starts one. |
| Queued, Starting | A runner is connected, or has taken the job and not reported yet. |
| Preparing data | The runner builds the dataset. The card gives the episode and frame counts it built and held out. |
| Training | Step, loss, time left and the loss curve. |
| Done | Where the checkpoint is, the validation number, and which demo and recovery packs built the model. |
| Failed, Cancelled | The reason and the last 50 log lines. No model is left. Queue again starts it over. |

A job whose runner stops reporting for 2 minutes goes back to the queue and its card says re-queued. A model that fails or is cancelled disappears from Start from, Run and Results, and comes back when the job is queued again.

**Before Train.** The row "Estimate and options" under the output row opens to the server's estimate (`POST /api/train/estimate`). Each number carries its reason. A number nobody measured is a sentence, never a number: training time is known only after a job with the same backend, model family, method and batch size has finished. The same row holds steps, batch size, the share of demos held out for validation, the seconds to drop before each takeover, the weight of rescue frames, whether recovery segments are included, and whether corrections flagged for a jump are left out. The estimate counts the frames these options leave, the way the runner builds the dataset.

**Run.** In Drive mode the camera panel has a runner button. It links this browser to `aftershock-runner drive` on the same machine: the address and the session token the runner prints are kept in this browser's `localStorage` and are sent to the runner only. The link is kept for the station it was made on and used on that station's pages only; the screen refuses a runner that says it drives another station, and every command names the page's station, so the runner of another station refuses it too. A link kept before links named their station is not used until it is made again. Linked, the screen shows the runner's camera and drives it: Run, Pause, Take over, Hand back, Stop, then Success, Fail or Aborted. Take over first moves the leader arm to the follower; the screen shows the joint error on its way down to 2 degrees. A takeover whose first command is further from the arm than the jump threshold (set in the same dialog) is flagged, and flagged corrections are left out of training by default. Keys: Space pauses and resumes, Tab takes over while paused and hands back while you drive, Esc stops, and Enter then saves the outcome that has the focus. Shift+Tab is never taken.

The runner's logger uploads each saved run, and the screen says where the upload is, including the server's reason when it refuses one. Without a runner linked, the Run screen is the built-in demo it was.

**Replay.** `aftershock-runner drive --replay <dataset>` plays a recording back as if it were the robot. Its runs are marked REPLAY on the picture, in Review and in Results. A replayed run's outcome is whatever a person marked; it is not the model's performance.

**Subtasks of a run the runner drives.** This is the protocol, with a replay or a script as its source. The runner records which subtask each frame is on, `/status` carries the current one, the Run screen shows it, and the saved run opens in Review cut where the subtask changes, each cut a proposal. Two things can say the subtask today: a replayed recording that has its own subtask column, and a scripted plan given to the runner as `--plan "<planner name>=<file>"`, which a run started with that planner follows frame by frame (`packages/runner-py/README.md`). No planner runs in the runner: the Rules script and the LLM planners of the Planner panel are not executed by it, a lerobot checkpoint says no subtask, and none of this was run on a robot. A run with neither source is cut by the server's own rules, as before.

**Not run.** The pi0.5 path through openpi and the SO-101 hardware adapter have never been executed; see `packages/runner-py/README.md`.

## Stations

A company can have more than one station (SPEC B12). The AfterShock menu at the top left lists them, each with what the server can see of it and its number of runs: idle, or, while a logger has an episode open, who that logger says drives ("policy running" or "human driving"). A logger that does not say who drives, as one from before this report existed or any other client of the ingest API, reads "run in progress". Picking one loads the page for it; "+ New station" adds one.

The list also says what each arm is doing when a Run screen drives it with `aftershock-runner drive`: policy running, needs help (the policy is paused and waits for a person) or human driving (from the moment a takeover starts). The Run screen that holds the runner link reports this, and its report wins over the logger's; a station whose Run screen is closed reads as idle after 15 seconds. A station whose arm a policy holds has a Take over button in the list, in every browser of the company. Pressing it tells the runner of that station to hand the arm to a person, makes the station the company's one Take over target and opens its Run screen. The runner link never leaves the browser it was typed into, so the command travels through AfterShock: the press is stored on the station, the Run screen that holds the link reads it within a second and sends the runner its `POST /takeover`, and that screen says the takeover came from the list. The runner then moves the leader arm to the follower as for any takeover, and both browsers show a person driving. One press is one takeover: a second press while the first waits changes nothing, and the request is gone once a person drives, the arm is idle, or 15 seconds passed with no Run screen to act on it. A station a person starts to drive becomes the target, and stays it until its arm is idle or another station is taken over. A logger alone names the driver and gives a station no Take over button, because no browser holds a link to that arm. The logger inside `aftershock-runner drive` leaves the report to the Run screen and says nothing itself.

What this was run against: `aftershock-runner drive --replay`, a recording played back, from two browsers (`stations-arm.behavior.spec.ts`). It was not run on a robot. It needs the Run screen that holds the runner link to be open; with it closed the arm reads as idle and the list offers no Take over. The person who presses Take over in another browser does not get the leader arm by pressing: the runner hands control to whoever is at the leader arm.

Results stays the current station's screen. Its Stations tab takes the model and planner of the selected model run and shows it for every station of the company: all stations together, then each on its own, every rate with its count and range. A station pools all of its batches of that model and planner. Example model runs are not counted. The pooled range assumes the stations are one setup, and the tab says so. A station name is what a logger passes as `Logger(station=...)`: 1 to 40 letters, digits, dots, dashes or underscores.

- Tasks, subtasks, criteria, hardware, planner setup, model runs, runs and demos belong to a station. Models, training jobs, runners and the API key belong to the company.
- The choice is kept in an http-only cookie, `as_station`. It is a choice, not a credential: the server takes it only when it names a station of the company, and falls back to the first station otherwise.
- A new station has nothing yet and says so on every screen: its cameras read "not set up", its status reads "no run or logger episode yet", Review and Results say where runs come from, and Train has nothing to pick.
- Not built: a runner that takes the Take over command from AfterShock by itself, with no Run screen open, and camera pictures of another station's arm in the browser that pressed Take over.

## Dark mode, contrast and target size

- Text is at least 4.5 to 1 on every screen in both themes. Four things differ from the prototype for that, each listed in `apps/web/tests/e2e/allowed-differences.ts`: muted text (`--ink-3`), green text in light (`--ok`), the label of a filled button in dark (`--on-accent`), and the Policy and Human pills over the camera (black text). Warning lines on the training cards use `--warn-ink`.
- The prototype's graphics keep their colors: the lanes, the subtask squares, the run bars and the borders. Some of them are under 3 to 1 against the panel (computed from the token values: the rescue orange is 2.35 to 1 on white, the lightest subtask purple 1.59 to 1 on white, the darkest 1.17 to 1 on the dark panel, a border 1.25 to 1). Each of these also has a text form: a tooltip, a name beside the square, an accessible name.
- Every control takes the pointer over at least 24 by 24 px. Controls the prototype draws smaller keep their look; the area around their middle takes the pointer. The lane segments and the play-head strip of the Review timeline are left at the prototype's heights and have keyboard paths.

## Load

`pnpm --filter @aftershock/web load` measures a server you started, with `LOAD_URL` and `LOAD_GATE_PASSWORD` set. It signs in, makes a new API key (which revokes the one before), reads the page and the data routes from many loops at once, edits runs and sends whole episodes, then prints requests per second and the 50th, 95th and 99th percentile for each. Use a database nobody else uses. `LOAD_SECONDS` sets the time per scenario and `LOAD_SCALE` multiplies every concurrency.

## Security

`SECURITY.md` holds the threat notes: what protects the gate, the API keys, uploads, the runner and the rows of one company from another, what was fixed in the review, and what is still open.

## License

MIT. See `LICENSE`.
