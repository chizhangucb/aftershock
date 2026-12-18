"""The life of one training job on this runner.

    claimed -> preparing -> training -> done
         \\          \\           \\-> failed | cancelled
          \\          \\-> failed | cancelled
           \\-> failed

Every move is one method of JobSession and one event to the server. Each event carries a client id and the
next sequence number and is written to the job's journal before it is sent, so a lost answer or a crash is
followed by the very same event, never by a second one. A job the runner did not finish is failed with a
reason when the runner starts again; it is never left leased in silence.
"""

from __future__ import annotations

import json
import os
import threading
import time
from enum import Enum
from pathlib import Path
from typing import Callable

from aftershock.client import NotFound, Refused, Retry
from aftershock.errors import AftershockError

from . import dataset as datasets
from . import guard
from .backends import Checkpoint, Progress, Settings, TrainBackend, Validation, pick
from .machine import Machine
from .protocol import MAX_LOG_LINES, Job, JobClient, new_id, parse_job

HEARTBEAT_S = 30.0
RETRY_FOR_S = 600.0
PROGRESS_EVERY_S = 2.0
CANCELLED = "The job was cancelled from AfterShock."
STOPPED = "The runner was stopped while the job was {state}. The job did not finish. Queue it again."


class State(str, Enum):
    CLAIMED = "claimed"
    PREPARING = "preparing"
    TRAINING = "training"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"
    LOST = "lost"  # the server no longer holds this job for us; nothing more is sent

    @property
    def terminal(self) -> bool:
        return self in (State.DONE, State.FAILED, State.CANCELLED, State.LOST)


TRANSITIONS: dict[State, frozenset[State]] = {
    State.CLAIMED: frozenset({State.PREPARING, State.FAILED, State.LOST}),
    State.PREPARING: frozenset({State.PREPARING, State.TRAINING, State.FAILED, State.CANCELLED, State.LOST}),
    State.TRAINING: frozenset({State.TRAINING, State.DONE, State.FAILED, State.CANCELLED, State.LOST}),
    State.DONE: frozenset(),
    State.FAILED: frozenset(),
    State.CANCELLED: frozenset(),
    State.LOST: frozenset(),
}

# The protocol has four event states. A cancelled job is reported as failed with the cancel sentence.
WIRE = {State.PREPARING: "preparing", State.TRAINING: "training", State.DONE: "done", State.FAILED: "failed", State.CANCELLED: "failed"}


class IllegalTransition(AftershockError):
    pass


class JobLost(AftershockError):
    """The server refused an event for this job: the lease lapsed or the job is gone."""


class Cancelled(AftershockError):
    pass


class Unreachable(Retry):
    """An event could not be delivered for RETRY_FOR_S. It stays in the journal and is sent at the next start."""


class Journal:
    """One JSON file per job under <home>/runner/jobs. The only record that survives a crash."""

    def __init__(self, path: Path):
        self.path = path

    @classmethod
    def for_job(cls, home: Path, job_id: str) -> "Journal":
        return cls(home / "runner" / "jobs" / f"{job_id}.json")

    def read(self) -> dict:
        return json.loads(self.path.read_text())

    def write(self, record: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        with tmp.open("w") as f:
            json.dump(record, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    @staticmethod
    def unfinished(home: Path) -> list["Journal"]:
        folder = home / "runner" / "jobs"
        found = [Journal(p) for p in sorted(folder.glob("*.json"))] if folder.is_dir() else []
        return [j for j in found if not State(j.read()["state"]).terminal]


class JobSession:
    def __init__(
        self,
        client: JobClient,
        job_id: str,
        journal: Journal,
        *,
        raw_job: dict | None = None,
        claim_id: str | None = None,
        state: State = State.CLAIMED,
        seq: int = 0,
        pending: dict | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        heartbeat_s: float = HEARTBEAT_S,
        retry_for_s: float = RETRY_FOR_S,
    ):
        self.client, self.job_id, self.journal = client, job_id, journal
        self.raw_job = raw_job
        # Sent with every event, so the server can tell this claim of the job from a later one.
        self.claim_id = claim_id
        self.state, self.seq = state, seq
        self.cancelled = threading.Event()
        self._clock, self._sleep = clock, sleep
        self._heartbeat_s, self._retry_for_s = heartbeat_s, retry_for_s
        self._lock = threading.RLock()
        self._lines: list[str] = []
        self._progress: dict = {}
        self._last_sent = clock()
        self._first: tuple[float, int] | None = None
        self._beat_stop = threading.Event()
        self._beat: threading.Thread | None = None
        # A recovered session keeps the event that was on its way until recover() has delivered it.
        self.on_cancel: Callable[[], None] | None = None
        self._save(pending=pending)

    def _save(self, pending: dict | None) -> None:
        self.journal.write(
            {"job": self.raw_job, "job_id": self.job_id, "claim": self.claim_id, "state": self.state.value, "seq": self.seq, "pending": pending}
        )

    def _move(self, to: State, **fields) -> None:
        """Send the event for `to`, then be in `to`."""
        with self._lock:
            if self.state is State.LOST:
                raise JobLost(f"The server no longer holds job {self.job_id} for this runner.")
            if to not in TRANSITIONS[self.state]:
                raise IllegalTransition(f"A job that is {self.state.value} cannot become {to.value}.")
            lines, self._lines = self._lines[-MAX_LOG_LINES:], []
            body = {"id": new_id(), "seq": self.seq + 1, "state": WIRE[to], **fields}
            if self.claim_id:
                body["claim"] = self.claim_id
            if lines:
                body["log_lines"] = lines
            self.seq += 1
            self._save(pending=body)
            try:
                answer = self.deliver(body)
            except JobLost:
                self.state = State.LOST
                self._save(pending=None)
                raise
            self.state = to
            self._save(pending=None)
            self._last_sent = self._clock()
            if answer.get("cancel"):
                self.cancelled.set()
                # The backend may be silent for minutes; stopping it here ends its output so the job loop sees the cancel.
                if self.on_cancel is not None:
                    self.on_cancel()
        if to.terminal:
            self._stop_heartbeat()

    def deliver(self, body: dict) -> dict:
        """POST one event until the server answers. The same body every time, so a repeat changes nothing."""
        deadline = self._clock() + self._retry_for_s
        delay = 1.0
        while True:
            try:
                return self.client.event(self.job_id, body)
            except Retry as err:
                if self._clock() >= deadline:
                    raise Unreachable(str(err)) from None
                self._sleep(delay)
                delay = min(15.0, delay * 2)
            except (Refused, NotFound) as err:
                raise JobLost(f"The server no longer accepts events for job {self.job_id}: {err}") from None

    def log(self, line: str) -> None:
        with self._lock:
            self._lines.append(line)

    def check_cancel(self) -> None:
        if self.state is State.LOST:
            raise JobLost(f"The server no longer holds job {self.job_id} for this runner.")
        if self.cancelled.is_set():
            raise Cancelled(CANCELLED)

    def begin_preparing(self) -> None:
        self._move(State.PREPARING)
        self._beat = threading.Thread(target=self._heartbeat, name="aftershock-lease", daemon=True)
        self._beat.start()

    def prepared(self, built: datasets.Built) -> None:
        self.log(built.sentence())
        self._move(State.PREPARING, dataset=built.wire())

    def begin_training(self, total_steps: int) -> None:
        self._progress = {"step": 0, "total_steps": total_steps}
        self._move(State.TRAINING, **self._progress)

    def progress(self, update: Progress) -> None:
        """Take one line of the training program. Sends an event when it carries a step, at most every 2 s."""
        if update.log:
            self.log(update.line)
        if update.step is None:
            if update.announce:
                self._move(State.TRAINING, **self._wire_progress())
            return
        now = self._clock()
        with self._lock:
            total = self._progress["total_steps"]
            self._progress.update(step=update.step, loss=update.loss)
            if self._first is None:
                self._first = (now, update.step)
            elif update.step > self._first[1]:
                per_step = (now - self._first[0]) / (update.step - self._first[1])
                self._progress["eta_s"] = round(per_step * max(0, total - update.step))
            due = now - self._last_sent >= PROGRESS_EVERY_S or update.step >= total
        if due:
            self._move(State.TRAINING, **self._wire_progress())

    def _wire_progress(self) -> dict:
        return {k: v for k, v in self._progress.items() if v is not None and v == v}

    def finish(self, checkpoint: Checkpoint, validation: Validation | None) -> None:
        fields = {**self._wire_progress(), "checkpoint": checkpoint.wire()}
        fields.pop("eta_s", None)
        if validation is not None:
            fields["val_action_error"] = validation.action_error
        self._move(State.DONE, **fields)

    def fail(self, reason: str) -> None:
        self._move(State.FAILED, reason=reason)

    def cancel(self) -> None:
        self._move(State.CANCELLED, reason=CANCELLED)

    def _heartbeat(self) -> None:
        """An event renews the 120 s lease. Loading a model or encoding video can be silent for longer."""
        while not self._beat_stop.wait(min(1.0, self._heartbeat_s / 4)):
            with self._lock:
                if self.state.terminal or self._clock() - self._last_sent < self._heartbeat_s:
                    continue
                fields = self._wire_progress() if self.state is State.TRAINING else {}
                try:
                    self._move(self.state, **fields)
                except (AftershockError, IllegalTransition):
                    return

    def _stop_heartbeat(self) -> None:
        self._beat_stop.set()

    def close(self) -> None:
        self._stop_heartbeat()
        if self._beat is not None and self._beat is not threading.current_thread():
            self._beat.join(timeout=5)


def run_job(
    client: JobClient,
    raw_job: dict,
    settings: Settings,
    machine: Machine,
    make_backends: Callable[[Path], list[TrainBackend]],
    *,
    claim_id: str | None = None,
    log: Callable[[str], None] = lambda line: None,
    retry_for_s: float = RETRY_FOR_S,
) -> State:
    """Take a claimed job to a terminal state. Never raises for a job-level problem: the job is failed with the reason.

    The one way out without a terminal state is a server that stays unreachable: the event in hand stays in
    the journal and recover() settles the job at the next start.
    """
    job_id = str(raw_job.get("id"))
    session = JobSession(
        client, job_id, Journal.for_job(settings.home, job_id), raw_job=raw_job, claim_id=claim_id, retry_for_s=retry_for_s
    )
    backend: TrainBackend | None = None

    def say(line: str) -> None:
        log(line)
        session.log(line)

    try:
        try:
            job: Job = parse_job(raw_job)
            verdict = guard.check(job, machine, settings.openpi_framework)
            if verdict.refusal:
                log(verdict.refusal)
                session.fail(verdict.refusal)
                return session.state
            work = settings.home / "runner" / "work" / job.id
            backend, reason = pick(job, make_backends(work))
            if backend is None:
                log(reason)
                session.fail(reason)
                return session.state

            for line in (*verdict.warnings, f"Backend: {backend.name}.", backend.estimate(job, machine).sentence()):
                if line:
                    say(line)
            session.on_cancel = backend.stop
            session.begin_preparing()

            def on_run(line: str) -> None:
                session.check_cancel()
                say(line)

            listing = client.dataset(job.export_url)
            built = datasets.build(
                client, listing, job.options, job.holdout_fraction, work / "data", backend.dataset_repo_id(job), on_run
            )
            log(built.sentence())
            session.prepared(built)
            session.check_cancel()

            backend.prepare(job, built.train.root)
            session.begin_training(job.steps)
            for update in backend.run(job):
                if update.step is not None or update.announce:
                    log(update.line)
                session.progress(update)
                session.check_cancel()
            # A cancel can stop the backend and end its output; do not report that as a finished training.
            session.check_cancel()

            checkpoint = backend.checkpoint()
            validation = None
            if built.val is not None:
                try:
                    validation = backend.validate(job, built.val.root, built.val.repo_id)
                except AftershockError as err:
                    say(str(err))
                if validation is not None:
                    say(f"Validation action error {validation.action_error:.4f}: {validation.note}.")
            session.finish(checkpoint, validation)
        except Cancelled:
            if backend is not None:
                backend.stop()
            log(CANCELLED)
            session.cancel()
        except JobLost as err:
            if backend is not None:
                backend.stop()
            log(str(err))
        except KeyboardInterrupt:
            if backend is not None:
                backend.stop()
            session.fail(STOPPED.format(state=session.state.value))
            raise
        except Unreachable:
            # Failing the job here would need the same unreachable server, and would replace a done event that is waiting.
            if backend is not None:
                backend.stop()
            raise
        except AftershockError as err:
            if backend is not None:
                backend.stop()
            if session.cancelled.is_set():
                # A cancel stops the backend, and its exit looks like a failure; the job was cancelled.
                log(CANCELLED)
                session.cancel()
            else:
                log(str(err))
                session.fail(str(err))
        except Exception as err:  # the poll loop must outlive one bad job
            if backend is not None:
                backend.stop()
            reason = f"The runner hit an error it did not expect: {type(err).__name__}: {err}"
            log(reason)
            session.fail(reason)
    except JobLost as err:
        log(str(err))
    except Retry as err:
        # The server stayed unreachable. The journal keeps the event; recover() sends it at the next start.
        log(f"Could not report to the server: {err}")
    finally:
        session.close()
    return session.state


def recover(client: JobClient, home: Path, log: Callable[[str], None] = lambda line: None) -> list[tuple[str, State]]:
    """Settle jobs a previous process left open: resend a final event that was on its way, fail the rest."""
    settled = []
    for journal in Journal.unfinished(home):
        record = journal.read()
        state, pending = State(record["state"]), record.get("pending")
        session = JobSession(
            client, record["job_id"], journal, raw_job=record.get("job"), claim_id=record.get("claim"), state=state, seq=record["seq"], pending=pending
        )
        try:
            # The event that was on its way goes first, with its own id: the server counts seq without gaps.
            if pending:
                session.deliver(pending)
                state = session.state = State(pending["state"])
                session._save(pending=None)
            if not state.terminal:
                session.fail(STOPPED.format(state=state.value))
        except JobLost:
            session.state = State.LOST
            session._save(pending=None)
        except Unreachable as err:
            log(f"Job {record['job_id']} from an earlier run of the runner could not be settled: {err}")
            continue
        finally:
            session.close()
        log(f"Job {record['job_id']} from an earlier run of the runner is now {session.state.value}.")
        settled.append((record["job_id"], session.state))
    return settled
