"""A TEST DOUBLE for plane A of the AfterShock runner protocol v1 (training jobs).

It is not the AfterShock server. It is written from the protocol contract alone, so that the runner can be
tested before the server exists: register, claim with a 120 s lease, the dataset listing with signed file
URLs, and sequenced idempotent events. Every request it receives is kept in `requests`.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

API_KEY = "aftr_test_double_key"
SIGNATURE = "double-signature"
EVENT_STATES = ("preparing", "training", "done", "failed")
REGISTER_FIELDS = ("id", "name", "host", "gpus", "backends", "version")


class JobApiTestDouble:
    def __init__(self, lease_s: float = 120.0, clock=time.monotonic):
        self.lease_s = lease_s
        self.clock = clock
        self.lock = threading.RLock()
        self.runners: dict[str, dict] = {}
        self.claims: dict[str, dict] = {}
        self.jobs: dict[str, dict] = {}
        self.files: dict[str, Path] = {}
        self.models: list[dict] = []
        self.requests: list[dict] = []
        # Faults: the next N job API requests answer 503. With `after_applying` the request takes effect first,
        # which is what a lost answer looks like to the client.
        self.fail_next = 0
        self.fail_after_applying = False
        self._server: ThreadingHTTPServer | None = None

    def start(self) -> "JobApiTestDouble":
        double = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_GET(self):
                double._handle(self, "GET")

            def do_POST(self):
                double._handle(self, "POST")

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self._server.server_address[1]}"

    def queue(self, job: dict, episodes: list[dict], files: dict[str, dict[str, Path]] | None = None) -> str:
        """Queue a job. `files` maps run_id to {file name: local path}; each becomes a signed GET URL."""
        job = {"export": {"url": f"/api/v1/train-jobs/{job['id']}/dataset"}, **job}
        listed = []
        for episode in episodes:
            entry = dict(episode)
            entry["files"] = []
            for name, path in (files or {}).get(episode["run_id"], {}).items():
                key = f"{job['id']}/{episode['run_id']}/{name}"
                self.files[key] = Path(path)
                entry["files"].append({"name": name, "url": f"/files/{key}?sig={SIGNATURE}"})
            listed.append(entry)
        with self.lock:
            self.jobs[job["id"]] = {
                "job": job, "episodes": listed, "status": "queued", "lease_until": None, "runner_id": None, "claim_id": None,
                "seq": 0, "events": {}, "applied": [], "log": deque(maxlen=50), "cancel": False, "requeued": 0,
            }
        return job["id"]

    def cancel(self, job_id: str) -> None:
        with self.lock:
            self.jobs[job_id]["cancel"] = True

    def _expire(self) -> None:
        now = self.clock()
        for record in self.jobs.values():
            if record["status"] == "leased" and record["lease_until"] < now:
                record.update(status="queued", lease_until=None, runner_id=None, claim_id=None, requeued=record["requeued"] + 1)

    def _handle(self, handler: BaseHTTPRequestHandler, method: str) -> None:
        url = urlparse(handler.path)
        length = int(handler.headers.get("Content-Length") or 0)
        raw = handler.rfile.read(length) if length else b""

        if url.path.startswith("/files/"):
            return self._file(handler, url)

        if handler.headers.get("Authorization") != f"Bearer {API_KEY}":
            return self._send(handler, 401, {"error": "unauthorized"})
        try:
            body = json.loads(raw) if raw else None
        except ValueError:
            return self._send(handler, 400, {"error": "bad_json"})
        with self.lock:
            self.requests.append({"method": method, "path": url.path, "body": body})
            if self.fail_next > 0:
                self.fail_next -= 1
                if self.fail_after_applying:
                    self._route(method, url.path, body)
                return self._send(handler, 503, {"error": "unavailable"})
            status, answer = self._route(method, url.path, body)
        self._send(handler, status, answer)

    def _route(self, method: str, path: str, body) -> tuple[int, dict]:
        self._expire()
        parts = path.strip("/").split("/")
        if (method, path) == ("POST", "/api/v1/runner/register"):
            return self._register(body)
        if (method, path) == ("POST", "/api/v1/runner/claim"):
            return self._claim(body)
        if method == "GET" and len(parts) == 5 and parts[:3] == ["api", "v1", "train-jobs"] and parts[4] == "dataset":
            record = self.jobs.get(parts[3])
            if record is None:
                return 404, {"error": "not_found"}
            return 200, {"episodes": record["episodes"], "options": record["job"]["data"]["options"]}
        if method == "POST" and len(parts) == 6 and parts[:4] == ["api", "v1", "runner", "jobs"] and parts[5] == "events":
            return self._event(parts[4], body)
        return 404, {"error": "not_found"}

    def _register(self, body) -> tuple[int, dict]:
        if not isinstance(body, dict) or any(field not in body for field in REGISTER_FIELDS):
            return 400, {"error": "invalid", "reason": "register needs id, name, host, gpus, backends and version."}
        if any(backend not in ("lerobot", "openpi") for backend in body["backends"]):
            return 400, {"error": "invalid", "reason": "backends may hold lerobot and openpi only."}
        for gpu in body["gpus"]:
            if set(gpu) != {"name", "memory_total_gb", "memory_free_gb"}:
                return 400, {"error": "invalid", "reason": "a gpu needs name, memory_total_gb and memory_free_gb."}
        self.runners[body["id"]] = body
        return 200, {"runner_id": body["id"]}

    def _claim(self, body) -> tuple[int, dict]:
        if not isinstance(body, dict) or body.get("runner_id") not in self.runners:
            return 404, {"error": "not_found", "reason": "No such runner. Register first."}
        claim_id = body.get("id")
        try:
            uuid.UUID(claim_id)
        except (TypeError, ValueError):
            return 400, {"error": "invalid", "reason": "A claim needs a UUID id."}
        if claim_id in self.claims:
            return 200, self.claims[claim_id]
        answer = {"job": None}
        for record in self.jobs.values():
            if record["status"] == "queued":
                record.update(status="leased", lease_until=self.clock() + self.lease_s, runner_id=body["runner_id"], claim_id=claim_id)
                # A job that comes back after a lapsed lease starts its event sequence again.
                record["seq"] = 0
                answer = {"job": record["job"]}
                break
        self.claims[claim_id] = answer
        return 200, answer

    def _event(self, job_id: str, body) -> tuple[int, dict]:
        record = self.jobs.get(job_id)
        if record is None:
            return 404, {"error": "not_found"}
        problem = self._event_problem(body)
        if problem:
            return 400, {"error": "invalid", "reason": problem}
        if body["id"] in record["events"]:
            return 200, record["events"][body["id"]]
        if record["status"] != "leased":
            return 409, {"error": "not_leased", "reason": f"The job is {record['status']}; its lease is not held."}
        if body.get("claim") and body["claim"] != record["claim_id"]:
            return 409, {"error": "not_leased", "reason": "Another claim holds this job now."}
        if body["seq"] != record["seq"] + 1:
            return 409, {"error": "out_of_order", "reason": f"seq {body['seq']} does not follow {record['seq']}."}
        record["seq"] = body["seq"]
        record["lease_until"] = self.clock() + self.lease_s
        record["log"].extend(body.get("log_lines") or [])
        record["applied"].append(body)
        if body["state"] == "done":
            record["status"] = "done"
            self.models.append({"name": record["job"]["model"], "checkpoint": body["checkpoint"], "pack": "Not run yet"})
        elif body["state"] == "failed":
            record["status"] = "failed"
        answer = {"ok": True, "cancel": record["cancel"]}
        record["events"][body["id"]] = answer
        return 200, answer

    @staticmethod
    def _event_problem(body) -> str | None:
        if not isinstance(body, dict):
            return "An event is a JSON object."
        try:
            uuid.UUID(body.get("id"))
        except (TypeError, ValueError):
            return "An event needs a UUID id."
        if isinstance(body.get("seq"), bool) or not isinstance(body.get("seq"), int):
            return "An event needs an integer seq."
        if body.get("state") not in EVENT_STATES:
            return "state must be preparing, training, done or failed."
        lines = body.get("log_lines")
        if lines is not None and (not isinstance(lines, list) or len(lines) > 50 or any(not isinstance(x, str) for x in lines)):
            return "log_lines is a list of at most 50 strings."
        if body["state"] == "done":
            checkpoint = body.get("checkpoint")
            if not isinstance(checkpoint, dict) or not checkpoint.get("uri") or not isinstance(checkpoint.get("size_bytes"), int):
                return "done needs a checkpoint with uri and size_bytes."
        if body["state"] == "failed" and not (isinstance(body.get("reason"), str) and body["reason"].strip()):
            return "failed needs a reason."
        return None

    def _file(self, handler: BaseHTTPRequestHandler, url) -> None:
        key = url.path[len("/files/"):]
        if parse_qs(url.query).get("sig") != [SIGNATURE] or key not in self.files:
            return self._send(handler, 403, {"error": "forbidden"})
        # A signed URL carries its own authority. The API key must not travel with it.
        if handler.headers.get("Authorization"):
            return self._send(handler, 400, {"error": "the API key was sent to file storage"})
        data = self.files[key].read_bytes()
        handler.send_response(200)
        handler.send_header("Content-Type", "application/octet-stream")
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)

    @staticmethod
    def _send(handler: BaseHTTPRequestHandler, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)
