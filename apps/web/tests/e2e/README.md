# Test harness

The baseline is the prototype itself. `reference/prototype/index.html` is rendered in the same browser, and the app is compared against those pictures. Baselines land in `tests/e2e/__baselines__/`, which is gitignored. Never commit or edit them.

## Commands (from the repo root)

| Command | What it does |
| --- | --- |
| `pnpm e2e:baseline` | Renders the prototype and writes every baseline. Run it first. |
| `pnpm e2e` | Builds the app, renders it, compares with the pass rule of SPEC D.2. |
| `pnpm e2e:exact` | Same comparison with zero tolerance. A failure prints how many pixels differ. |
| `pnpm e2e:behavior` | Every interaction on the app: `shell.spec.ts` and every `*.behavior.spec.ts`. Films each test. `run-runner.behavior.spec.ts` starts the real `aftershock-runner drive --replay`, and `logger-live.behavior.spec.ts` a control loop that logs through the real `aftershock.Logger` (`tests/live/logger-session.py`): set `AFTERSHOCK_RUNNER_PYTHON` to a python that has `aftershock-runner` installed, which brings the logger with it. |
| `pnpm e2e:behavior:prototype` | The same specs on the prototype. Tests that cannot hold there skip with their reason. |
| `pnpm e2e:interactions` | Checks `INTERACTIONS.md` against the films of the last `pnpm e2e:behavior`. |
| `pnpm e2e:allowed` | Writes the header clip, the wordmark's accessible name and the page title of both targets, and a picture of every manifest entry on each. On the app it also checks every mask against its element. |
| `pnpm e2e:perf` | `*.perf.spec.ts`, app only, one worker: camera sync, scrolling the 200-run pack that `pnpm db:seed:perf` adds, first frame of a 25 MB clip. Writes the numbers to `test-results-allowed/t4/`, which `pnpm e2e:allowed` empties, so run it after. Needs `ffmpeg`. |
| `pnpm axe` | axe on each screen, light and dark. |
| `pnpm e2e:persistence` | `*.persistence.spec.ts`, app only. `data.` has the changes seen again after a reload and after a server restart on the same database, Review undo and API key rotation. `sync.` has the places the page and the database once disagreed: runs with no marker or no frames, subtask renames, a reload with changes still queued, a server that is down. |

Run one state or one screen with `--grep`:

```
pnpm e2e --grep "station drive @1920 light"
pnpm e2e --grep "@station"
pnpm e2e --grep "@review.*@390|@390.*@review"
```

Every test is titled `<state> @<width> <scheme>` and tagged with its screen (`@station`, `@run`, `@review`, `@train`, `@results`, `@account`, `@gate`, `@header`).

## How it works

- `states.ts` is the one table of states. Each driver reaches its state with URLs and selectors that exist on both the prototype and the app, so the app must keep the prototype's ids, classes and `data-` attributes.
- `E2E_TARGET` picks what is rendered. `prototype` starts `prototype-server.mjs`, a static server over `reference/prototype`. `app` runs `next build` once and then `next start` with a throwaway `GATE_PASSWORD` made up in the test process.
- The app needs Postgres. Set `TEST_DATABASE_URL` to a connection that may create databases. `global-setup.ts` makes one template database with `pnpm db:migrate` and `pnpm db:seed`. Each worker copies the template, starts its own `next start` on its copy (ports from base + 10), and puts every table back to the seed before each test (`database.ts`, `app-server.ts`). The run drops all of them at the end. Nothing mocks the database.
- A test fails when the server refuses a request its page made, and it waits for every change to be saved before it ends. So each behavior test also checks that the page and the server agree.
- `<html data-sync>` is `saving` while a change waits for the server and `saved` after. `saved(page)` waits on it; call it before a reload.
- A change the server cannot be reached for stays queued and is sent again after 0.5 s, 1 s, 2 s and so on up to 15 s, on the page's own clock. With the clock stopped, `advance(page, ms)` fires the next try. Only an answer that refuses a change reloads the page.
- A page that goes away sends what is still queued to `POST /api/batch` in one request that outlives it. The page that loads next may be rendered before that request is applied, so a test that reloads without `saved(page)` looks at the database with `appServer.query` first.
- `appServer.query(sql)` runs SQL on the worker's database. `appServer.stop()` and `appServer.start()` take the server away and bring it back; put `start()` in a `finally`, because the worker's other tests need it.
- Every page gets a clock stopped at a fixed instant and a seeded `Math.random`. A driver moves time with `advance(page, ms)`. The instant is on a day no seeded pack ran on, because a pack that ran on the viewer's day reads "Today".
- Only `video` elements and the live run clock `#lclock` are masked, plus what `allowed-differences.ts` lists. The video mask covers the whole video box, so overlays drawn on top of a video are not compared.
- A missing baseline fails. An app run never writes baselines.
- The clock is installed one hour before the fixed instant and then paused at it. Installing it at the instant itself fails at random with "Cannot fast-forward to the past", because the installed clock runs until it is paused.

## Films and evidence

- Each behavior test is filmed into `test-results-recordings/<target>/<spec file>--<describe and test title>.webm`. The directory is gitignored. CI uploads the app's films as the artifact `interaction-recordings` on every run.
- `INTERACTIONS.md` maps every interaction of SPEC A.2 to A.7 to its test and its film. When you add, rename or remove a behavior test, update it; `pnpm e2e:interactions` fails otherwise.
- `pnpm e2e:allowed` writes `test-results-allowed/`: for the prototype (`before-`) and the app (`after-`), the header at 1920 light and a text file with the wordmark's entry in the accessibility tree and `document.title`. These are the only two differences SPEC A.10 allows T1. CI uploads the directory as `allowed-differences`.
- `pnpm axe` fails on every serious or critical rule except `color-contrast`, which comes from the prototype palette and is recorded on the test as a `prototype palette` annotation. Review is the exception to the exception: nothing is exempt there, in the plain state, with the editor and drawer open, with the pack menu open, under the shortcut sheet, and in the labeling states (a proposed run in the editor, a selection after a bulk action, a run completed with help that is rated and excluded, an empty filter, the flagged list).

## Matching the prototype to the pixel

- Keep the element structure, ids and class names of the prototype markup.
- Write each run of text as one string, for example ``{`Run ${n} · ${name}`}``. JSX like `Run {n} · {name}` makes several text nodes, and the browser shapes them a few pixels differently.
- Whitespace between inline elements is layout. Where the prototype has a space or none between two tags, do the same.

## Differences from the prototype made on purpose

From ticket T4 on, a SPEC section B improvement may change a pictured state. `allowed-differences.ts` is the one list of such changes, and `differences.ts` applies it to every picture of `visual.spec.ts`. Nothing else may alter a page before it is compared.

- A **token** entry names tokens whose value the app changed. The prototype is rendered with the app's value of each, read from `styles/tokens.css`, so the palette change is compared like for like and everything else still has to match.
- A **mask** entry names one element of the app by its id and a `box` function that finds its place from elements both targets have. An element that only shows for data the pictured states do not hold (a proposed label, a run completed with help, a selection) needs no entry. The same opaque box is drawn on both targets. `pnpm e2e:allowed` fails when a box is not exactly its element's box, or when it masks anything while the element is not shown.
- Every entry names its SPEC B item, a one-line reason, and the behavior test that proves the changed region.

`tests/unit/allowed-differences.test.ts` fails when the spec, the drivers or the harness alter a page any other way, when the app's palette differs from the prototype's in a token the manifest does not name, and when an entry lacks a B item or a test that exists. The pass rule (`maxDiffPixelRatio` 0.002, `threshold` 0.1) is unchanged.

To add an entry: make the change, add the entry with its B item, write the behavior test it names, then run `pnpm test`, `pnpm e2e:baseline`, `pnpm e2e` and `pnpm e2e:allowed`. A token value is changed in `scripts/port-css.mjs` (`CHANGED_TOKENS`), which writes `styles/tokens.css`; then `pnpm gen:gate`.
