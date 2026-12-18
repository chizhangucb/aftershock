"""Move bundles in an outbox through the ingest protocol, from any state, any number of times."""

from __future__ import annotations

import logging
import random
import threading
from dataclasses import dataclass, field
from pathlib import Path

from .bundle import Bundle, State, content_type, file_lock, list_bundles, recover
from .client import IngestClient, NotFound, Refused, Retry, Unauthorized
from .errors import AftershockError

log = logging.getLogger("aftershock")

BACKOFF_FIRST_S = 1.0
BACKOFF_CAP_S = 60.0


def backoff_delay(failures: int, first: float = BACKOFF_FIRST_S, cap: float = BACKOFF_CAP_S) -> float:
    """1, 2, 4, ... seconds, never above the cap."""
    return min(cap, first * (2 ** max(0, failures - 1)))


def advance(bundle: Bundle, client: IngestClient) -> State:
    """Run one bundle as far as it goes. Returns the terminal state or raises Retry / Unauthorized."""
    state = bundle.state
    if state.terminal:
        return state
    try:
        episode = bundle.episode
        if state is State.PENDING:
            started = client.start(episode["start"])
            # The server names the episode: an import it already has keeps the id and the status it has there.
            bundle.set_state(State.STARTED, server_id=started["episode_id"], already=started["status"] == "complete")
        known = bundle.read_state()
        server_id = known.get("server_id") or bundle.id
        manifest = bundle.manifest
        try:
            # An episode that had already ended is a run. Its files are not sent again, and the end answers that run.
            if not known.get("already"):
                grants = client.uploads(
                    server_id,
                    [{**f, "content_type": content_type(f["name"])} for f in manifest["files"]],
                )
                bundle.set_state(State.UPLOADING)
                for grant in grants:
                    if not grant.get("stored"):
                        client.put(grant, bundle.path / grant["name"], content_type(grant["name"]))
            result = client.end(server_id, episode["outcome"], manifest)
        except NotFound:
            # The server has no such episode any more. Starting again is a replay, so it is safe.
            bundle.set_state(State.PENDING)
            raise Retry("The server no longer knows this episode. It will be started again.") from None
    except Refused as refusal:
        bundle.set_state(State.REFUSED, reasons=refusal.reasons, status=refusal.status)
        return State.REFUSED
    bundle.set_state(State.ENDED, run=result.get("run"), check=result.get("check"), last_error=None)
    bundle.drop_payload()
    return State.ENDED


@dataclass
class Pass:
    ended: list[str] = field(default_factory=list)
    refused: list[str] = field(default_factory=list)
    waiting: list[str] = field(default_factory=list)
    error: str | None = None
    locked: bool = False

    @property
    def done(self) -> bool:
        return not self.waiting and not self.locked


def run_pass(outbox: Path, client: IngestClient) -> Pass:
    result = Pass()
    if not outbox.is_dir():
        return result
    recover(outbox)
    # One uploader per outbox across processes, so two of them do not PUT the same file.
    with file_lock(outbox / ".upload.lock", blocking=False) as mine:
        if not mine:
            result.locked = True
            return result
        todo = [b for b in list_bundles(outbox) if b.state not in (State.BUILDING, State.ENDED, State.REFUSED)]
        for i, bundle in enumerate(todo):
            try:
                state = advance(bundle, client)
            except (Retry, Unauthorized) as err:
                bundle.note_failure(str(err))
                result.error = str(err)
                result.waiting = [b.id for b in todo[i:]]
                break
            except AftershockError as err:
                bundle.note_failure(str(err))
                result.error = str(err)
                result.waiting.append(bundle.id)
                continue
            (result.ended if state is State.ENDED else result.refused).append(bundle.id)
    return result


def retry_refused(outbox: Path) -> int:
    """Put refused bundles back in line. Their payload is still on disk; POST /episodes replays."""
    count = 0
    for bundle in list_bundles(outbox):
        if bundle.state is State.REFUSED:
            bundle.set_state(State.PENDING, reasons=None, status=None)
            count += 1
    return count


class Uploader:
    """A daemon thread that keeps running passes over one outbox until told to stop."""

    def __init__(self, outbox: Path, client: IngestClient, *, backoff_first: float = BACKOFF_FIRST_S, backoff_cap: float = BACKOFF_CAP_S):
        self.outbox = outbox
        self.client = client
        self._first, self._cap = backoff_first, backoff_cap
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._idle = threading.Event()
        self._failures = 0
        self._lock = threading.Lock()
        self._thread = threading.Thread(target=self._loop, name="aftershock-upload", daemon=True)
        self._thread.start()

    def notify(self) -> None:
        with self._lock:
            self._idle.clear()
            self._wake.set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            self._wake.clear()
            try:
                result = run_pass(self.outbox, self.client)
            except Exception as err:  # the control loop must never die because of the uploader
                log.warning("aftershock: upload pass failed: %s", err)
                result = Pass(error=str(err), waiting=["?"])
            if result.done:
                self._failures = 0
                with self._lock:
                    if not self._wake.is_set():
                        self._idle.set()
                self._wake.wait()
                continue
            self._failures += 1
            if result.error and self._failures == 1:
                log.warning("aftershock: upload is waiting: %s (episodes stay on disk and will be retried)", result.error)
            self._idle.set()
            delay = backoff_delay(self._failures, self._first, self._cap)
            self._wake.wait(delay * random.uniform(0.8, 1.0))

    def drain(self, timeout: float) -> bool:
        """Wait until the outbox is empty or the uploader has given up for now. True when nothing is left."""
        self._idle.wait(timeout)
        return self._failures == 0 and self._idle.is_set()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        self._thread.join(timeout=5.0)
