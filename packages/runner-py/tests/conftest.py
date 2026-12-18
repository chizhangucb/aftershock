from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parent))

from job_api_double import API_KEY, JobApiTestDouble  # noqa: E402

from aftershock import Logger  # noqa: E402
from aftershock.bundle import list_bundles  # noqa: E402
from aftershock_runner.backends import Settings  # noqa: E402
from aftershock_runner.protocol import JobClient  # noqa: E402

TASK = "Pick up the tube by the cap and lift it"


@pytest.fixture(autouse=True)
def clean_env(monkeypatch, tmp_path):
    for name in ("AFTERSHOCK_URL", "AFTERSHOCK_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AFTERSHOCK_HOME", str(tmp_path / "home"))


@pytest.fixture
def double():
    server = JobApiTestDouble().start()
    yield server
    server.stop()


@pytest.fixture
def client(double):
    made = JobClient(double.url, API_KEY)
    yield made
    made.close()


@pytest.fixture
def settings(tmp_path):
    return Settings(home=tmp_path / "home")


def make_obs(i: int, cameras=("top", "wrist"), height=48, width=64) -> dict:
    obs = {"observation.state": np.arange(6, dtype=np.float32) + i}
    for n, name in enumerate(cameras):
        image = np.zeros((height, width, 3), dtype=np.uint8)
        image[:, :, n % 3] = (i * 10) % 256
        image[: height // 2, : width // 2] = 255 - (i * 10) % 256
        obs[f"observation.images.{name}"] = image
    return obs


def record(log: Logger, frames: int, human=range(0)) -> str:
    for i in range(frames):
        wanted = np.arange(6, dtype=np.float32) + i + 0.5
        is_human = i in human
        log.frame(make_obs(i), wanted + (0.25 if is_human else 0.0), driver="human" if is_human else "policy", policy_action=wanted)
    return log.end(outcome="success")


@pytest.fixture(scope="session")
def recorded(tmp_path_factory):
    """Three small episodes recorded with the SDK, never uploaded: a LeRobot dataset plus one bundle per episode.

    Returns {root, episodes: [{id, frames, files: {name: path}}]}. Episode lengths are 30, 20 and 16 frames.
    """
    root = tmp_path_factory.mktemp("recorded") / "ds"
    lengths = (30, 20, 16)
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        ids = [record(log, n) for n in lengths]
        bundles = {b.id: b for b in list_bundles(log.outbox)}
    episodes = []
    for episode_id, n in zip(ids, lengths):
        bundle = bundles[episode_id]
        episodes.append({"id": episode_id, "frames": n, "files": {f["name"]: bundle.path / f["name"] for f in bundle.manifest["files"]}})
    return {"root": root, "episodes": episodes}


def listing_episode(recorded_episode: dict, drive: list[dict] | None = None, **extra) -> dict:
    n = recorded_episode["frames"]
    return {
        "run_id": recorded_episode["id"],
        "task": TASK,
        "outcome": "autonomous_success",
        "fps": 30,
        "frames": n,
        "drive": drive or [{"kind": "policy", "start": 0, "end": n}],
        "subtask": [],
        "excluded": False,
        "flags": [],
        **extra,
    }


def job_body(**changes) -> dict:
    job_id = str(uuid.uuid4())
    body = {
        "id": job_id,
        "export": {"url": f"/api/v1/train-jobs/{job_id}/dataset"},
        "model": "pick-place r2",
        "base": {"name": "SmolVLA", "family": "smolvla", "hub_path": "lerobot/smolvla_base"},
        "method": "full",
        "steps": 20,
        "batch_size": 4,
        "holdout_fraction": 0.1,
        "data": {
            "pack_ids": ["p1"],
            "demo_dataset_ids": [],
            "options": {"trim_before_takeover_s": 0, "rescue_weight": 1, "include_recovery": True, "drop_intervention": False},
        },
    }
    body.update(changes)
    return body


REPO = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="session")
def live_app():
    """The real app: `next start` on a fresh seeded Postgres database with the fs file store, started for this test session.

    Yields {url, api_key, station, blob_dir, gate_password}. Nothing here stands in for the server.
    """
    if not (REPO / "apps" / "web" / "tests" / "server" / "live.ts").is_file():
        pytest.skip("the live suite needs the AfterShock repository around this package (apps/web)")
    if not os.environ.get("TEST_DATABASE_URL"):
        pytest.skip("the live suite needs TEST_DATABASE_URL, a Postgres 16 it may create a database in")
    if shutil.which("pnpm") is None:
        pytest.skip("the live suite needs pnpm and Node to start the app")
    # A throwaway gate password that exists only in this process tree. The Train routes sit behind the gate.
    password = secrets.token_urlsafe(24)
    app = subprocess.Popen(
        ["pnpm", "--silent", "--filter", "@aftershock/web", "live"],
        cwd=REPO, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True,
        # Its own port, so this suite and the logger's can run on one machine at once.
        env={**os.environ, "LIVE_GATE_PASSWORD": password, "LIVE_PORT": os.environ.get("RUNNER_LIVE_PORT", "4319")},
    )
    line = app.stdout.readline()
    if not line.startswith("{"):
        app.kill()
        pytest.fail(f"the app did not start: {line!r}")
    yield {**json.loads(line), "gate_password": password}
    app.stdin.close()
    app.wait(timeout=60)


def annotate_subtasks(root, per_frame: list[int], names: list[str]) -> None:
    """Give a recorded dataset the subtask column and name table that LeRobot's subtask annotation writes."""
    import pandas as pd
    import pyarrow as pa
    import pyarrow.parquet as pq

    (path,) = sorted((root / "data").glob("chunk-*/file-*.parquet"))
    table = pq.read_table(path)
    assert table.num_rows == len(per_frame)
    pq.write_table(table.append_column("subtask_index", pa.array(per_frame, type=pa.int64())), path)
    pd.DataFrame({"subtask_index": range(len(names))}, index=pd.Index(names, name="subtask")).to_parquet(root / "meta" / "subtasks.parquet")
    info = json.loads((root / "meta" / "info.json").read_text())
    info["features"]["subtask_index"] = {"dtype": "int64", "shape": [1], "names": None}
    (root / "meta" / "info.json").write_text(json.dumps(info, indent=4))
