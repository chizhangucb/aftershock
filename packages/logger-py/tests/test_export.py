import json

import numpy as np
import pytest
from conftest import TASK, make_obs, record
from contract_double import API_KEY

from aftershock import Logger
from aftershock.client import IngestClient
from aftershock.errors import AftershockError
from aftershock.export import export_pack


@pytest.fixture
def pack(tmp_path, online):
    """Two logged episodes, uploaded to the contract test double. Returns (client, pack id, run ids)."""
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds") as log:
        record(log, frames=12, human=range(4, 8), outcome="success")
        record(log, frames=10, outcome="failure", policy=False)
    only = next(iter(online.packs.values()))
    return IngestClient(online.url, API_KEY), only["id"], [r["id"] for r in only["runs"]]


def load(done):
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    return LeRobotDataset(done.repo_id, root=done.root)


def test_an_exported_pack_loads_with_lerobot_and_carries_the_extra_columns(tmp_path, pack):
    client, pack_id, _ = pack

    done = export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "out")

    assert (done.episodes, done.frames) == (2, 22)
    ds = load(done)
    assert (ds.num_episodes, ds.num_frames) == (2, 22)
    assert sorted(ds.meta.features) == [
        "action", "driver", "episode_index", "frame_index", "index", "intervention", "next.success",
        "observation.images.top", "observation.images.wrist", "observation.state", "policy_action",
        "subtask_index", "task_index", "timestamp",
    ]
    assert [bool(ds[i]["intervention"]) for i in range(12)] == [False] * 4 + [True] * 4 + [False] * 4
    assert [ds[i]["driver"] for i in (3, 4)] == ["policy", "human"]
    assert ds[5]["policy_action"].tolist() == [5.0] * 6
    assert ds[5]["action"].tolist() == [5.5] * 6
    assert ds[5]["observation.state"].tolist() == [5.0, 6.0, 7.0, 8.0, 9.0, 10.0]
    assert bool(np.isnan(ds[15]["policy_action"].numpy()).all())
    assert int(ds[0]["subtask_index"]) == -1
    assert [bool(ds[i]["next.success"]) for i in (10, 11, 21)] == [False, True, False]
    assert ds[0]["task"] == TASK

    sidecar = [json.loads(line) for line in (done.root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]
    assert [(r["episode_outcome"], r["outcome"]) for r in sidecar] == [("success", "completed_with_help"), ("failure", "failed")]


def test_segments_edited_in_review_replace_what_the_logger_sent(tmp_path, pack, online):
    client, pack_id, run_ids = pack
    online.runs[run_ids[0]]["drive"] = [
        {"kind": "policy", "start": 0, "end": 2},
        {"kind": "recovery", "start": 2, "end": 5},
        {"kind": "correction", "start": 5, "end": 9},
        {"kind": "policy", "start": 9, "end": 12},
    ]
    online.runs[run_ids[0]]["subtask"] = [
        {"label": "reach", "start": 0, "end": 6},
        {"label": "grasp", "start": 6, "end": 12},
    ]

    done = export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "out")

    ds = load(done)
    assert [bool(ds[i]["intervention"]) for i in range(12)] == [False] * 2 + [True] * 7 + [False] * 3
    assert [int(ds[i]["subtask_index"]) for i in range(12)] == [0] * 6 + [1] * 6
    assert int(ds[12]["subtask_index"]) == -1
    assert json.loads((done.root / "meta" / "aftershock_subtasks.json").read_text()) == {"labels": ["reach", "grasp"]}


def sidecar_of(done):
    return [json.loads(line) for line in (done.root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]


def test_failure_events_the_logger_sent_are_exported_with_each_episode(tmp_path, online):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds") as log:
        for i in range(12):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32), policy_action=np.full(6, i, dtype=np.float32))
            if i == 5:
                log.failure_event("wrong_grasp")
            if i == 9:
                log.failure_event("drop")
        log.end("failure")
        record(log, frames=10)
    only = next(iter(online.packs.values()))

    done = export_pack(IngestClient(online.url, API_KEY), station="so101-01", pack_id=only["id"], out=tmp_path / "out")

    assert [(r["outcome"], r["frames"], r["failure_events"]) for r in sidecar_of(done)] == [
        ("failed", 12, [{"kind": "wrong_grasp", "frame": 5}, {"kind": "drop", "frame": 9}]),
        ("autonomous_success", 10, []),
    ]


def test_exported_failure_events_are_the_ones_review_left_and_count_from_the_start_of_each_kept_stretch(tmp_path, pack, online):
    client, pack_id, run_ids = pack
    # As GET /runs/{id} answers after a person moved one event, added two and a training job left frames 4 to 8 out.
    online.runs[run_ids[0]]["events"] = [{"kind": "collision", "frame": 2}, {"kind": "drop", "frame": 5}, {"kind": "wrong_grasp", "frame": 9}]
    online.runs[run_ids[0]]["drop"] = [{"start": 4, "end": 8}]

    done = export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "out")

    assert [(r["run_id"], r["frames"], r.get("from_frame"), r["failure_events"]) for r in sidecar_of(done)] == [
        (run_ids[0], 4, 0, [{"kind": "collision", "frame": 2}]),
        (run_ids[0], 4, 8, [{"kind": "wrong_grasp", "frame": 1}]),
        (run_ids[1], 10, None, []),
    ]


def test_drop_intervention_leaves_the_column_out(tmp_path, pack):
    client, pack_id, _ = pack
    done = export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "out", drop_intervention=True)
    ds = load(done)
    assert "intervention" not in ds.meta.features
    assert "intervention" not in ds[0]
    assert ds.num_frames == 22


def test_the_printed_commands_name_the_exported_dataset(tmp_path, pack):
    client, pack_id, _ = pack
    out = tmp_path / "out"
    done = export_pack(client, station="so101-01", pack_id=pack_id, out=out)
    name = f"pack-{pack_id[:8]}"
    assert done.commands() == (
        "Train SmolVLA with LeRobot:\n"
        f"  lerobot-train --dataset.repo_id=aftershock/{name} --dataset.root={out} "
        "--policy.path=lerobot/smolvla_base --policy.push_to_hub=false "
        f"--output_dir=outputs/train/{name} --job_name={name}\n"
        "\n"
        "Train pi0.5 with openpi (in your openpi checkout, after pointing a TrainConfig's LeRobot data config\n"
        f'at repo_id "aftershock/{name}" stored in {out}):\n'
        "  uv run scripts/compute_norm_stats.py --config-name <your_config>\n"
        f"  uv run scripts/train.py <your_config> --exp-name={name}"
    )


def test_an_unknown_pack_lists_the_packs_that_exist(tmp_path, pack):
    client, pack_id, _ = pack
    with pytest.raises(AftershockError) as err:
        export_pack(client, station="so101-01", pack_id="nope", out=tmp_path / "out")
    assert str(err.value) == f"The station has no pack with id nope. Its packs: {pack_id}."


def test_export_refuses_to_write_into_a_directory_with_files(tmp_path, pack):
    client, pack_id, _ = pack
    (tmp_path / "out").mkdir()
    (tmp_path / "out" / "notes.txt").write_text("mine")
    with pytest.raises(AftershockError, match="is not empty"):
        export_pack(client, station="so101-01", pack_id=pack_id, out=tmp_path / "out")
    assert (tmp_path / "out" / "notes.txt").read_text() == "mine"
