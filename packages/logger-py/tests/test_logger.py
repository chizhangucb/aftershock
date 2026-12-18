import json

import numpy as np
import pyarrow.parquet as pq
import pytest
from conftest import TASK, make_obs, record

from aftershock import Logger
from aftershock.bundle import Bundle, State, list_bundles, quality_stats
from aftershock.errors import DatasetError, FrameError
from aftershock.video import probe


def load(root, station="so101-01"):
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    return LeRobotDataset(f"aftershock/{station}", root=root)


def test_three_episodes_load_back_as_a_lerobot_dataset(tmp_path):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=12, human=range(4, 8), outcome="success")
        record(log, frames=10, outcome="failure")
        record(log, frames=8, outcome="success", policy=False)

    ds = load(root)
    assert (ds.num_episodes, ds.num_frames, ds.fps) == (3, 30, 30)
    assert ds.meta.features["intervention"] == {"dtype": "bool", "shape": (1,), "names": None}
    assert ds.meta.features["policy_action"]["shape"] == (6,)
    assert [bool(ds[i]["intervention"]) for i in range(12)] == [False] * 4 + [True] * 4 + [False] * 4
    assert ds[5]["policy_action"].tolist() == [5.0] * 6
    assert ds[5]["action"].tolist() == [5.5] * 6
    assert [bool(ds[i]["next.success"]) for i in (10, 11, 21, 29)] == [False, True, False, True]
    assert bool(np.isnan(ds[25]["policy_action"].numpy()).all())
    assert ds[0]["task"] == TASK
    assert tuple(ds[0]["observation.images.top"].shape) == (3, 48, 64)

    sidecar = [json.loads(line) for line in (root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]
    assert [(r["episode_index"], r["outcome"], r["frames"]) for r in sidecar] == [(0, "success", 12), (1, "failure", 10), (2, "success", 8)]


def test_each_episode_leaves_a_bundle_with_the_contract_columns_and_h264_video(tmp_path):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        episode_id = record(log, frames=12, human=range(4, 8))

    bundle = Bundle(root / "outbox" / episode_id)
    assert bundle.state is State.PENDING
    table = pq.read_table(bundle.path / "frames.parquet")
    assert table.column_names == [
        "frame_index", "timestamp", "observation.state", "action", "policy_action", "intervention", "driver", "subtask_index",
    ]
    assert {f.name: str(f.type).replace("element", "item") for f in table.schema} == {
        "frame_index": "int64",
        "timestamp": "double",
        "observation.state": "fixed_size_list<item: float>[6]",
        "action": "fixed_size_list<item: float>[6]",
        "policy_action": "fixed_size_list<item: float>[6]",
        "intervention": "bool",
        "driver": "string",
        "subtask_index": "int64",
    }
    assert table["driver"].to_pylist() == ["policy"] * 4 + ["human"] * 4 + ["policy"] * 4
    assert table["intervention"].to_pylist() == [False] * 4 + [True] * 4 + [False] * 4
    assert table["subtask_index"].null_count == 12
    stamps = table["timestamp"].to_pylist()
    assert stamps[0] == 0.0 and stamps == sorted(stamps) and stamps[-1] > 0

    manifest = bundle.manifest
    assert manifest["frames"] == 12
    assert manifest["drivers"] == [["policy", 0, 4], ["human", 4, 4], ["policy", 8, 4]]
    assert manifest["has_policy_action"] is True
    assert manifest["task"] == TASK
    # make_obs moves each of the 6 joints by 1 a frame for 12 frames: 11 steps of 6, and a straight line has no jerk.
    assert manifest["quality_stats"] == {"movement_sum": 66.0, "jerk_rms": 0.0}
    assert manifest["cameras"] == [
        {"name": "top", "frames": 12, "width": 64, "height": 48, "codec": "h264"},
        {"name": "wrist", "frames": 12, "width": 64, "height": 48, "codec": "h264"},
    ]
    assert [f["name"] for f in manifest["files"]] == ["frames.parquet", "videos/top.mp4", "videos/wrist.mp4"]
    assert manifest["features_present"] == [
        "frame_index", "timestamp", "observation.state", "action", "policy_action", "intervention", "driver",
        "observation.images.top", "observation.images.wrist",
    ]
    video = probe(bundle.path / "videos" / "top.mp4")
    assert (video.codec, video.frames, video.width, video.height) == ("h264", 12, 64, 48)

    start = bundle.episode["start"]
    assert sorted(start) == ["cameras", "features", "fps", "id", "source", "started_at", "station", "task"]
    assert start["cameras"] == [{"name": "top", "width": 64, "height": 48}, {"name": "wrist", "width": 64, "height": 48}]
    assert start["features"]["intervention"] == {"dtype": "bool", "shape": [1]}
    assert start["source"] == "logger"


def test_the_subtask_of_each_frame_goes_into_the_manifest_as_stretches_with_the_names_the_logger_was_given(tmp_path):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False, subtasks=["reach", "grasp", "lift"]) as log:
        for i, subtask in enumerate([0, 0, 0, 2, 2, None, None, 1]):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32), subtask_index=subtask)
        named = log.end("success")
        log.subtasks = None
        for i, subtask in enumerate([1, 1, 0, 0]):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32), subtask_index=subtask)
        by_place = log.end("success")
        silent = record(log, frames=6)

    manifest = Bundle(root / "outbox" / named).manifest
    assert manifest["subtasks"] == [[0, 0, 3], [2, 3, 2], [None, 5, 2], [1, 7, 1]]
    assert manifest["subtask_names"] == ["reach", "grasp", "lift"]
    assert "subtask_index" in manifest["features_present"]

    manifest = Bundle(root / "outbox" / by_place).manifest
    assert manifest["subtasks"] == [[1, 0, 2], [0, 2, 2]]
    assert "subtask_names" not in manifest

    manifest = Bundle(root / "outbox" / silent).manifest
    assert "subtasks" not in manifest and "subtask_names" not in manifest


def test_subtask_names_are_a_list_of_words_and_stay_for_the_whole_episode(tmp_path):
    with pytest.raises(FrameError, match=r'subtasks must be a list of names, for example \["reach", "grasp"\], got \'reach\'\.'):
        Logger(station="so101-01", task=TASK, root=tmp_path / "a", upload=False, subtasks="reach")
    with pytest.raises(FrameError, match="Every subtask needs a name in plain words, got ' '"):
        Logger(station="so101-01", task=TASK, root=tmp_path / "b", upload=False, subtasks=["reach", " "])
    with Logger(station="so101-01", task=TASK, root=tmp_path / "c", upload=False) as log:
        log.frame(make_obs(0), np.zeros(6, dtype=np.float32))
        with pytest.raises(FrameError, match="The subtask names cannot change in the middle of an episode"):
            log.subtasks = ["reach"]
        log.end("success")


def test_a_second_logger_on_the_same_root_appends(tmp_path):
    root = tmp_path / "ds"
    for _ in range(2):
        with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
            record(log, frames=6)
    ds = load(root)
    assert (ds.num_episodes, ds.num_frames) == (2, 12)
    assert len(list_bundles(root / "outbox")) == 2


def test_without_a_task_and_without_a_server_the_logger_says_what_to_set(tmp_path):
    with pytest.raises(FrameError, match="No task. Pass task=.* or set AFTERSHOCK_URL and AFTERSHOCK_API_KEY"):
        Logger(station="so101-01", root=tmp_path / "ds", upload=False)
    with pytest.raises(FrameError, match="The task is empty"):
        Logger(station="so101-01", task="  ", root=tmp_path / "ds", upload=False)


def test_without_a_task_the_logger_records_the_task_the_station_has_in_use(tmp_path, online):
    root = tmp_path / "ds"
    with Logger(station="so101-01", root=root) as log:
        assert log.task == TASK
        record(log, frames=6)
    assert next(iter(online.runs.values()))["task"] == TASK
    assert ("GET", "/api/v1/stations/so101-01") in online.requests

    online.stop()
    assert Logger(station="so101-01", root=root, upload=False).task == TASK


def test_a_task_passed_to_the_logger_wins_over_the_station(tmp_path, online):
    with Logger(station="so101-01", task="Stack the cups", root=tmp_path / "ds") as log:
        record(log, frames=6)
    assert next(iter(online.runs.values()))["task"] == "Stack the cups"
    assert ("GET", "/api/v1/stations/so101-01") not in online.requests


def test_a_station_the_server_does_not_know_or_without_a_task_in_use_is_said_at_once(tmp_path, online):
    with pytest.raises(FrameError, match='does not know a station named "so101-99"'):
        Logger(station="so101-99", root=tmp_path / "a")
    del online.tasks["so101-01"]
    with pytest.raises(FrameError, match='The station "so101-01" has no task in use'):
        Logger(station="so101-01", root=tmp_path / "b")


def test_a_frame_that_changes_shape_mid_recording_is_refused(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        log.frame(make_obs(0), np.zeros(6))
        with pytest.raises(FrameError) as err:
            log.frame(make_obs(1, cameras=("top",)), np.zeros(6))
        assert str(err.value) == (
            "This frame does not match the first frame of the recording. "
            "Expected state[6], action[6], cameras: top 48x64, wrist 48x64. "
            "Got state[6], action[6], cameras: top 48x64."
        )
        log.end("success")


def test_end_needs_a_frame_and_a_known_outcome(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        with pytest.raises(FrameError, match=r"end\(\) was called before any frame\(\)"):
            log.end("success")
        log.frame(make_obs(0), np.zeros(6))
        with pytest.raises(FrameError, match="outcome must be"):
            log.end("ok")
        log.end("failure")


def test_close_saves_an_open_episode_as_aborted(tmp_path):
    root = tmp_path / "ds"
    log = Logger(station="so101-01", task=TASK, root=root, upload=False)
    for i in range(5):
        log.frame(make_obs(i), np.zeros(6))
    log.close()
    assert load(root).num_frames == 5
    assert json.loads((root / "meta" / "aftershock_episodes.jsonl").read_text())["outcome"] == "aborted"
    with pytest.raises(FrameError, match="This Logger is closed"):
        log.frame(make_obs(0), np.zeros(6))


def test_a_root_recorded_with_other_cameras_is_refused(tmp_path):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        record(log, frames=4)
    log = Logger(station="so101-01", task=TASK, root=root, upload=False)
    with pytest.raises(DatasetError, match="was recorded with other cameras, joint counts or fps"):
        log.frame(make_obs(0, cameras=("top",)), np.zeros(6))


def test_frame_does_not_wait_for_an_unreachable_server(tmp_path):
    import time

    root = tmp_path / "ds"
    # A non-routable address: a connect attempt hangs until its timeout instead of failing at once.
    log = Logger(station="so101-01", task=TASK, root=root, base_url="http://10.255.255.1:9", api_key="aftr_x")
    record(log, frames=4)
    started = time.perf_counter()
    for i in range(20):
        log.frame(make_obs(i), np.zeros(6))
    per_frame = (time.perf_counter() - started) / 20
    log.end("success")
    log.close(timeout=0.2)
    assert per_frame < 0.05
    assert [b.state for b in list_bundles(root / "outbox")] == [State.PENDING, State.PENDING]


def test_quality_stats_of_hand_made_trajectories():
    # One joint at t squared, 10 frames a second: it moves 1 + 3 + 5 + 7, and a parabola has no third difference.
    assert quality_stats([[0.0], [1.0], [4.0], [9.0], [16.0]], fps=10) == {"movement_sum": 16.0, "jerk_rms": 0.0}
    # One joint at t cubed: the third difference is 6 on both windows, times 10 cubed.
    assert quality_stats([[0.0], [1.0], [8.0], [27.0], [64.0]], fps=10) == {"movement_sum": 64.0, "jerk_rms": 6000.0}
    # A second joint that never moves halves the mean square: 6000 / sqrt(2).
    still = [[0.0, 5.0], [1.0, 5.0], [8.0, 5.0], [27.0, 5.0], [64.0, 5.0]]
    assert quality_stats(still, fps=10) == {"movement_sum": 64.0, "jerk_rms": 4242.640687}
    # Back and forth counts both ways.
    assert quality_stats([[0.0, 0.0], [2.0, -1.0], [0.0, 0.0]], fps=30) == {"movement_sum": 6.0, "jerk_rms": 0.0}
    # One zigzag joint at 30 frames a second: third differences -4 and 4, times 27000.
    assert quality_stats([[0.0], [1.0], [0.0], [1.0], [0.0]], fps=30) == {"movement_sum": 4.0, "jerk_rms": 108000.0}


def test_quality_stats_of_episodes_too_short_to_difference():
    assert quality_stats([[1.0, 2.0]], fps=30) == {"movement_sum": 0.0, "jerk_rms": 0.0}
    assert quality_stats([[0.0], [1.0], [3.0]], fps=30) == {"movement_sum": 3.0, "jerk_rms": 0.0}


def test_corrections_and_a_source_ref_travel_with_the_episode(tmp_path):
    corrections = [{"start_frame": 4, "end_frame": 8, "jump_deg": 12.5, "flagged": True}]
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False, source_ref="REPLAY demo#0") as log:
        for i in range(12):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32), driver="human" if i in range(4, 8) else "policy")
        log.end("success", corrections=corrections)
        record(log, frames=6)
        first, second = list_bundles(log.outbox)

    assert first.manifest["corrections"] == corrections
    assert first.episode["start"]["source_ref"] == "REPLAY demo#0"
    assert "corrections" not in second.manifest


def test_a_correction_outside_the_episode_or_without_its_fields_is_refused(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        for i in range(5):
            log.frame(make_obs(i), np.zeros(6, dtype=np.float32))
        with pytest.raises(FrameError, match="A correction covers frames 3 to 9, but the episode has 5 frames."):
            log.end("success", corrections=[{"start_frame": 3, "end_frame": 9, "jump_deg": 1.0, "flagged": False}])
        with pytest.raises(FrameError, match="Each correction needs start_frame, end_frame, jump_deg and flagged"):
            log.end("success", corrections=[{"start_frame": 1}])
        assert log.end("success") in [b.id for b in list_bundles(log.outbox)]


def test_failure_events_travel_with_the_episode_in_frame_order(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        for i in range(12):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32))
            if i == 7:
                log.failure_event("collision")
                log.failure_event("collision")
            if i == 9:
                log.failure_event("drop", frame=3)
                log.failure_event("wrong_grasp")
        log.end("failure")
        record(log, frames=6)
        first, second = list_bundles(log.outbox)

    events = [{"kind": "drop", "frame": 3}, {"kind": "collision", "frame": 7}, {"kind": "wrong_grasp", "frame": 9}]
    assert first.manifest["failure_events"] == events
    assert "failure_events" not in second.manifest
    sidecar = [json.loads(line) for line in (tmp_path / "ds" / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]
    assert sorted(sidecar[0]["failure_events"], key=lambda e: e["frame"]) == events
    assert "failure_events" not in sidecar[1]


def test_a_failure_event_needs_a_known_kind_and_a_frame_that_was_logged(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        with pytest.raises(FrameError, match=r"failure_event\(\) was called before any frame\(\) of the episode"):
            log.failure_event("drop")
        for i in range(4):
            log.frame(make_obs(i), np.zeros(6, dtype=np.float32))
        with pytest.raises(FrameError, match='A failure event is "drop", "wrong_grasp" or "collision", got \'slip\'.'):
            log.failure_event("slip")
        with pytest.raises(FrameError, match="A failure event is on frame 4, but the episode has 4 frames so far."):
            log.failure_event("drop", frame=4)
        with pytest.raises(FrameError, match="A failure event is on frame -1, but the episode has 4 frames so far."):
            log.failure_event("drop", frame=-1)
        log.end("success")
        with pytest.raises(FrameError, match=r"failure_event\(\) was called before any frame\(\) of the episode"):
            log.failure_event("drop")
        bundle = list_bundles(log.outbox)[0]
    assert "failure_events" not in bundle.manifest


def test_the_51st_failure_event_of_an_episode_is_refused(tmp_path):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", upload=False) as log:
        for i in range(51):
            log.frame(make_obs(i), np.zeros(6, dtype=np.float32))
            if i < 50:
                log.failure_event("drop")
        with pytest.raises(FrameError, match="An episode holds at most 50 failure events."):
            log.failure_event("drop")
        log.end("failure")
        assert len(list_bundles(log.outbox)[0].manifest["failure_events"]) == 50


def wait_for(condition, timeout=10.0):
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.02)
    return False


def test_while_an_episode_is_recorded_the_server_hears_who_drives(tmp_path, online):
    log = Logger(station="so101-01", task=TASK, root=tmp_path / "ds")
    for i in range(3):
        log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="policy")
    assert wait_for(lambda: len(online.drivers) == 1)
    (episode_id, driver), = online.drivers
    assert driver == "policy"
    # The episode is open on the server while it is recorded, before any file of it exists.
    assert online.episodes[episode_id]["status"] == "open"
    assert online.blobs == {}

    for i in range(3, 6):
        log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human")
    assert wait_for(lambda: len(online.drivers) == 2)
    for i in range(6, 9):
        log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="policy")
    assert wait_for(lambda: len(online.drivers) == 3)
    assert online.drivers == [(episode_id, "policy"), (episode_id, "human"), (episode_id, "policy")]

    assert log.end("success") == episode_id
    log.close()
    # The live report and the upload started one episode, and it became one run.
    assert online.episodes[episode_id]["status"] == "complete"
    assert len(online.runs) == 1
    assert online.drivers == [(episode_id, "policy"), (episode_id, "human"), (episode_id, "policy")]


def test_a_logger_told_not_to_report_the_driver_sends_the_episode_only_when_it_ended(tmp_path, online):
    with Logger(station="so101-01", task=TASK, root=tmp_path / "ds", report_driver=False) as log:
        for i in range(6):
            log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human" if i >= 3 else "policy")
        assert online.episodes == {}
        log.end("success")
    assert online.drivers == []
    assert online.count("POST", "/api/v1/episodes") == 1
    assert len(online.runs) == 1


def test_the_driver_is_said_again_while_frames_come_and_no_more_once_the_loop_stops_or_the_episode_ended(online):
    import time

    from aftershock.client import IngestClient
    from aftershock.live import LiveReport
    from contract_double import API_KEY

    start = {
        "id": "7a0e7f0e-3c56-4d0e-9d57-0a4a1f6a9c11", "station": "so101-01", "task": TASK, "fps": 30, "source": "logger",
        "cameras": [{"name": "top", "width": 64, "height": 48}], "features": {}, "started_at": "2026-11-13T10:15:30+00:00",
    }
    client = IngestClient(online.url, API_KEY)
    live = LiveReport(client, repeat=0.1)

    def log_frames(seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            live.frame(start, "human")
            time.sleep(0.01)

    def settled():
        """How many reports the server has once none is on its way any more."""
        time.sleep(0.4)
        return len(online.drivers)

    try:
        log_frames(0.6)
        assert len(online.drivers) >= 3
        assert set(online.drivers) == {(start["id"], "human")}
        assert online.count("POST", "/api/v1/episodes") == 1

        paused = settled()
        time.sleep(0.5)
        assert len(online.drivers) == paused

        log_frames(0.4)
        assert len(online.drivers) > paused
        live.clear()
        ended = settled()
        time.sleep(0.5)
        assert len(online.drivers) == ended
    finally:
        live.stop()
        client.close()


def test_a_server_from_before_driver_reports_is_told_nothing_more_and_still_gets_the_episode(tmp_path, online, monkeypatch, caplog):
    monkeypatch.setattr(online, "_driver", lambda body, query, episode_id: (404, {"error": "not_found", "reason": "No such route."}))
    with caplog.at_level("WARNING", logger="aftershock"):
        with Logger(station="so101-01", task=TASK, root=tmp_path / "ds") as log:
            for i in range(4):
                log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human" if i % 2 else "policy")
            assert wait_for(lambda: any("does not take driver reports" in r.getMessage() for r in caplog.records))
            for i in range(4, 8):
                log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human" if i % 2 else "policy")
            log.end("success")
    assert online.count("POST", r"/api/v1/episodes/.*/driver") == 1
    assert len(online.runs) == 1


def test_an_episode_the_server_refuses_to_open_is_still_recorded_and_the_reason_is_logged_once(tmp_path, online, caplog):
    online.stations["so101-01"] = ["top", "side"]
    with caplog.at_level("WARNING", logger="aftershock"):
        with Logger(station="so101-01", task=TASK, root=tmp_path / "ds") as log:
            for i in range(4):
                log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human" if i % 2 else "policy")
            assert wait_for(lambda: any("does not show who drives" in r.message for r in caplog.records))
            log.end("success")
            bundle = list_bundles(log.outbox)[0]
    said = [r.getMessage() for r in caplog.records if "does not show who drives" in r.getMessage()]
    assert said == ['aftershock: the server does not show who drives this episode: The station has no camera named "wrist". It has: top, side.']
    assert online.drivers == []
    assert bundle.state is State.REFUSED
    assert bundle.read_state()["reasons"] == ['The station has no camera named "wrist". It has: top, side.']
