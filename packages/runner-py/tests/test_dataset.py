import json

import pyarrow.parquet as pq
import pytest
from conftest import job_body, listing_episode

from aftershock.errors import AftershockError
from aftershock.export import BuildOptions, kept_pieces, plan_frames
from aftershock_runner.dataset import build, split_holdout
from aftershock_runner.protocol import DataOptions

DRIVE = [
    {"kind": "policy", "start": 0, "end": 10},
    {"kind": "recovery", "start": 10, "end": 14},
    {"kind": "correction", "start": 14, "end": 20},
    {"kind": "policy", "start": 20, "end": 30},
]


def kept(keep):
    return [i for i, k in enumerate(keep) if k]


def test_no_options_keeps_every_frame_at_weight_one():
    keep, weight = plan_frames(DRIVE, 30, 30, BuildOptions())
    assert keep == [True] * 30
    assert weight == [1.0] * 30


def test_trim_drops_the_policy_frames_before_the_takeover_only():
    keep, _ = plan_frames(DRIVE, 30, 30, BuildOptions(trim_before_takeover_s=0.1))
    assert kept(keep) == [0, 1, 2, 3, 4, 5, 6, *range(10, 30)]


def test_trim_longer_than_the_run_stops_at_frame_zero():
    keep, _ = plan_frames(DRIVE, 30, 30, BuildOptions(trim_before_takeover_s=5))
    assert kept(keep) == list(range(10, 30))


def test_a_demonstration_is_not_a_rescue():
    # A run nobody's policy drove: Review's first pass still splits it into recovery and correction.
    demo = [{"kind": "recovery", "start": 0, "end": 8}, {"kind": "correction", "start": 8, "end": 30}]
    keep, weight = plan_frames(demo, 30, 30, BuildOptions(include_recovery=False, rescue_weight=3, trim_before_takeover_s=1))
    assert keep == [True] * 30
    assert weight == [1.0] * 30


def test_rescue_weight_is_written_on_human_frames():
    _, weight = plan_frames(DRIVE, 30, 30, BuildOptions(rescue_weight=3))
    assert weight == [1.0] * 10 + [3.0] * 10 + [1.0] * 10


def test_leaving_recovery_out_drops_its_frames_and_keeps_the_correction():
    keep, weight = plan_frames(DRIVE, 30, 30, BuildOptions(include_recovery=False, rescue_weight=2))
    assert kept(keep) == [*range(0, 10), *range(14, 30)]
    assert [weight[i] for i in (9, 14, 19, 20)] == [1.0, 2.0, 2.0, 1.0]


def test_a_dropped_range_leaves_its_frames_out_and_the_trim_before_it_still_applies():
    keep, weight = plan_frames(DRIVE, 30, 30, BuildOptions(trim_before_takeover_s=0.1, rescue_weight=2), drop=[{"start": 14, "end": 20}])
    assert kept(keep) == [0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, *range(20, 30)]
    assert weight[10:14] == [2.0] * 4


def test_a_dropped_range_past_the_end_of_the_run_stops_at_its_last_frame():
    keep, _ = plan_frames(DRIVE, 30, 30, BuildOptions(), drop=[{"start": 25, "end": 99}])
    assert kept(keep) == list(range(25))


def test_kept_frames_fall_into_pieces_at_each_cut():
    assert kept_pieces([True, True, False, True]) == [range(0, 2), range(3, 4)]
    assert kept_pieces([False, False]) == []


def episodes(n, **extra):
    return [{"run_id": f"r{i}", **extra} for i in range(n)]


def ids(part):
    return [e["run_id"] for e in part]


def test_holdout_takes_the_last_ceil_fraction_of_the_episodes():
    train, held = split_holdout(episodes(10), 0.1)
    assert ids(held) == ["r9"]
    assert ids(train) == [f"r{i}" for i in range(9)]
    assert ids(split_holdout(episodes(11), 0.1)[1]) == ["r9", "r10"]


def test_holdout_of_zero_holds_nothing():
    assert split_holdout(episodes(4), 0.0) == (episodes(4), [])


def test_holdout_always_leaves_one_episode_to_train_on():
    train, held = split_holdout(episodes(1), 0.1)
    assert (ids(train), ids(held)) == (["r0"], [])
    train, held = split_holdout(episodes(2), 0.9)
    assert (ids(train), ids(held)) == (["r0"], ["r1"])


def test_holdout_comes_from_the_demos_when_the_listing_marks_them():
    listing = [{"run_id": "demo0", "demo": True}, {"run_id": "demo1", "demo": True}, {"run_id": "rollout0"}, {"run_id": "rollout1"}]
    train, held = split_holdout(listing, 0.5)
    assert ids(held) == ["demo1"]
    assert ids(train) == ["demo0", "rollout0", "rollout1"]


@pytest.fixture
def queued(double, client, recorded):
    def queue(listing: list[dict], **job_changes) -> dict:
        body = job_body(**job_changes)
        files = {e["id"]: e["files"] for e in recorded["episodes"]}
        double.queue(body, listing, files)
        return client.dataset(f"/api/v1/train-jobs/{body['id']}/dataset")

    return queue


def rows(root):
    """lerobot stores a feature of shape (1,) as a one-element list; the tests read it as the value."""
    table = pq.read_table(root / "data" / "chunk-000" / "file-000.parquet").to_pylist()
    return [{k: v[0] if isinstance(v, list) and len(v) == 1 else v for k, v in row.items()} for row in table]


def sidecar(root):
    return [json.loads(line) for line in (root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]


def test_build_writes_trimmed_weighted_training_data_and_a_held_out_set(queued, client, recorded, tmp_path):
    first, second, third = recorded["episodes"]
    listing = queued([
        listing_episode(first, DRIVE),
        listing_episode(second, excluded=True),
        listing_episode(third),
    ])
    options = DataOptions(trim_before_takeover_s=0.1, rescue_weight=3.0)
    lines = []

    built = build(client, listing, options, 0.5, tmp_path / "data", "aftershock/test", lines.append)

    assert (built.train.episodes, built.train.frames) == (2, 27)
    assert (built.val.episodes, built.val.frames) == (1, 16)
    assert built.excluded == 1
    assert built.sentence() == (
        "Training data: 2 episodes, 27 frames. Held out for validation: 1 episode, 16 frames. "
        "Left out because they are marked excluded: 1 run."
    )
    assert lines == ["Building the training data: run 1 of 1 (30 frames)", "Building the held-out data: run 1 of 1 (16 frames)"]

    train = rows(built.train.root)
    assert [r["episode_index"] for r in train] == [0] * 7 + [1] * 20
    assert [r["frame_index"] for r in train] == [*range(7), *range(20)]
    assert [r["sample_weight"] for r in train] == [1.0] * 7 + [3.0] * 10 + [1.0] * 10
    assert [r["intervention"] for r in train] == [False] * 7 + [True] * 10 + [False] * 10
    assert [r["observation.state"][0] for r in train] == [*map(float, range(7)), *map(float, range(10, 30))]
    assert [(e["run_id"], e["frames"], e.get("from_frame")) for e in sidecar(built.train.root)] == [
        (first["id"], 7, 0),
        (first["id"], 20, 10),
    ]
    assert [e["run_id"] for e in sidecar(built.val.root)] == [third["id"]]
    assert not (tmp_path / "data" / "downloads").exists()


def test_build_leaves_out_the_frame_ranges_the_listing_drops(queued, client, recorded, tmp_path):
    first = recorded["episodes"][0]
    listing = queued([listing_episode(first, DRIVE, flags=["jump"], drop=[{"start": 14, "end": 20}])])

    built = build(client, listing, DataOptions(), 0, tmp_path / "data", "aftershock/test")

    assert (built.train.episodes, built.train.frames) == (2, 24)
    assert [r["observation.state"][0] for r in rows(built.train.root)] == [*map(float, range(14)), *map(float, range(20, 30))]
    assert [(e["frames"], e.get("from_frame")) for e in sidecar(built.train.root)] == [(14, 0), (10, 20)]


def test_build_refuses_a_job_whose_listing_has_no_runs(queued, client, tmp_path):
    with pytest.raises(AftershockError, match="none of its runs has stored files"):
        build(client, queued([]), DataOptions(), 0.1, tmp_path / "data", "aftershock/test")


def test_build_without_recovery_and_without_the_intervention_column(queued, client, recorded, tmp_path):
    first = recorded["episodes"][0]
    listing = queued([listing_episode(first, DRIVE)])

    built = build(client, listing, DataOptions(include_recovery=False, drop_intervention=True), 0.1, tmp_path / "data", "aftershock/test")

    assert built.val is None
    train = rows(built.train.root)
    assert [r["observation.state"][0] for r in train] == [*map(float, range(10)), *map(float, range(14, 30))]
    assert "intervention" not in train[0]
    assert "intervention" not in built.train.features
    assert [r["driver"] for r in train[10:16]] == ["human"] * 6


def test_build_refuses_a_job_whose_runs_are_all_excluded(queued, client, recorded, tmp_path):
    listing = queued([listing_episode(recorded["episodes"][0], excluded=True)])
    with pytest.raises(AftershockError, match="every run in it is excluded"):
        build(client, listing, DataOptions(), 0.1, tmp_path / "data", "aftershock/test")


def test_build_refuses_a_file_name_that_leaves_the_download_directory(client, tmp_path):
    listing = {"episodes": [{"run_id": "r0", "frames": 1, "files": [{"name": "../../evil", "url": "/files/x"}]}]}
    with pytest.raises(AftershockError, match="unsafe name"):
        build(client, listing, DataOptions(), 0.0, tmp_path / "data", "aftershock/test")
