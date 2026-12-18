"""The job state machine and its events, against the job API test double (written from the contract; not the server)."""

import json
import time
import uuid

import pytest
from conftest import job_body, listing_episode
from job_api_double import API_KEY, JobApiTestDouble

from aftershock.client import Retry
from aftershock_runner.backends import Checkpoint, Estimate, Progress, TrainFailed, Validation
from aftershock_runner import job as jobs
from aftershock_runner.job import CANCELLED, IllegalTransition, JobLost, JobSession, Journal, State, recover, run_job
from aftershock_runner.machine import Gpu, Machine
from aftershock_runner.protocol import JobClient
from aftershock_runner.train import register_body, serve

CPU = Machine("box", ())
CHECKPOINT = Checkpoint("/models/pick-place-r2", 1234, "ab" * 32)


class FakeBackend:
    """Stands in for lerobot-train: yields the lines it was given."""

    name = "lerobot"

    def __init__(self, lines=(), fail=None, on_step=None):
        self.lines, self.fail, self.on_step = list(lines), fail, on_step
        self.stopped = False
        self.prepared = None

    def supports(self, job):
        return None

    def estimate(self, job, machine):
        return Estimate(None, None, "test")

    def dataset_repo_id(self, job):
        return "aftershock/test"

    def prepare(self, job, dataset_dir):
        self.prepared = dataset_dir

    def run(self, job):
        for line in self.lines:
            if self.on_step:
                self.on_step(line)
            yield line
        if self.fail:
            raise TrainFailed(self.fail)

    def stop(self):
        self.stopped = True

    def checkpoint(self):
        return CHECKPOINT

    def validate(self, job, val_dir, repo_id):
        return Validation(0.42, 16, "test note")


def claimed(double, client, recorded=None, listing=None, **job_changes) -> dict:
    """Queue a job on the double, register a runner and claim the job. Returns the raw job."""
    body = job_body(**job_changes)
    files = {e["id"]: e["files"] for e in recorded["episodes"]} if recorded else {}
    double.queue(body, listing or [], files)
    runner_id = client.register({"id": str(uuid.uuid4()), "name": "t", "host": "box", "gpus": [], "backends": ["lerobot"], "version": "0"})
    return client.claim(runner_id, str(uuid.uuid4()))


def session_for(double, client, tmp_path, **options) -> JobSession:
    raw = claimed(double, client)
    return JobSession(client, raw["id"], Journal.for_job(tmp_path / "home", raw["id"]), raw_job=raw, sleep=lambda s: None, **options)


def applied(double, job_id):
    return double.jobs[job_id]["applied"]


def test_events_carry_increasing_seq_and_fresh_ids(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    session.begin_preparing()
    session.begin_training(20)
    session.progress(Progress("step:20 loss:0.5", step=20, loss=0.5))
    session.finish(CHECKPOINT, Validation(0.25, 16, "n"))
    session.close()

    events = applied(double, session.job_id)
    assert [e["seq"] for e in events] == [1, 2, 3, 4]
    assert [e["state"] for e in events] == ["preparing", "training", "training", "done"]
    assert len({e["id"] for e in events}) == 4
    assert events[1] == {"id": events[1]["id"], "seq": 2, "state": "training", "step": 0, "total_steps": 20}
    assert events[3]["checkpoint"] == {"uri": "/models/pick-place-r2", "size_bytes": 1234, "sha256": "ab" * 32}
    assert events[3]["val_action_error"] == 0.25
    assert double.models == [{"name": "pick-place r2", "checkpoint": events[3]["checkpoint"], "pack": "Not run yet"}]
    assert session.state is State.DONE


def test_a_finished_job_accepts_no_further_move(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    session.fail("It broke.")
    with pytest.raises(IllegalTransition, match="failed cannot become training"):
        session.begin_training(10)
    session.close()


def test_training_cannot_start_before_preparing(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    with pytest.raises(IllegalTransition, match="claimed cannot become training"):
        session.begin_training(10)
    assert applied(double, session.job_id) == []
    session.close()


def test_an_event_whose_answer_was_lost_is_sent_again_and_applied_once(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    double.fail_next, double.fail_after_applying = 1, True

    session.begin_preparing()
    session.close()

    sent = [r["body"] for r in double.requests if r["path"].endswith("/events")]
    assert len(sent) == 2
    assert sent[0] == sent[1]
    assert [e["seq"] for e in applied(double, session.job_id)] == [1]


def test_a_503_is_retried_with_the_same_event(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    double.fail_next = 3

    session.begin_preparing()
    session.close()

    sent = [r["body"] for r in double.requests if r["path"].endswith("/events")]
    assert len(sent) == 4
    assert all(body == sent[0] for body in sent)
    assert len(applied(double, session.job_id)) == 1


def test_the_event_is_in_the_journal_before_it_is_sent(double, client, tmp_path):
    session = session_for(double, client, tmp_path, retry_for_s=0)
    double.fail_next = 5

    with pytest.raises(Retry):
        session.begin_preparing()
    session.close()

    record = session.journal.read()
    assert record["state"] == "claimed"
    assert record["pending"]["seq"] == 1
    assert record["pending"]["state"] == "preparing"


def test_log_lines_ride_on_the_next_event_at_most_50(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    for i in range(60):
        session.log(f"line {i}")
    session.begin_preparing()
    session.close()

    assert applied(double, session.job_id)[0]["log_lines"] == [f"line {i}" for i in range(10, 60)]


def test_progress_reports_step_loss_and_an_eta_from_the_measured_pace(double, client, tmp_path):
    now = [100.0]
    session = session_for(double, client, tmp_path, clock=lambda: now[0], heartbeat_s=1e9)
    session.begin_preparing()
    session.begin_training(100)
    for step, at in ((10, 110.0), (20, 130.0)):
        now[0] = at
        session.progress(Progress(f"step:{step}", step=step, loss=1.0 / step))
    session.close()

    last = applied(double, session.job_id)[-1]
    assert (last["step"], last["total_steps"], last["loss"]) == (20, 100, 0.05)
    assert last["eta_s"] == 160


def test_a_silent_job_keeps_its_lease_with_heartbeat_events(double, client, tmp_path):
    session = session_for(double, client, tmp_path, heartbeat_s=0.05)
    session.begin_preparing()
    deadline = time.monotonic() + 10
    while len(applied(double, session.job_id)) < 3 and time.monotonic() < deadline:
        time.sleep(0.02)
    session.close()

    events = applied(double, session.job_id)
    assert len(events) >= 3
    assert {e["state"] for e in events} == {"preparing"}
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))


def test_a_lapsed_lease_requeues_the_job_and_the_runner_stops_sending(tmp_path):
    now = [0.0]
    double = JobApiTestDouble(lease_s=120.0, clock=lambda: now[0]).start()
    client = JobClient(double.url, API_KEY)
    try:
        session = session_for(double, client, tmp_path, heartbeat_s=1e9)
        session.begin_preparing()
        now[0] = 119.0
        session.log("still here")
        session._move(State.PREPARING)
        now[0] = 119.0 + 121.0

        with pytest.raises(JobLost):
            session.begin_training(10)
        session.close()

        record = double.jobs[session.job_id]
        assert (record["status"], record["requeued"]) == ("queued", 1)
        assert session.state is State.LOST
        assert session.journal.read()["state"] == "lost"
        with pytest.raises(JobLost):
            session.fail("too late")
    finally:
        client.close()
        double.stop()


def test_run_job_takes_a_job_from_claim_to_done(double, client, settings, recorded):
    first, second, third = recorded["episodes"]
    raw = claimed(double, client, recorded, [listing_episode(first), listing_episode(second), listing_episode(third)], holdout_fraction=0.3)
    backend = FakeBackend([
        Progress("$ lerobot-train --steps=20", announce=True),
        *[Progress(f"config line {i}") for i in range(80)],
        Progress("step:10 loss:0.9", step=10, loss=0.9),
        Progress("step:20 loss:0.4", step=20, loss=0.4),
    ])
    printed = []

    state = run_job(client, raw, settings, CPU, lambda work: [backend], log=printed.append)

    assert state is State.DONE
    events = applied(double, raw["id"])
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
    assert [e["state"] for e in events][:2] == ["preparing", "preparing"]
    assert events[-1]["state"] == "done"
    assert events[0]["log_lines"] == ["This machine has no GPU. SmolVLA will train on the CPU, which is slow.", "Backend: lerobot."]
    prepared = next(e for e in events if "dataset" in e)
    assert prepared["dataset"] == {"episodes": 2, "frames": 50, "heldout_episodes": 1, "heldout_frames": 16, "excluded_runs": 0}
    assert "Training data: 2 episodes, 50 frames. Held out for validation: 1 episode, 16 frames." in prepared["log_lines"]
    # The command the runner started reaches the server and the terminal although 80 lines of output follow it.
    assert ["$ lerobot-train --steps=20"] in [e.get("log_lines") for e in events]
    assert "$ lerobot-train --steps=20" in printed
    assert "config line 3" not in printed
    assert events[-1]["checkpoint"] == CHECKPOINT.wire()
    assert events[-1]["val_action_error"] == 0.42
    assert (events[-1]["step"], events[-1]["total_steps"], events[-1]["loss"]) == (20, 20, 0.4)
    assert double.jobs[raw["id"]]["status"] == "done"
    assert [m["name"] for m in double.models] == ["pick-place r2"]
    assert backend.prepared == settings.home / "runner" / "work" / raw["id"] / "data" / "train"
    assert Journal.unfinished(settings.home) == []


def test_a_training_program_that_dies_fails_the_job_with_its_reason_and_makes_no_model(double, client, settings, recorded):
    raw = claimed(double, client, recorded, [listing_episode(recorded["episodes"][2])])
    backend = FakeBackend([Progress("step:1 loss:2.0", step=1, loss=2.0)], fail="lerobot-train stopped with exit code 1. RuntimeError: out of memory")

    state = run_job(client, raw, settings, CPU, lambda work: [backend])

    last = applied(double, raw["id"])[-1]
    assert state is State.FAILED
    assert (last["state"], last["reason"]) == ("failed", "lerobot-train stopped with exit code 1. RuntimeError: out of memory")
    assert double.models == []
    assert backend.stopped


def test_the_memory_guard_fails_the_job_before_anything_is_downloaded(double, client, settings):
    raw = claimed(double, client, base={"name": "pi0.5", "family": "pi05"}, method="full")
    machine = Machine("box", (Gpu("NVIDIA GeForce RTX 4090", 24.0, 23.7),))

    state = run_job(client, raw, settings, machine, lambda work: pytest.fail("no backend may be built for a refused job"))

    events = applied(double, raw["id"])
    assert state is State.FAILED
    assert len(events) == 1
    assert events[0]["seq"] == 1
    assert events[0]["reason"] == (
        "A full fine-tune of pi0.5 needs over 70 GB of free GPU memory. This machine has 23 GB free. Use LoRA, or a larger GPU."
    )
    assert [r["path"] for r in double.requests if r["method"] == "GET"] == []
    assert double.models == []


def test_a_job_no_backend_supports_fails_with_the_backends_reasons(double, client, settings):
    raw = claimed(double, client)

    class Unsupporting(FakeBackend):
        def supports(self, job):
            return "lerobot-train was not found."

    state = run_job(client, raw, settings, CPU, lambda work: [Unsupporting()])

    assert state is State.FAILED
    assert applied(double, raw["id"])[-1]["reason"] == "lerobot-train was not found."


def test_cancel_from_the_server_stops_training_and_reports_it(double, client, settings, recorded, monkeypatch):
    # Steps arrive faster than the 2 s the runner leaves between progress events; report each one here.
    monkeypatch.setattr(jobs, "PROGRESS_EVERY_S", 0.0)
    raw = claimed(double, client, recorded, [listing_episode(recorded["episodes"][2])])
    steps = [Progress(f"step:{i} loss:1.0", step=i, loss=1.0) for i in range(1, 20)]
    backend = FakeBackend(steps, on_step=lambda line: double.cancel(raw["id"]) if line.step == 3 else None)

    state = run_job(client, raw, settings, CPU, lambda work: [backend])

    events = applied(double, raw["id"])
    assert state is State.CANCELLED
    assert backend.stopped
    assert (events[-1]["state"], events[-1]["reason"]) == ("failed", CANCELLED)
    assert max(e.get("step", 0) for e in events) < 19
    assert double.models == []


def test_a_server_that_stays_unreachable_leaves_the_event_for_the_next_start(double, client, settings, recorded):
    raw = claimed(double, client, recorded, [listing_episode(recorded["episodes"][2])])

    def go_dark(line):
        if line.step == 20:
            double.fail_next = 1000

    backend = FakeBackend([Progress("step:20 loss:0.4", step=20, loss=0.4)], on_step=go_dark)

    state = run_job(client, raw, settings, CPU, lambda work: [backend], retry_for_s=0)

    assert state is State.TRAINING
    assert backend.stopped
    assert "failed" not in [r["body"]["state"] for r in double.requests if r["path"].endswith("/events")]
    pending = Journal.for_job(settings.home, raw["id"]).read()["pending"]
    assert (pending["state"], pending["step"]) == ("training", 20)

    double.fail_next = 0
    assert recover(client, settings.home) == [(raw["id"], State.FAILED)]
    assert applied(double, raw["id"])[-1]["reason"] == "The runner was stopped while the job was training. The job did not finish. Queue it again."


def test_a_malformed_job_is_failed_not_left_leased(double, client, settings):
    raw = claimed(double, client, steps="many")

    state = run_job(client, raw, settings, CPU, lambda work: [FakeBackend()])

    assert state is State.FAILED
    assert "not a valid job" in applied(double, raw["id"])[-1]["reason"]
    assert double.jobs[raw["id"]]["status"] == "failed"


def test_restart_fails_a_job_the_last_process_left_in_training(double, client, tmp_path):
    session = session_for(double, client, tmp_path)
    session.begin_preparing()
    session.begin_training(100)
    session.close()
    # The process dies here. A new one starts with only the journal.

    settled = recover(client, tmp_path / "home")

    assert settled == [(session.job_id, State.FAILED)]
    last = applied(double, session.job_id)[-1]
    assert (last["seq"], last["state"]) == (3, "failed")
    assert last["reason"] == "The runner was stopped while the job was training. The job did not finish. Queue it again."
    assert double.jobs[session.job_id]["status"] == "failed"
    assert Journal.unfinished(tmp_path / "home") == []
    assert recover(client, tmp_path / "home") == []


def test_restart_resends_a_done_event_that_was_on_its_way_and_the_model_exists_once(double, client, tmp_path):
    session = session_for(double, client, tmp_path, retry_for_s=0)
    session.begin_preparing()
    session.begin_training(10)
    double.fail_next, double.fail_after_applying = 1, True
    with pytest.raises(Retry):
        session.finish(CHECKPOINT, None)
    session.close()
    assert session.journal.read()["pending"]["state"] == "done"

    settled = recover(client, tmp_path / "home")

    assert settled == [(session.job_id, State.DONE)]
    done = [r["body"] for r in double.requests if r["path"].endswith("/events") and r["body"]["state"] == "done"]
    assert len(done) == 2 and done[0] == done[1]
    assert len(double.models) == 1
    assert [e["state"] for e in applied(double, session.job_id)] == ["preparing", "training", "done"]


def test_restart_leaves_a_job_alone_once_its_lease_is_gone(tmp_path):
    now = [0.0]
    double = JobApiTestDouble(clock=lambda: now[0]).start()
    client = JobClient(double.url, API_KEY)
    try:
        session = session_for(double, client, tmp_path)
        session.begin_preparing()
        session.close()
        now[0] = 500.0

        assert recover(client, tmp_path / "home") == [(session.job_id, State.LOST)]
        assert double.jobs[session.job_id]["status"] == "queued"
    finally:
        client.close()
        double.stop()


def test_register_sends_the_contract_fields(settings, tmp_path):
    machine = Machine("gpu-box", (Gpu("NVIDIA A100-SXM4-80GB", 80.0, 79.1),))
    body = register_body(settings, machine, "lab runner")
    again = register_body(settings, machine, "lab runner")

    assert set(body) == {"id", "name", "host", "gpus", "backends", "version"}
    assert body["gpus"] == [{"name": "NVIDIA A100-SXM4-80GB", "memory_total_gb": 80.0, "memory_free_gb": 79.1}]
    assert (body["name"], body["host"], body["version"]) == ("lab runner", "gpu-box", "0.1.0")
    assert "openpi" not in body["backends"]
    assert body["id"] == again["id"]
    assert json.loads((settings.home / "runner" / "runner.json").read_text()) == {"id": body["id"]}


def test_serve_once_registers_polls_until_a_job_appears_and_runs_it(double, client, settings):
    body = job_body(base={"name": "pi0.5", "family": "pi05"}, method="lora")
    naps = []

    def nap(seconds):
        naps.append(seconds)
        if len(naps) == 2:
            double.queue(body, [], {})

    code = serve(client, settings, name="t", once=True, poll_s=7.0, log=lambda line: None, sleep=nap)

    paths = [r["path"] for r in double.requests]
    assert paths[0] == "/api/v1/runner/register"
    assert paths[1:4] == ["/api/v1/runner/claim"] * 3
    assert naps == [7.0, 7.0]
    claims = [r["body"] for r in double.requests if r["path"] == "/api/v1/runner/claim"]
    assert all(set(c) == {"id", "runner_id"} for c in claims)
    assert len({c["id"] for c in claims}) == 3
    assert code == 1
    assert applied(double, body["id"])[-1]["state"] == "failed"
