"""The runner against the real AfterShock server: next start, Postgres and the fs file store, started by this test session.

The server is real and so is the runner: `aftershock-runner train --once` runs as its own process. The one stand-in is the
training program. tests/stub_lerobot_train.py is started in place of lerobot-train, so no model is trained here.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import conversation
import httpx
import pytest
from conftest import TASK, record

from aftershock import Logger
from aftershock.bundle import sha256_file
from aftershock.client import IngestClient

pytestmark = pytest.mark.live

STATION = "so101-01"
STUB = Path(__file__).parent / "stub_lerobot_train.py"


@pytest.fixture
def page(live_app):
    """The app as the signed-in page calls it."""
    with httpx.Client(base_url=live_app["url"], timeout=60.0) as http:
        login = http.post("/__login", data={"password": live_app["gate_password"]})
        assert login.status_code == 303, login.status_code
        yield http


def uploaded_runs(live_app, tmp_path, monkeypatch, model: str, lengths: tuple[int, ...]) -> list[str]:
    """Records episodes with the SDK, uploads them to the live server and returns their run ids in order."""
    monkeypatch.setenv("AFTERSHOCK_URL", live_app["url"])
    monkeypatch.setenv("AFTERSHOCK_API_KEY", live_app["api_key"])
    with Logger(station=STATION, task=TASK, root=tmp_path / model.replace(" ", "-"), model=model) as log:
        for n in lengths:
            record(log, n)
    client = IngestClient(live_app["url"], live_app["api_key"])
    try:
        (pack,) = [p for p in client.packs(STATION) if p["model"] == model]
    finally:
        client.close()
    assert len(pack["runs"]) == len(lengths)
    return [run["id"] for run in sorted(pack["runs"], key=lambda run: run["index"])]


def start_job(page, **body) -> dict:
    answer = page.post("/api/train/jobs", json={"id": conversation.new_uuid(), "base": "SmolVLA", "method": "full", **body})
    assert answer.status_code == 201, answer.text
    return answer.json()["job"]


def test_the_server_answers_the_shared_conversation(live_app, page, tmp_path, monkeypatch):
    wanted = conversation.load()["job"]
    (run_id,) = uploaded_runs(live_app, tmp_path, monkeypatch, "conversation source", (12,))
    job = start_job(
        page, name=wanted["model"], steps=wanted["steps"], batch_size=wanted["batch_size"], holdout_fraction=wanted["holdout_fraction"],
        data={"run_ids": [run_id], "options": wanted["options"]},
    )

    conversation.play(live_app["url"], live_app["api_key"], job["id"])

    after = conversation.load()["after"]
    read = page.get(f"/api/train/jobs/{job['id']}").json()
    assert read["job"]["state"] == "done"
    assert read["log"] == after["log_tail"]
    assert read["job"]["checkpoint"] == {
        "uri": after["checkpoint"]["uri"], "sizeBytes": after["checkpoint"]["size_bytes"], "sha256": after["checkpoint"]["sha256"]
    }


def test_train_once_takes_a_job_from_the_real_server_to_done(live_app, page, tmp_path, monkeypatch):
    run_ids = uploaded_runs(live_app, tmp_path, monkeypatch, "live train source", (30, 20, 16))
    job = start_job(page, name="live stub r1", steps=6, batch_size=2, holdout_fraction=0, data={"run_ids": run_ids})
    assert job["state"] == "queued" and job["blockedReason"] is None

    home = tmp_path / "home"
    done = subprocess.run(
        [sys.executable, "-m", "aftershock_runner.cli", "train", "--once", "--name", "live-test-runner", "--poll", "1", "--lerobot-train", str(STUB)],
        env={
            **os.environ, "AFTERSHOCK_URL": live_app["url"], "AFTERSHOCK_API_KEY": live_app["api_key"], "AFTERSHOCK_HOME": str(home),
            # The stub needs no base model; this keeps the runner from asking the Hub for its camera names.
            "HF_HUB_OFFLINE": "1",
        },
        capture_output=True, text=True, timeout=300,
    )
    assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-3000:]
    assert f"Claimed job {job['id']}: live stub r1." in done.stdout
    assert f"Job {job['id']} is done." in done.stdout

    read = page.get(f"/api/train/jobs/{job['id']}").json()
    got = read["job"]
    assert (got["state"], got["leased"], got["requeued"], got["failureReason"]) == ("done", False, 0, None)
    assert got["runner"]["name"] == "live-test-runner"
    assert got["progress"]["dataset"] == {"episodes": 3, "frames": 66, "heldout_episodes": 0, "heldout_frames": 0, "excluded_runs": 0}
    assert (got["progress"]["step"], got["progress"]["totalSteps"], got["progress"]["loss"]) == (6, 6, pytest.approx(1 / 6, abs=1e-3))
    assert read["loss"][-1] == {"step": 6, "loss": pytest.approx(1 / 6, abs=1e-3)}
    assert [e["seq"] for e in read["events"]] == list(range(read["events"][0]["seq"], read["events"][0]["seq"] + len(read["events"])))
    assert (read["events"][0]["state"], read["events"][-1]["state"]) == ("preparing", "done")
    assert any(line.startswith(f"$ {STUB} --dataset.repo_id=aftershock/live-stub-r1 ") for line in read["log"])

    checkpoint = Path(got["checkpoint"]["uri"])
    assert checkpoint.is_dir() and checkpoint.is_relative_to(home)
    assert got["checkpoint"]["sha256"] == sha256_file(checkpoint / "model.safetensors")
    assert got["checkpoint"]["sizeBytes"] == sum(f.stat().st_size for f in checkpoint.iterdir())

    state = page.get("/api/bootstrap").json()["state"]
    assert state["run"]["models"][0] == "live stub r1"
    assert json.loads((home / "runner" / "jobs" / f"{job['id']}.json").read_text())["state"] == "done"
