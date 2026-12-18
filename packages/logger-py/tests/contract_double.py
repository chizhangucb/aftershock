"""A TEST DOUBLE for the AfterShock ingest server.

It answers with the status codes, body shapes and sentences of the real server (apps/web/lib/server/repo/episodes.ts
and ingest/check.ts), so the client can be tested without Node or Postgres, and it can inject failures the real
server does not produce on demand. It does not show the real server works: tests/test_live.py runs the same
lifecycle, resume and refusal scenarios against the real app.

Two things the real server does are left out here: the auto-labeled first pass (a run's `subtask` list is empty and
a failed run has no `fail`), and the signature of a signed URL (the double signs with a header).
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

API_KEY = "aftr_test_double_key"
OUTCOMES = ("success", "failure", "aborted")
STATION_CAMERAS = ["top", "side", "wrist"]
TASK_IN_USE = "Pick up the tube by the cap and lift it"
FRAMES_FILE = "frames.parquet"


def camera_key(name: str) -> str:
    return re.sub(r"^(observation\.)?images\.", "", name)


def refused(reasons: list[str], check: dict | None = None):
    body = {"error": "refused", "reason": " ".join(reasons), "reasons": reasons}
    if check is not None:
        body["check"] = check
    return 422, body


def not_found(reason: str):
    return 404, {"error": "not_found", "reason": reason}


NO_EPISODE = "There is no episode with this id. Start it again with POST /api/v1/episodes."


def four_value(outcome: str, drivers: list) -> str:
    if outcome == "success":
        return "completed_with_help" if any(d[0] == "human" for d in drivers) else "autonomous_success"
    return {"failure": "failed", "aborted": "aborted"}[outcome]


class ContractTestDouble:
    def __init__(self, stations: dict[str, list[str]] | None = None):
        # station name -> the camera names its hardware has
        self.stations = stations if stations is not None else {"so101-01": list(STATION_CAMERAS)}
        # station name -> its task in use; a station missing here has none
        self.tasks: dict[str, str] = dict.fromkeys(self.stations, TASK_IN_USE)
        self.episodes: dict[str, dict] = {}
        self.blobs: dict[tuple[str, str], bytes] = {}
        self.runs: dict[str, dict] = {}
        self.files: dict[str, list[dict]] = {}
        self.packs: dict[tuple, dict] = {}
        self.last_episode: dict[str, dict] = {}
        self.requests: list[tuple[str, str]] = []
        self.bodies: list[tuple[str, str, object]] = []
        # (episode id, driver) for every driver report an open episode took, in the order they arrived
        self.drivers: list[tuple[str, str]] = []
        self.key_seen_by_storage = False
        # route name ("start", "uploads", "put", "end") -> how many times to answer 503 first
        self.fail: dict[str, int] = {}
        self._lock = threading.Lock()
        self._httpd: ThreadingHTTPServer | None = None
        self.port = 0

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> "ContractTestDouble":
        double = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_GET(self):
                double._handle(self, "GET")

            def do_POST(self):
                double._handle(self, "POST")

            def do_PUT(self):
                double._handle(self, "PUT")

        ThreadingHTTPServer.allow_reuse_address = True
        self._httpd = ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self._httpd.daemon_threads = True
        self.port = self._httpd.server_address[1]
        threading.Thread(target=self._httpd.serve_forever, daemon=True).start()
        return self

    def stop(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None

    def count(self, method: str, pattern: str) -> int:
        return sum(1 for m, p in self.requests if m == method and re.fullmatch(pattern, p))

    def _send(self, handler, status: int, body) -> None:
        raw = json.dumps(body).encode()
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(raw)))
        handler.end_headers()
        handler.wfile.write(raw)

    def _should_fail(self, route: str) -> bool:
        with self._lock:
            if self.fail.get(route, 0) > 0:
                self.fail[route] -= 1
                return True
        return False

    def _handle(self, handler, method: str) -> None:
        parsed = urlparse(handler.path)
        path = parsed.path
        length = int(handler.headers.get("Content-Length") or 0)
        raw = handler.rfile.read(length) if length else b""
        with self._lock:
            self.requests.append((method, path))

        if path.startswith("/_storage/"):
            return self._storage(handler, method, path, raw)

        if handler.headers.get("Authorization") != f"Bearer {API_KEY}":
            return self._send(handler, 401, {"error": "unauthorized", "reason": 'Send a current API key as "Authorization: Bearer <key>".'})
        body = json.loads(raw) if raw else None
        with self._lock:
            self.bodies.append((method, path, body))

        routes = [
            ("POST", r"/api/v1/episodes", "start", self._start),
            ("POST", r"/api/v1/episodes/([^/]+)/uploads", "uploads", self._uploads),
            ("POST", r"/api/v1/episodes/([^/]+)/end", "end", self._end),
            ("POST", r"/api/v1/episodes/([^/]+)/driver", "driver", self._driver),
            ("GET", r"/api/v1/stations/([^/]+)/check", "check", self._check),
            ("GET", r"/api/v1/stations/([^/]+)", "station", self._station),
            ("GET", r"/api/v1/packs", "packs", self._packs),
            ("GET", r"/api/v1/runs/([^/]+)/files", "files", self._files),
            ("GET", r"/api/v1/runs/([^/]+)", "run", self._run),
        ]
        for route_method, pattern, name, fn in routes:
            match = re.fullmatch(pattern, path)
            if route_method == method and match:
                if self._should_fail(name):
                    return self._send(handler, 503, {"error": "unavailable", "reason": "Injected by the test."})
                status, out = fn(body, parse_qs(parsed.query), *match.groups())
                return self._send(handler, status, out)
        self._send(handler, 404, {"error": "not_found", "reason": "No such route."})

    def _storage(self, handler, method: str, path: str, raw: bytes) -> None:
        if handler.headers.get("Authorization"):
            self.key_seen_by_storage = True
        _, _, episode_id, name = path.split("/", 3)
        if method == "PUT":
            if self._should_fail("put"):
                return self._send(handler, 503, {"error": "unavailable"})
            if handler.headers.get("x-test-double-signature") != f"sig-{episode_id}":
                return self._send(handler, 403, {"error": "forbidden"})
            with self._lock:
                self.blobs[(episode_id, name)] = raw
            return self._send(handler, 200, {})
        blob = self.blobs.get((episode_id, name))
        if blob is None:
            return self._send(handler, 404, {"error": "not_found"})
        handler.send_response(200)
        handler.send_header("Content-Length", str(len(blob)))
        handler.end_headers()
        handler.wfile.write(blob)

    def _start(self, body, query):
        station = body["station"]
        if station not in self.stations:
            return not_found(f'There is no station named "{station}".')
        with self._lock:
            ref = (body.get("source_ref") or "").strip() if body["source"] == "import" else ""
            for episode_id, episode in self.episodes.items():
                start = episode["start"]
                if ref and (start["source"], start["station"], start.get("source_ref")) == ("import", station, ref):
                    return 200, {"episode_id": episode_id, "status": episode["status"]}
            existing = self.episodes.get(body["id"])
            if existing is not None:
                if existing["request"] != body:
                    return 409, {"error": "conflict", "reason": "This episode id was already used to start a different episode. Make a new id."}
                return 200, {"episode_id": body["id"], "status": existing["status"]}
            reasons = []
            task = str(body.get("task") or "").strip() or self.tasks.get(station)
            if not task:
                reasons.append(
                    f'The episode has no task and the station "{station}" has no task in use. Say what the robot should do in plain words.'
                )
            known = self.stations[station]
            if body["source"] == "logger":
                for cam in body["cameras"]:
                    if camera_key(cam["name"]) not in known:
                        reasons.append(f'The station has no camera named "{cam["name"]}". It has: {", ".join(known)}.')
            if reasons:
                return refused(reasons)
            self.episodes[body["id"]] = {"request": body, "start": {**body, "task": task}, "status": "open"}
        return 201, {"episode_id": body["id"], "status": "open"}

    def _stored(self, episode_id: str, name: str, size: int, sha256: str) -> bool:
        blob = self.blobs.get((episode_id, name))
        return blob is not None and len(blob) == size and hashlib.sha256(blob).hexdigest() == sha256

    def _uploads(self, body, query, episode_id):
        episode = self.episodes.get(episode_id)
        if episode is None:
            return not_found(NO_EPISODE)
        takes = [FRAMES_FILE, *(f'videos/{c["name"]}.mp4' for c in episode["start"]["cameras"])]
        reasons = [f'"{f["name"]}" is not a file of this episode. It takes {", ".join(takes)}.' for f in body["files"] if f["name"] not in takes]
        if reasons:
            return refused(reasons)
        out = []
        for f in body["files"]:
            if self._stored(episode_id, f["name"], f["size"], f["sha256"]):
                out.append({"name": f["name"], "stored": True})
            else:
                out.append(
                    {
                        "name": f["name"],
                        "url": f"{self.url}/_storage/{episode_id}/{f['name']}",
                        "method": "PUT",
                        "headers": {"content-type": f["content_type"], "x-test-double-signature": f"sig-{episode_id}"},
                        "expires_at": datetime.now(timezone.utc).isoformat(),
                    }
                )
        return 200, {"files": out}

    def _driver(self, body, query, episode_id):
        episode = self.episodes.get(episode_id)
        if episode is None:
            return not_found(NO_EPISODE)
        if body.get("driver") not in ("policy", "human"):
            return 400, {"error": "invalid_request", "reason": "The request does not match the API contract."}
        with self._lock:
            if episode["status"] == "open":
                self.drivers.append((episode_id, body["driver"]))
        return 200, {"status": episode["status"]}

    def _end(self, body, query, episode_id):
        episode = self.episodes.get(episode_id)
        if episode is None:
            return not_found(NO_EPISODE)
        if episode["status"] == "complete":
            return 200, episode["result"]
        start = episode["start"]
        manifest = body["manifest"]
        outcome = body.get("outcome") if body.get("outcome") in OUTCOMES else None
        present = manifest["features_present"]
        frames = manifest["frames"]
        listed = [f["name"] for f in manifest["files"]]
        without_video = [c for c in manifest["cameras"] if c["frames"] == 0 or f'videos/{c["name"]}.mp4' not in listed]
        fields = {
            "cameras": bool(manifest["cameras"]) and not without_video,
            "joints": "observation.state" in present,
            "driver": ("driver" in present or "intervention" in present) and bool(manifest["drivers"]),
            "policy_action": manifest["has_policy_action"],
            "outcome": outcome is not None,
        }
        refusals = []
        if not manifest["cameras"]:
            refusals.append("The episode has no camera stream.")
        for c in without_video:
            refusals.append(f'The camera "{c["name"]}" has no video: the manifest lists no frames or no file videos/{c["name"]}.mp4 for it.')
        if not fields["joints"]:
            refusals.append("The episode has no joint state (observation.state).")
        if not fields["driver"]:
            refusals.append("The episode does not say who drove: it has no driver column.")
        if not fields["outcome"]:
            refusals.append("The episode has no outcome. End it with success, failure or aborted.")
        position = 0
        covered = True
        for _, at, length in manifest["drivers"]:
            covered = covered and at == position
            position += length
        if not covered or position != frames or frames == 0:
            refusals.append(f"The driver segments do not cover every frame from 0 to {frames}.")
        marked = manifest.get("failure_events") or []
        if len(marked) > 50 or any(event["kind"] not in ("drop", "wrong_grasp", "collision") for event in marked):
            return 400, {"error": "invalid_request", "reason": "The request does not match the API contract."}
        for event in marked:
            if event["frame"] >= frames:
                refusals.append(f'A failure event is on frame {event["frame"]}, but the episode has {frames} frames.')
        if FRAMES_FILE not in listed:
            refusals.append(f"The manifest does not list {FRAMES_FILE}.")
        for f in manifest["files"]:
            if not self._stored(episode_id, f["name"], f["size"], f["sha256"]):
                refusals.append(f'The file "{f["name"]}" is not stored, or its size or hash differs from the manifest.')

        soft = []
        fps = manifest["fps_measured"]
        if abs(fps["max"] - fps["min"]) > 0.1 * start["fps"]:
            soft.append(f'The frame rate was not stable: it ran between {_num(fps["min"])} and {_num(fps["max"])} fps at a nominal {_num(start["fps"])}.')
        if not fields["policy_action"]:
            soft.append("The episode has no policy action.")
        known = self.stations[start["station"]]
        if start["source"] == "import":
            unknown = [c["name"] for c in manifest["cameras"] if camera_key(c["name"]) not in known]
            if unknown:
                names = ", ".join(f'"{n}"' for n in unknown)
                soft.append(f"The station has no camera named {names}. It has: {', '.join(known)}.")
        reasons = refusals + soft
        check = {"ok": not reasons, "fields": fields, "reasons": reasons}
        now = datetime.now(timezone.utc).isoformat()
        if refusals:
            with self._lock:
                self.last_episode[start["station"]] = {"id": episode_id, "status": "open", "ended_at": None, "checked_at": now, "check": check}
            return refused(refusals, check)

        drive = []
        for driver, at, length in manifest["drivers"]:
            kind = "correction" if driver == "human" else "policy"
            if not length:
                continue
            if drive and drive[-1]["kind"] == kind:
                drive[-1]["end"] = at + length
            else:
                drive.append({"kind": kind, "start": at, "end": at + length})
        with self._lock:
            model = start.get("model") or "your software"
            if start["source"] == "import" and (start.get("source_ref") or "").split("#")[0].split("@")[0].strip():
                model = start["source_ref"].split("#")[0].split("@")[0].strip()
            key = (start["station"], model, start.get("planner"), start["started_at"][:10])
            pack = self.packs.setdefault(
                key, {"id": str(uuid.uuid4()), "model": key[1], "planner": key[2], "day": key[3], "batch": None, "example": False, "runs": []}
            )
            run_id = str(uuid.uuid4())
            index = len(pack["runs"])
            four = four_value(outcome, manifest["drivers"])
            pack["runs"].append({"id": run_id, "index": index, "outcome": four})
            self.runs[run_id] = {
                "id": run_id,
                "pack_id": pack["id"],
                "index": index,
                "name": None,
                "episode_id": episode_id,
                "task": start["task"],
                "robot_type": start.get("robot_type"),
                "fps": start["fps"],
                "frames": frames,
                "started_at": start["started_at"][:19],
                "outcome": four,
                "episode_outcome": outcome,
                "drive": drive,
                "subtask": [],
                "events": sorted(({"kind": e["kind"], "frame": e["frame"]} for e in marked), key=lambda e: e["frame"]),
            }
            self.files[run_id] = manifest["files"]
            result = {"status": "complete", "run": {"id": run_id, "pack_id": pack["id"], "index": index}, "check": check}
            episode["status"], episode["result"] = "complete", result
            self.last_episode[start["station"]] = {"id": episode_id, "status": "complete", "ended_at": now, "checked_at": now, "check": check}
        return 200, result

    def _station(self, body, query, station):
        if station not in self.stations:
            return not_found(f'There is no station named "{station}".')
        return 200, {"name": station, "task": self.tasks.get(station), "cameras": self.stations[station]}

    def _check(self, body, query, station):
        if station not in self.stations:
            return not_found(f'There is no station named "{station}".')
        return 200, {"last_episode": self.last_episode.get(station)}

    def _packs(self, body, query):
        station = (query.get("station") or [""])[0]
        if station not in self.stations:
            return not_found(f'There is no station named "{station}".')
        return 200, {"packs": [p for key, p in self.packs.items() if key[0] == station]}

    def _files(self, body, query, run_id):
        run = self.runs.get(run_id)
        if run is None:
            return not_found("There is no run with this id.")
        return 200, {"files": [{**f, "url": f"{self.url}/_storage/{run['episode_id']}/{f['name']}"} for f in self.files[run_id]]}

    def _run(self, body, query, run_id):
        run = self.runs.get(run_id)
        if run is None:
            return not_found("There is no run with this id.")
        return 200, {"run": run}


def _num(value) -> str:
    """A number as JavaScript prints it in a sentence: 30.0 is "30"."""
    return str(int(value)) if float(value).is_integer() else str(value)
