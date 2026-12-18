import numpy as np
import pyarrow.parquet as pq
from conftest import TASK, annotate_subtasks, make_obs, record
from contract_double import API_KEY, ContractTestDouble

from aftershock import Logger
from aftershock.adapter import follow, scan
from aftershock.bundle import list_bundles
from aftershock.cli import check_line, main
from aftershock.client import IngestClient
from aftershock.from_v3 import Mapping

MAPPING = Mapping(station="so101-01", source="logger", driver_default="policy", outcome_default="success")


def dagger_session(root, episodes=2, frames=6):
    """A dataset written the way lerobot-rollout --strategy.type=dagger writes it: lerobot's own writer,
    the dagger intervention feature, corrections only. Returned before finalize, as during a session."""
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    features = {
        "observation.state": {"dtype": "float32", "shape": (6,), "names": None},
        "action": {"dtype": "float32", "shape": (6,), "names": None},
        "intervention": {"dtype": "bool", "shape": (1,), "names": None},
        "observation.images.top": {"dtype": "video", "shape": (48, 64, 3), "names": ["height", "width", "channels"]},
    }
    ds = LeRobotDataset.create("local/rollout_corrections", fps=30, features=features, root=root)
    for _ in range(episodes):
        for i in range(frames):
            ds.add_frame(
                {
                    "observation.state": np.full(6, i, np.float32),
                    "action": np.full(6, i, np.float32),
                    "intervention": np.array([True]),
                    "observation.images.top": make_obs(i)["observation.images.top"],
                    "task": TASK,
                }
            )
        ds.save_episode()
    return ds


def test_the_adapter_waits_while_lerobot_holds_the_files_open_then_feeds_every_episode(tmp_path, double):
    session = dagger_session(tmp_path / "rollout")
    outbox = tmp_path / "outbox"

    during = scan(tmp_path / "rollout", outbox, MAPPING)
    assert during.new == []
    assert during.waiting == f"The dataset at {tmp_path / 'rollout'} has no episodes yet (meta/episodes is empty)."

    session.finalize()
    said = []
    follow(tmp_path / "rollout", outbox, MAPPING, IngestClient(double.url, API_KEY), once=True, report=said.append)

    runs = list(double.runs.values())
    assert [r["frames"] for r in runs] == [6, 6]
    assert [r["drive"] for r in runs] == [[{"kind": "correction", "start": 0, "end": 6}]] * 2
    assert [r["outcome"] for r in runs] == ["completed_with_help"] * 2
    start = double.episodes[runs[0]["episode_id"]]["start"]
    assert (start["source"], start["source_ref"], start["task"]) == ("logger", "lerobot-rollout:rollout#0", TASK)
    assert start["cameras"] == [{"name": "top", "width": 64, "height": 48}]
    assert [line.split()[0] for line in said] == ["episode", "episode", "uploaded", "uploaded"]

    again = scan(tmp_path / "rollout", outbox, MAPPING)
    assert again.new == [] and again.waiting is None
    assert len(double.runs) == 2


def test_check_line_wording():
    green = {"ok": True, "fields": dict.fromkeys(["cameras", "joints", "driver", "policy_action", "outcome"], True), "reasons": []}
    assert check_line({"last_episode": {"id": "x", "ended_at": "t", "check": green}}) == (
        "✓ Last episode had every field: cameras, joints, who drove, policy action, outcome."
    )
    red = {"ok": False, "fields": {**green["fields"], "policy_action": False}, "reasons": ["The episode has no policy action."]}
    assert check_line({"last_episode": {"id": "x", "ended_at": "t", "check": red}}) == (
        "✗ Last episode is missing: policy action.\n  The episode has no policy action."
    )
    assert check_line({"last_episode": None}) == "No episode received yet."


def test_status_upload_and_check_commands(tmp_path, capsys, monkeypatch):
    double = ContractTestDouble(stations={"so101-01": ["top", "side"]}).start()
    try:
        root = tmp_path / "ds"
        with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
            first = record(log, frames=6)
            second = record(log, frames=6, policy=False)

        assert main(["status", "--root", str(root)]) == 0
        assert capsys.readouterr().out == (
            f"{root}: 2 episodes\n  0 building, 2 pending, 0 started, 0 uploading, 0 ended, 0 refused\n"
        )

        assert main(["upload", "--root", str(root)]) == 1
        assert "talks to your AfterShock server" in capsys.readouterr().err

        monkeypatch.setenv("AFTERSHOCK_URL", double.url)
        monkeypatch.setenv("AFTERSHOCK_API_KEY", API_KEY)
        assert main(["upload", "--root", str(root)]) == 2
        out = capsys.readouterr()
        reason = 'The station has no camera named "wrist". It has: top, side.'
        assert out.out == f"refused {first}: {reason}\nrefused {second}: {reason}\n"
        assert out.err == "2 episodes are refused. `aftershock status` shows why.\n"

        main(["status", "--root", str(root)])
        assert capsys.readouterr().out == (
            f"{root}: 2 episodes\n  0 building, 0 pending, 0 started, 0 uploading, 0 ended, 2 refused\n"
            f"  refused {first}\n    {reason}\n  refused {second}\n    {reason}\n"
        )

        assert main(["check", "--station", "so101-01"]) == 1
        assert capsys.readouterr().out == "No episode received yet.\n"

        double.stations["so101-01"] = ["top", "side", "wrist"]
        assert main(["upload", "--root", str(root), "--retry-refused"]) == 0
        assert capsys.readouterr().out == (
            "2 refused episodes put back in line\n"
            f"uploaded {first} (check ok)\n"
            f"uploaded {second} (check: The episode has no policy action.)\n"
        )
        assert main(["check", "--station", "so101-01"]) == 1
        assert capsys.readouterr().out == "✗ Last episode is missing: policy action.\n  The episode has no policy action.\n"
        assert len(list_bundles(root / "outbox")) == 2
    finally:
        double.stop()


def test_commands_that_need_a_recording_say_so(capsys):
    assert main(["status"]) == 1
    assert capsys.readouterr().err == "aftershock: Say which recording: pass --root DIR or --station NAME.\n"


def test_import_hub_says_which_episode_numbers_exist(tmp_path, capsys):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=4)
    capsys.readouterr()
    code = main(["import-hub", "me/mine", "--station", "so101-01", "--local", str(root), "--episodes", "3", "--dry-run", "--root", str(tmp_path / "o")])
    assert code == 1
    assert capsys.readouterr().err == "aftershock: The dataset has episodes 0 to 0. There is no episode 3.\n"


def test_import_reads_policy_action_and_outcome_back_from_a_logger_dataset(tmp_path, capsys):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=6, human=range(2, 4), outcome="failure")
    capsys.readouterr()
    outbox = tmp_path / "o"
    assert main(["import-hub", "me/mine", "--station", "so101-01", "--local", str(root), "--dry-run", "--root", str(outbox)]) == 0
    assert capsys.readouterr().out == (
        'driver: from the "intervention" column (true means a human drove)\n'
        'outcome: from the "next.success" column\n'
        f"1 episodes prepared in {outbox}\n"
    )
    made = list_bundles(outbox)[0]
    assert made.episode["outcome"] == "failure"
    assert made.manifest["drivers"] == [["policy", 0, 2], ["human", 2, 2], ["policy", 4, 2]]
    assert made.manifest["has_policy_action"] is True


def test_import_brings_a_datasets_subtask_column_and_its_names(tmp_path, capsys):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=6)
    # -1 is how a dataset marks a frame without a subtask.
    annotate_subtasks(root, [1, 1, -1, 0, 0, 0], ["wipe the shelf", "pick up the duster"])
    outbox = tmp_path / "o"
    assert main(["import-hub", "me/mine", "--station", "so101-01", "--local", str(root), "--dry-run", "--root", str(outbox)]) == 0
    made = list_bundles(outbox)[0]
    assert made.manifest["subtasks"] == [[1, 0, 2], [None, 2, 1], [0, 3, 3]]
    assert made.manifest["subtask_names"] == ["wipe the shelf", "pick up the duster"]


def test_import_leaves_out_subtask_numbers_the_dataset_gives_no_names_for(tmp_path, capsys):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=6)
    annotate_subtasks(root, [1, 1, 1, 0, 0, 0], ["wipe the shelf", "pick up the duster"])
    (root / "meta" / "subtasks.parquet").unlink()
    outbox = tmp_path / "o"
    assert main(["import-hub", "me/mine", "--station", "so101-01", "--local", str(root), "--dry-run", "--root", str(outbox)]) == 0
    made = list_bundles(outbox)[0]
    assert "subtasks" not in made.manifest and "subtask_names" not in made.manifest
    assert pq.read_table(made.path / "frames.parquet")["subtask_index"].null_count == 6
