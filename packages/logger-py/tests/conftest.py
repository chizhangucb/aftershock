from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parent))

from contract_double import API_KEY, ContractTestDouble  # noqa: E402

TASK = "Pick up the tube by the cap and lift it"

HUB_REPOS = {
    "so101": "lerobot/svla_so101_pickplace",
    "dagger": "makermods/rollout_correction_smolvla_3cam_blue_cube_orange_tray_20260824_205123",
    "corrupt": "digas99/rollout_corrections_smolvla_so101_screwdriver_box",
}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch, tmp_path):
    for name in ("AFTERSHOCK_URL", "AFTERSHOCK_API_KEY", "VERCEL_AUTOMATION_BYPASS_SECRET"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AFTERSHOCK_HOME", str(tmp_path / "home"))


@pytest.fixture
def double():
    server = ContractTestDouble().start()
    yield server
    server.stop()


@pytest.fixture
def online(double, monkeypatch):
    monkeypatch.setenv("AFTERSHOCK_URL", double.url)
    monkeypatch.setenv("AFTERSHOCK_API_KEY", API_KEY)
    return double


def make_obs(i: int, cameras=("top", "wrist"), height=48, width=64) -> dict:
    obs = {"observation.state": np.arange(6, dtype=np.float32) + i}
    for n, name in enumerate(cameras):
        image = np.zeros((height, width, 3), dtype=np.uint8)
        image[:, :, n % 3] = (i * 10) % 256
        image[: height // 2, : width // 2] = 255 - (i * 10) % 256
        obs[f"observation.images.{name}"] = image
    return obs


def record(log, frames: int = 12, human=range(0), outcome: str = "success", policy: bool = True, cameras=("top", "wrist")) -> str:
    for i in range(frames):
        policy_action = np.full(6, i, dtype=np.float32)
        is_human = i in human
        log.frame(
            make_obs(i, cameras),
            policy_action + (0.5 if is_human else 0.0),
            driver="human" if is_human else "policy",
            policy_action=policy_action if policy else None,
        )
    return log.end(outcome=outcome)


def hub_fixture(key: str) -> Path:
    """A real dataset from the Hub: the pre-downloaded copy, or an anonymous download."""
    repo_id = HUB_REPOS[key]
    base = os.environ.get("AFTERSHOCK_HUB_FIXTURES")
    if base:
        path = Path(base) / repo_id.replace("/", "__")
        if path.is_dir():
            return path
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(repo_id, repo_type="dataset", token=False))


REPO = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="session")
def live_app():
    """The real app: `next start` on a fresh seeded Postgres database with the fs file store, started for this test session.

    Yields {url, api_key, station, blob_dir}. Nothing here stands in for the server.
    """
    if not (REPO / "apps" / "web" / "tests" / "server" / "live.ts").is_file():
        pytest.skip("the live suite needs the AfterShock repository around this package (apps/web)")
    if not os.environ.get("TEST_DATABASE_URL"):
        pytest.skip("the live suite needs TEST_DATABASE_URL, a Postgres 16 it may create a database in")
    if shutil.which("pnpm") is None:
        pytest.skip("the live suite needs pnpm and Node to start the app")
    app = subprocess.Popen(
        ["pnpm", "--silent", "--filter", "@aftershock/web", "live"],
        cwd=REPO, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True,
    )
    line = app.stdout.readline()
    if not line.startswith("{"):
        app.kill()
        pytest.fail(f"the app did not start: {line!r}")
    yield json.loads(line)
    app.stdin.close()
    app.wait(timeout=60)


@pytest.fixture
def live(live_app, monkeypatch):
    monkeypatch.setenv("AFTERSHOCK_URL", live_app["url"])
    monkeypatch.setenv("AFTERSHOCK_API_KEY", live_app["api_key"])
    return live_app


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
