# Security notes

**Reporting a vulnerability:** use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"). Please do not open a public issue for it.

Written for ticket T7 on 2026-11-13, from a read of the code and from tests that run against `next start` and a real Postgres. Each line says what protects an asset, what the review changed, and what is still open. "Tested" names the test that holds the claim; a claim without one is from reading the code.

## What there is to protect

| Asset | Where it lives |
| --- | --- |
| The gate password | The `GATE_PASSWORD` environment variable. Never in the repository, the database or a cookie. |
| The session of a signed-in browser | The cookie `as_gate`. |
| API keys | Shown once by `POST /api/account/api-key`. The database holds a SHA-256 hash and the last four characters. |
| Episode files (camera video, joint data) | The file store: Vercel Blob in production, a directory with the `fs` store. |
| A company's runs, labels, models and jobs | Postgres. |
| A robot arm | The user's machine, behind `aftershock-runner drive` on 127.0.0.1. |
| The Vercel bypass secret of a preview | `VERCEL_AUTOMATION_BYPASS_SECRET`, in the shell of a proof, a logger or a runner. |

## Who is trusted

Everyone who knows the gate password is one user of one company: there are no accounts yet. Everyone who holds the API key can write episodes and act as a runner for that company. The review assumes an attacker who has neither, an attacker who holds the key of another company, and a web page the user visits while signed in.

## The gate

- Every path answers 401 with the gate page until the cookie is right, except `/api/health` (which says only whether the database answers), `/api/v1/*` (which checks an API key or a signed URL itself) and `/__login`. `proxy.ts` is the one place that decides this.
- The cookie is `HMAC-SHA256(password, fixed label)` in hex, http-only, `SameSite=Lax`, `Secure` on https, 30 days. The password never leaves the server. Both the password and the cookie are compared in constant time. Tested: `tests/unit/gate.test.ts`, `tests/api/security.test.ts`.
- Cross-site requests: `SameSite=Lax` keeps the cookie off cross-site POSTs, and every route that changes data is a POST with a JSON body. No GET changes what a user made.
- Fixed in this review: every answer, the gate page included, now carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'` and `Referrer-Policy: no-referrer`. Tested: `tests/api/security.test.ts`.

Open:

- **No limit on password guesses.** `/__login` answers as fast as it can; the load test measured about 1,200 gate answers a second on a four-core machine. The proxy keeps no state, so a limit belongs in front of it: a Vercel Firewall rate rule on `POST /__login`, and a long random password.
- **One session for everybody, valid until the password changes.** The cookie value is the same for every browser and there is no sign-out. A stolen cookie works until `GATE_PASSWORD` is changed. Accounts and per-session tokens are the fix; they are outside T7.
- **No Content-Security-Policy for scripts.** The page has one inline script (the theme, before first paint) and Next.js adds its own, so a script policy needs nonces. React escapes everything the app renders and nothing builds HTML from data, so there is no known injection to stop; the policy would be a second line.

## API keys

- A key is `aftr_` plus 192 random bits. Only its hash is stored, it is looked up by that hash and compared in constant time, a company has one active key, and rotating revokes the old one in the same transaction. Tested: `tests/api/api.test.ts` (API keys), `tests/e2e/data.persistence.spec.ts`.
- A key is sent only as `Authorization: Bearer`. The logger and the runner never send it to the file store: signed URLs go through a second HTTP client that has no key. From reading `packages/logger-py/src/aftershock/client.py`; no test pins it.
- The key page shows a key once. The server logs no request headers and no bodies.

Open:

- **One key per company, with every right.** A key that can log episodes can also claim training jobs and read every run's files. Scoped keys (logger only, runner only) and a key per station would limit what a leaked key gives.
- **No expiry and no last-used time.** A key works until it is rotated.

## Uploads and files

- A file is uploaded and read through a signed URL. The `fs` store signs the operation, the key, the expiry, the size, the SHA-256 and the content type with HMAC-SHA256; the Vercel store uses Vercel Blob's own signed URLs. Upload URLs live 1 hour.
- The `fs` store streams an upload to a temporary file, stops as soon as it is longer than signed for, and moves it into place only when size and hash match. A key may only have path parts that start with a letter, digit, dash or underscore, so `..`, an absolute path and the temporary directory cannot be named. Tested: `tests/api/ingest.test.ts`.
- Files are served with a content type from a fixed table (`video/mp4`, parquet, otherwise `application/octet-stream`) and now with `nosniff`, so an uploaded file is never run as a page.
- An episode can only be given files by the company that opened it, and a file list is only handed to the company that owns the run. Tested: `tests/api/tenant.test.ts`.

Open:

- **No storage quota.** A key holder can upload 32 files of up to 20 GB for each episode, without limit on episodes. A quota per company belongs with accounts.
- **A signed read URL is a bearer credential for its lifetime.** Whoever gets one can read that file until it expires. `Referrer-Policy: no-referrer` (fixed here) keeps it out of Referer; it still appears in the browser's own history of media requests.
- **The Vercel Blob store is checked with one small object per preview build** (signed PUT, head, signed GET whole and by Range, list, delete, on the private store). Nothing checks that the store refuses an unsigned read; that is the store's `private` access setting, which this code only relies on.
- **Request bodies of the data routes have no size limit of their own.** Vercel caps a function body; a self-hosted `next start` does not.

## The runner

Training (`aftershock-runner train`) only calls out: it registers, claims a job, reads the dataset listing, downloads files by signed URL and posts events, all with the API key.

- A job is leased to one claim. Events carry the claim id and a sequence number; an event from a lapsed claim or a replayed sequence changes nothing. A runner of one company is never handed another company's job and cannot post to it. Tested: `tests/api/train-queue.test.ts`, `tests/api/tenant.test.ts`.
- The runner runs `lerobot-train` or openpi as a child process with arguments it builds itself from the job's numbers and names; no call uses a shell, so a job cannot pass a shell string. From reading `packages/runner-py/src/aftershock_runner/backends`.

Driving (`aftershock-runner drive`) listens on 127.0.0.1:8642 and moves an arm.

- Every call needs the session token the runner prints at start, a new random one each start unless `--token` sets it. Calls from a page are answered for the one `--origin` address only, with the private-network preflight. The address and the token are kept in the browser's `localStorage` and are sent to the runner only. Tested: `packages/runner-py/tests/test_drive_http.py`, `tests/e2e/run-runner.behavior.spec.ts`.
- Fixed in this review: when the runner stops answering, the Run screen now keeps the run on screen through four lost polls and then says the runner stopped answering, with Run disabled. Before, one lost poll put the built-in demo on the screen while a robot could still be moving. Tested: `tests/e2e/run-runner.behavior.spec.ts`.

Open:

- **The video stream takes the token in its address** (`?token=`), because an `<img>` cannot send a header. It can end up in the runner's own request log on that machine.
- **A script running in the AfterShock page could read the runner token from `localStorage`** and drive the arm. There is no known way to run one (see the gate section); a separate confirmation on the runner for the first command of a session would remove the dependency.
- **The checkpoint a job reports is a path on the runner's machine.** The server stores the string and shows it; it is never opened by the server.
- **`drive` on a real SO-101 and the openpi backend have never run.** Their safety has not been observed, only read.

## One company's rows and another's

- Every browser route works on the first company and on the station the browser picked. The station cookie `as_station` is checked against that company on every request; a value that names another company's station is ignored. Every key route works on the company of the key.
- Tested in `tests/api/tenant.test.ts` with a second company that has its own key, station, run, open episode and training job: with the first company's key and with the first company's session, reading, editing, ending, uploading to, claiming and reporting on the second company's rows each answer 404 or 4xx, and the rows are unchanged afterwards. `tests/api/stations.test.ts` does the same between two stations of one company.

Open:

- **The browser side has one company.** `findScope` takes the oldest company. Until sign-in exists, a deployment serves one company through the gate, and a second company exists only through its API key.
- **Previews share one database** (the team's rule). A preview of unreviewed code can read and write the same rows as every other preview. Migration 0012 exists so that older previews keep working on it; the shared database should hold nothing that is not test data.

## The bypass secret of a protected preview

- `VERCEL_AUTOMATION_BYPASS_SECRET` is read from the environment only. The live proofs, the logger client and the runner's job client send it as `x-vercel-protection-bypass` to the app's own origin and to no other: not to a storage host, not to the runner on 127.0.0.1. Unset, nothing is sent. The proofs' transcripts replace its value. Tested: `tests/unit/bypass.test.ts`, `tests/e2e/bypass.spec.ts`, `packages/logger-py/tests/test_bypass.py`, `packages/runner-py/tests/test_bypass.py`.

## Database

- Every query is built by Drizzle with bound values, or by `sql` templates that bind theirs. The SQL text written by hand holds table and column names only, never a value from a request. From reading `apps/web/lib/server/repo`.
- The schema refuses rows the code should never write: overlapping segments, a marker outside its run, a human label that is not confirmed, a job that failed without a reason. Tested: `tests/db/migrations.test.ts`.
