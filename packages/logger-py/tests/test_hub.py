"""Real datasets from the Hugging Face Hub. The server side is the contract test double."""

import importlib.util
import json
import re
import time
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import pytest
from conftest import HUB_REPOS, hub_fixture, make_obs
from contract_double import API_KEY

from aftershock import Logger
from aftershock.bundle import State, list_bundles
from aftershock.cli import main
from aftershock.client import IngestClient
from aftershock.errors import DatasetError
from aftershock.export import export_pack
from aftershock.hub import import_dataset, parse_episodes, revision_of
from aftershock.uploader import run_pass
from aftershock.v3 import V3Dataset
from aftershock.video import probe

SO101_TASK = "pink lego brick into the transparent box"
PLAN = {"human": range(100, 160), "policy_action": True, "unstable": False}


def _example(name: str):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().parents[1] / "examples" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


replay = _example("replay_so101")


def test_parse_episodes():
    assert parse_episodes("0,3-5,3") == [0, 3, 4, 5]
    assert parse_episodes(None) is None


def test_the_revision_of_a_dataset_is_the_hub_commit_its_snapshot_is_at(tmp_path):
    snapshot = tmp_path / "datasets--lerobot--svla_so101_pickplace" / "snapshots" / "2f1e9c0a"
    assert revision_of(snapshot) == "2f1e9c0a"
    assert revision_of(tmp_path / "my_dataset") is None


def test_a_v21_dataset_prints_the_official_converter_step(tmp_path, capsys):
    (tmp_path / "meta").mkdir()
    (tmp_path / "meta" / "info.json").write_text(json.dumps({"codebase_version": "v2.1", "fps": 30, "features": {}}))

    code = main(["import-hub", "someone/old_dataset", "--station", "so101-01", "--local", str(tmp_path), "--dry-run"])

    assert code == 1
    err = capsys.readouterr().err
    assert "older v2.1 format" in err
    assert "python -m lerobot.scripts.convert_dataset_v21_to_v30 --repo-id=someone/old_dataset" in err


@pytest.mark.hub
def test_so101_demos_import_as_human_driven_runs_with_their_task(tmp_path, double):
    root = hub_fixture("so101")
    outbox = tmp_path / "outbox"

    made = import_dataset(root, HUB_REPOS["so101"], outbox, station="so101-01", episodes=[0, 1, 2])

    assert [b.manifest["frames"] for b in made] == [303, 266, 230]
    first = made[0]
    assert first.episode["start"]["task"] == SO101_TASK
    assert first.episode["start"]["source"] == "import"
    # The fixture is a Hub snapshot unless AFTERSHOCK_HUB_FIXTURES points at a plain copy, which has no revision.
    revision = revision_of(root)
    assert first.episode["start"]["source_ref"] == f"lerobot/svla_so101_pickplace{'@' + revision if revision else ''}#0"
    assert first.episode["start"]["cameras"] == [
        {"name": "up", "width": 640, "height": 480},
        {"name": "side", "width": 640, "height": 480},
    ]
    assert first.manifest["drivers"] == [["human", 0, 303]]
    assert first.manifest["fps_measured"] == {"mean": 30.0, "min": 30.0, "max": 30.0}
    assert first.manifest["has_policy_action"] is False
    # How the six joints of this real episode moved, in the dataset's degrees: the sum of every step, and the jerk at 30 fps.
    assert first.manifest["quality_stats"] == pytest.approx({"movement_sum": 721.407695, "jerk_rms": 8832.975003}, rel=1e-6)
    assert first.episode["start"]["features"]["observation.state"] == {
        "dtype": "float32",
        "shape": [6],
        "names": ["shoulder_pan.pos", "shoulder_lift.pos", "elbow_flex.pos", "wrist_flex.pos", "wrist_roll.pos", "gripper.pos"],
    }
    assert [(c["name"], c["codec"], c["frames"]) for c in first.manifest["cameras"]] == [("up", "h264", 303), ("side", "h264", 303)]
    table = pq.read_table(first.path / "frames.parquet")
    source = V3Dataset.open(root)
    assert table["observation.state"].to_pylist() == source.rows(source.episodes()[0])["observation.state"].to_pylist()
    assert table["policy_action"].null_count == 303

    result = run_pass(outbox, IngestClient(double.url, API_KEY))

    assert len(result.ended) == 3
    runs = list(double.runs.values())
    assert [r["frames"] for r in runs] == [303, 266, 230]
    assert {r["outcome"] for r in runs} == {"completed_with_help"}
    assert runs[0]["drive"] == [{"kind": "correction", "start": 0, "end": 303}]
    assert runs[0]["task"] == SO101_TASK
    assert made[0].read_state()["check"]["reasons"] == [
        "The episode has no policy action.",
        'The station has no camera named "up". It has: top, side, wrist.',
    ]

    again = import_dataset(root, HUB_REPOS["so101"], outbox, station="so101-01", episodes=[0, 1, 2])
    assert [b.id for b in again] == [b.id for b in made]
    run_pass(outbox, IngestClient(double.url, API_KEY))
    assert len(double.runs) == 3


@pytest.mark.hub
def test_a_dagger_dataset_imports_its_intervention_column_as_rescue_segments(tmp_path, double):
    root = hub_fixture("dagger")
    outbox = tmp_path / "outbox"

    made = import_dataset(root, HUB_REPOS["dagger"], outbox, station="so101-01", episodes=[0, 1], driver="policy")

    assert [b.manifest["frames"] for b in made] == [214, 214]
    assert made[0].manifest["drivers"] == [["human", 0, 214]]
    assert sorted(c["name"] for c in made[0].manifest["cameras"]) == ["front", "top", "wrist"]
    assert made[0].episode["start"]["task"] == "Pick up blue cube and place in orange box"
    table = pq.read_table(made[0].path / "frames.parquet")
    assert table["intervention"].to_pylist() == [True] * 214
    assert table["driver"].to_pylist() == ["human"] * 214

    run_pass(outbox, IngestClient(double.url, API_KEY))
    assert [r["drive"] for r in double.runs.values()] == [[{"kind": "correction", "start": 0, "end": 214}]] * 2


@pytest.mark.hub
def test_a_dataset_pushed_without_finalize_fails_with_a_readable_message(tmp_path, capsys):
    root = hub_fixture("corrupt")

    with pytest.raises(DatasetError) as err:
        import_dataset(root, HUB_REPOS["corrupt"], tmp_path / "outbox", station="so101-01")
    assert "is incomplete: meta/info.json counts 12 episodes but the episode index lists 8" in str(err.value)
    assert "finalize()" in str(err.value)
    assert list_bundles(tmp_path / "outbox") == []

    code = main(["import-hub", HUB_REPOS["corrupt"], "--station", "so101-01", "--local", str(root), "--dry-run"])
    assert code == 1
    # A fresh download prints its progress bar to stderr first.
    assert capsys.readouterr().err.splitlines()[-1].startswith(f"aftershock: The dataset at {root} is incomplete")


@pytest.mark.hub
def test_import_hub_downloads_one_episode_anonymously_from_the_hub(tmp_path, monkeypatch, capsys):
    """Always goes to huggingface.co, also when AFTERSHOCK_HUB_FIXTURES is set."""
    monkeypatch.setenv("HF_HOME", str(tmp_path / "hf"))
    outbox = tmp_path / "outbox"

    code = main(["import-hub", HUB_REPOS["dagger"], "--station", "so101-01", "--episodes", "3", "--dry-run", "--root", str(outbox)])

    assert code == 0
    assert capsys.readouterr().out == (
        'driver: from the "intervention" column (true means a human drove)\n'
        'outcome: the dataset has no outcome, so every episode is imported as "success"\n'
        f"1 episodes prepared in {outbox}\n"
    )
    made = list_bundles(outbox)[0]
    # Downloaded from the Hub, so the reference carries the commit the snapshot is at.
    assert re.fullmatch(re.escape(HUB_REPOS["dagger"]) + r"@[0-9a-f]{40}#3", made.episode["start"]["source_ref"])
    assert made.manifest["frames"] == 179
    assert made.manifest["drivers"] == [["human", 0, 179]]


def test_a_data_file_without_a_footer_is_named_in_the_error(tmp_path):
    from conftest import TASK, record

    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=6)
    data = root / "data" / "chunk-000" / "file-000.parquet"
    data.write_bytes(data.read_bytes()[:-64])

    with pytest.raises(DatasetError) as err:
        import_dataset(root, "me/mine", tmp_path / "outbox", station="so101-01")
    assert "data/chunk-000/file-000.parquet is not a complete parquet file" in str(err.value)
    assert list_bundles(tmp_path / "outbox") == []


class Clock:
    """A clock the test moves by hand, so the pacer's schedule is checked to the microsecond on any machine."""

    def __init__(self):
        self.now = 100.0

    def read(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def paced(stall_at: int, frames: int = 60) -> list[float]:
    """The intervals between steps of a 30 fps loop whose step `stall_at` takes 0.25 s to get its frame."""
    clock = Clock()
    pacer = replay.Pacer(clock.read, clock.sleep)
    stepped = []
    for i in range(frames):
        if i == stall_at:
            clock.sleep(0.25)
        pacer.wait(1 / 30)
        stepped.append(clock.now)
    return [round(b - a, 6) for a, b in zip(stepped, stepped[1:])]


def test_the_replay_clock_starts_at_the_first_frame_however_long_it_took_to_arrive():
    """Opening the videos of a cold dataset takes a while. Counted in, it made the first second read 40 fps."""
    assert paced(stall_at=0) == [round(1 / 30, 6)] * 59


def test_a_replay_that_stalls_shows_one_long_interval_and_does_not_make_up_for_it_in_a_burst():
    assert paced(stall_at=40) == [round(1 / 30, 6)] * 39 + [0.25] + [round(1 / 30, 6)] * 19


def test_the_replay_loop_logs_every_step_through_the_logger(tmp_path):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=SO101_TASK, root=root, upload=False) as log:
        assert replay.play(log, ((make_obs(i), np.full(6, i, dtype=np.float32)) for i in range(12)), 30, {**PLAN, "human": range(4, 8)}) == 12
        log.end(outcome="success")
    assert list_bundles(root / "outbox")[0].manifest["drivers"] == [["policy", 0, 4], ["human", 4, 4], ["policy", 8, 4]]


@pytest.mark.hub
def test_a_three_episode_so101_session_replayed_through_the_logger(tmp_path, online, capsys):
    """B1 live proof with recorded data: real SO-101 joints and camera frames go through Logger.frame."""
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    source = V3Dataset.open(hub_fixture("so101"))
    root = tmp_path / "ds"
    lengths = []
    with Logger(station="so101-01", task=SO101_TASK, root=root, robot_type="so101_follower") as log:
        for ref in source.episodes()[:3]:
            # Played back at the recorded 30 fps by the example's own loop, because the Check judges the measured frame rate.
            # The dataset holds the action that was sent. The replay treats it as the policy's wish and perturbs it where a
            # human is said to have taken over. It also renames the overhead camera "up" to the station's "top".
            replay.play(log, replay.frames(source, ref), source.fps, PLAN)
            log.end(outcome="success")
            lengths.append(ref.length)

    assert lengths == [303, 266, 230]
    ds = LeRobotDataset("aftershock/so101-01", root=root)
    assert (ds.num_episodes, ds.num_frames) == (3, 799)
    assert "intervention" in ds.meta.features and "policy_action" in ds.meta.features
    item = ds[120]
    assert bool(item["intervention"]) is True
    assert item["policy_action"].tolist() == pytest.approx(source.rows(source.episodes()[0])["action"][120].as_py())
    assert item["action"].tolist() == pytest.approx([a + 1.0 for a in item["policy_action"].tolist()])
    assert tuple(item["observation.images.top"].shape) == (3, 480, 640)
    assert probe(root / "videos/observation.images.top/chunk-000/file-000.mp4").codec == "h264"

    assert [b.state for b in list_bundles(root / "outbox")] == [State.ENDED] * 3
    runs = list(online.runs.values())
    assert [r["frames"] for r in runs] == [303, 266, 230]
    assert runs[0]["drive"] == [
        {"kind": "policy", "start": 0, "end": 100},
        {"kind": "correction", "start": 100, "end": 160},
        {"kind": "policy", "start": 160, "end": 303},
    ]
    assert main(["check", "--station", "so101-01"]) == 0
    assert capsys.readouterr().out.strip() == (
        "✓ Last episode had every field: cameras, joints, who drove, policy action, outcome."
    )


@pytest.mark.hub
def test_import_then_export_loads_with_lerobot(tmp_path, double):
    """B2 round trip with one public SO-101 dataset: Hub -> import -> (test double) -> export -> LeRobotDataset."""
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    root = hub_fixture("so101")
    outbox = tmp_path / "outbox"
    import_dataset(root, HUB_REPOS["so101"], outbox, station="so101-01", episodes=[0, 1, 2])
    client = IngestClient(double.url, API_KEY)
    run_pass(outbox, client)
    pack_id = next(iter(double.packs.values()))["id"]

    done = export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "export")

    ds = LeRobotDataset(done.repo_id, root=done.root)
    assert (ds.num_episodes, ds.num_frames, ds.fps) == (3, 799, 30)
    assert bool(ds[0]["intervention"]) is True
    assert ds[0]["task"] == SO101_TASK
    source = V3Dataset.open(root)
    assert ds[302]["observation.state"].tolist() == pytest.approx(source.rows(source.episodes()[0])["observation.state"][302].as_py())
    assert bool(ds[302]["next.success"]) is True
    assert tuple(ds[798]["observation.images.side"].shape) == (3, 480, 640)
