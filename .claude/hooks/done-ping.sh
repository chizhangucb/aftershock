#!/usr/bin/env bash
# done-ping.sh: completion ping for Claude Code on the web (cloud) sessions.
#
# Registered in .claude/settings.json for Stop, StopFailure and Notification.
# Usage (from settings): bash "$CLAUDE_PROJECT_DIR/.claude/hooks/done-ping.sh" <EventName>
#
# - Does nothing unless CLAUDE_CODE_REMOTE=true (or CLAUDE_DONE_FORCE=1 for local tests).
# - Does nothing unless callback config exists. Values come from the file
#   ${CLAUDE_DONE_ENV_FILE:-/tmp/claude-done.env} (KEY='value' lines, written by the session at start per
#   the launcher's prompt preamble) and/or env vars; env wins. Needed: CLAUDE_DONE_URL, CLAUDE_DONE_SECRET,
#   CLAUDE_DONE_RUN_TAG (+ optional CLAUDE_DONE_AUTH / _TITLE / _REPO). URL/AUTH/SECRET can live in the
#   cloud environment's env vars, so the file only carries run_tag/title/repo.
# - Stop        -> done (or failed / needs_input / stuck if the final message ends with "STATUS: <x>").
#                  No STATUS line -> done with a "(no explicit STATUS line)" caveat, or failed if the end of
#                  the message plainly says the task could not be completed (conservative first-person match).
# - StopFailure -> failed (API error ended the turn)
# - Notification permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input -> needs_input
# - Notification idle_prompt -> needs_input ONLY if nothing was sent yet for this session.
# - Dedupe per status, mirroring the receiving routine: each status is sent at most once per session, and
#   stuck is never sent after done/failed. Different statuses all go out (needs_input then done = 2 pings).
#   State in ${CLAUDE_DONE_STATE_FILE:-/tmp/claude-done.state} (shared with the prompt backup).
# - Never blocks: always exits 0, prints nothing on stdout, never prints secrets.
# No secrets live in this file.
EVENT="${1:-}"
# Read stdin without hanging: some events (observed: StopFailure, CLI 2.1.290) never close stdin.
INPUT=""
IFS= read -r -d '' -t 3 INPUT || true
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && [ "${CLAUDE_DONE_FORCE:-}" != "1" ]; then exit 0; fi
command -v python3 >/dev/null 2>&1 || exit 0
export DONE_PING_EVENT="$EVENT" DONE_PING_INPUT="$INPUT"
timeout 25 python3 - <<'PY' >/dev/null 2>&1 || true
import fcntl, json, os, re, shlex, subprocess, time, urllib.request, urllib.error

ENV_FILE = os.environ.get("CLAUDE_DONE_ENV_FILE", "/tmp/claude-done.env")
STATE_FILE = os.environ.get("CLAUDE_DONE_STATE_FILE", "/tmp/claude-done.state")
LOG_FILE = os.environ.get("CLAUDE_DONE_LOG_FILE", "/tmp/claude-done.log")
TERMINAL = ("done", "failed")

def log(msg):
    try:
        with open(LOG_FILE, "a") as f:
            f.write(time.strftime("%Y-%m-%dT%H:%M:%S%z") + " hook " + msg + "\n")
    except Exception:
        pass

cfg = {}
try:
    with open(ENV_FILE) as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            if k.startswith("export "):
                k = k[7:].strip()
            try:
                parts = shlex.split(v)
                v = parts[0] if parts else ""
            except ValueError:
                v = v.strip().strip("'\"")
            cfg[k] = v
except FileNotFoundError:
    pass
except Exception as e:
    log(f"config read error {type(e).__name__}")
for k in ("CLAUDE_DONE_URL", "CLAUDE_DONE_AUTH", "CLAUDE_DONE_SECRET", "CLAUDE_DONE_RUN_TAG",
          "CLAUDE_DONE_TITLE", "CLAUDE_DONE_REPO", "CLAUDE_DONE_DISABLE_HOOK"):
    if os.environ.get(k):
        cfg[k] = os.environ[k]

url, auth, secret, run_tag = (cfg.get(k, "") for k in
    ("CLAUDE_DONE_URL", "CLAUDE_DONE_AUTH", "CLAUDE_DONE_SECRET", "CLAUDE_DONE_RUN_TAG"))
if not run_tag:
    raise SystemExit(0)  # not a launcher-tagged run -> do nothing
if not (url and secret):
    log("run_tag set but CLAUDE_DONE_URL/SECRET missing (file and env); skip")
    raise SystemExit(0)
if cfg.get("CLAUDE_DONE_DISABLE_HOOK") == "1":
    log("disabled by config")
    raise SystemExit(0)
if auth.lower().startswith("authorization:"):
    auth = auth.split(":", 1)[1].strip()

event = os.environ.get("DONE_PING_EVENT", "")
try:
    data = json.loads(os.environ.get("DONE_PING_INPUT") or "{}")
except Exception:
    data = {}
event = data.get("hook_event_name") or event

# Agent identity in a subagent context: only the main thread matters.
if data.get("agent_id"):
    raise SystemExit(0)

def read_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except Exception:
        return {}

state = read_state()
sent = state.get("sent", [])  # statuses already sent (by the hook or the prompt backup)
msg = data.get("last_assistant_message") or ""
caveat = ""

STATUS_RE = re.compile(r"STATUS:[\s*`_]*(done|failed|needs_input|stuck)\b", re.I)
# Conservative "could not complete" detector, only used when there is no STATUS line. First person,
# near the end of the message, about completing/finishing the task itself.
FAIL_RE = re.compile(
    r"\b(?:I|we)\s+(?:was|were|am|are)\s+(?:unable|not\s+able)\s+to\s+(?:complete|finish|accomplish)\b"
    r"|\b(?:I|we)\s+(?:could\s*not|couldn't|cannot|can't|did\s+not|didn't)\s+(?:complete|finish|accomplish)\s+"
    r"(?:the|this|your)\s+(?:task|request|work)\b",
    re.I)
# ...unless the same message walks it back ("at first ... but then it worked").
RECOVER_RE = re.compile(r"\b(?:but|however|eventually|now|fixed|resolved|succeeded|managed|initially|at\s+first|earlier|previously)\b", re.I)

def says_could_not_complete(text):
    tail = text[-600:]
    hits = list(FAIL_RE.finditer(tail))
    if not hits:
        return False
    h = hits[-1]
    start = max(tail.rfind(c, 0, h.start()) for c in ".!?\n") + 1
    return not RECOVER_RE.search(tail[start:h.start()]) and not RECOVER_RE.search(tail[h.end():])

status = None
if event == "Stop":
    if data.get("stop_hook_active"):
        log("Stop with stop_hook_active; skip")
        raise SystemExit(0)
    if data.get("background_tasks"):
        log("Stop with background tasks in flight; skip")
        raise SystemExit(0)
    m = STATUS_RE.search(msg[-400:])
    if m:
        status = m.group(1).lower()
    elif says_could_not_complete(msg):
        status = "failed"
        caveat = " (no explicit STATUS line; message says the task could not be completed)"
    else:
        status = "done"
        caveat = " (no explicit STATUS line)"
elif event == "StopFailure":
    status = "failed"
    err = data.get("error") or "unknown"
    det = data.get("error_details") or ""
    msg = f"Turn ended by API error: {err}. {det} {msg}".strip()
elif event == "Notification":
    ntype = data.get("notification_type") or ""
    if ntype in ("permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"):
        status = "needs_input"
    elif ntype == "idle_prompt":
        if sent:
            raise SystemExit(0)  # normal idle after a finished turn
        status = "needs_input"
    else:
        raise SystemExit(0)
    msg = f"Notification ({ntype}): {data.get('message') or ''}".strip()
else:
    raise SystemExit(0)

# Per-status dedupe (same rules as the routine's <run_tag>.handled).
if status in sent:
    log(f"{event} -> {status}: already sent; skip")
    raise SystemExit(0)
if status == "stuck" and any(s in TERMINAL for s in sent):
    log(f"{event} -> stuck after {sent}; skip")
    raise SystemExit(0)

# Session identity (cloud): CLAUDE_CODE_REMOTE_SESSION_ID=cse_XXX -> session_XXX
rsid = os.environ.get("CLAUDE_CODE_REMOTE_SESSION_ID", "")
if rsid.startswith("cse_"):
    session_id = "session_" + rsid[4:]
elif rsid:
    session_id = rsid
else:
    session_id = data.get("session_id") or "unknown"
session_url = f"https://claude.ai/code/{session_id}" if session_id.startswith("session_") else ""

# Summary: strip STATUS line, collapse whitespace, trim, scrub config values.
summary = re.sub(r"\n?[\s*`_]*STATUS:[\s*`_]*\w+[\s*`_]*$", "", msg.strip(), flags=re.I)
summary = re.sub(r"\s+", " ", summary).strip()
for s in (url, auth, secret):
    if s:
        summary = summary.replace(s, "[redacted]")
limit = 700 - len(caveat)
if len(summary) > limit:
    summary = summary[:limit - 3] + "..."
summary = f"[hook:{event}] " + (summary or "(no message)") + caveat

# PR URL, best effort: from the message, else gh/git (short timeouts).
pr_url = None
m = re.search(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+", data.get("last_assistant_message") or "")
if m:
    pr_url = m.group(0)
elif status == "done":
    try:
        out = subprocess.run(["gh", "pr", "view", "--json", "url", "-q", ".url"], capture_output=True,
                             text=True, timeout=6, cwd=data.get("cwd") or None)
        if out.returncode == 0 and out.stdout.strip().startswith("https://"):
            pr_url = out.stdout.strip()
    except Exception:
        pass

repo = cfg.get("CLAUDE_DONE_REPO", "")
if not repo:
    try:
        r = subprocess.run(["git", "config", "--get", "remote.origin.url"], capture_output=True, text=True,
                           timeout=3, cwd=data.get("cwd") or None).stdout.strip()
        m = re.search(r"github\.com[:/]+([^/]+/[^/]+?)(?:\.git)?$", r) or re.search(r"/git/([^/]+/[^/]+?)(?:\.git)?$", r)
        repo = m.group(1) if m else ""
    except Exception:
        pass

body = {
    "secret": secret, "run_tag": run_tag, "session_id": session_id, "session_url": session_url,
    "status": status, "title": cfg.get("CLAUDE_DONE_TITLE", "") or run_tag, "repo": repo, "summary": summary,
}
if pr_url:
    body["pr_url"] = pr_url
headers = {"Content-Type": "application/json"}
if auth:
    headers["Authorization"] = auth
payload = json.dumps(body).encode()

code = "000"
for attempt in range(2):
    try:
        req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            code = str(r.status)
    except urllib.error.HTTPError as e:
        code = str(e.code)
    except Exception as e:
        code = "000:" + type(e).__name__
    if code.startswith("2"):
        break
    time.sleep(2)
log(f"{event} -> {status} http={code}")
if code.startswith("2"):
    # Re-read under a lock and merge, so a concurrent prompt-backup write isn't lost.
    try:
        with open(STATE_FILE + ".lock", "a") as lk:
            fcntl.flock(lk, fcntl.LOCK_EX)
            state = read_state()
            if status not in state.setdefault("sent", []):
                state["sent"].append(status)
            now = int(time.time())
            state.setdefault("events", []).append({"status": status, "by": f"hook:{event}", "at": now})
            state["last_by"] = f"hook:{event}"
            state["last_at"] = now
            tmp = STATE_FILE + ".tmp"
            with open(tmp, "w") as f:
                json.dump(state, f)
            os.replace(tmp, STATE_FILE)
    except Exception as e:
        log(f"state write error {type(e).__name__}")
PY
exit 0
