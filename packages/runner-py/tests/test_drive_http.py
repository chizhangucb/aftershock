"""The drive server over real HTTP, with a ReplayRobot playing a small recorded dataset and the real Logger recording."""

import io
import json
import os
import re
import shutil
import subprocess
import sys
import time

import httpx
import numpy as np
import pyarrow.parquet as pq
import pytest
from conftest import TASK, annotate_subtasks, make_obs
from PIL import Image

from aftershock import Logger
from aftershock.bundle import State, list_bundles
from aftershock.errors import AftershockError
from aftershock_runner.drive.control import Controller
from aftershock_runner.drive.recorder import LoggerRecorder
from aftershock_runner.drive.robot import Observation, ReplayRobot
from aftershock_runner.drive.server import ControlLoop, DriveServer

TOKEN = "test-session-token"
ORIGIN = "https://aftershock.example"
STATION = "so101-01"
# The Run screen names the station of its page on every call; the runner takes commands for its own station only.
AUTH = {"Authorization": f"Bearer {TOKEN}", "X-AfterShock-Station": STATION}


@pytest.fixture(scope="module")
def replay_dataset(tmp_path_factory):
    """One 240-frame episode at 30 fps, recorded with the SDK. Joint i sits at i + frame degrees."""
    root = tmp_path_factory.mktemp("replay") / "so101_demo"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        for i in range(240):
            log.frame(make_obs(i), np.arange(6, dtype=np.float32) + i + 1, driver="policy")
        log.end(outcome="success")
    return root


@pytest.fixture
def drive(replay_dataset, tmp_path):
    robot = ReplayRobot(replay_dataset, leader_offset_deg=0.0)
    recorder = LoggerRecorder("so101-01", robot.fps, robot.robot_type, root=tmp_path / "recorded", upload=False)
    controller = Controller(robot, recorder, jump_threshold_deg=10.0)
    loop = ControlLoop(controller, robot.fps).start()
    server = DriveServer(controller, token=TOKEN, origin=ORIGIN, station=STATION, port=0).start()
    http = httpx.Client(base_url=server.url, headers=AUTH, timeout=30.0)
    yield {"http": http, "url": server.url, "root": tmp_path / "recorded", "robot": robot}
    http.close()
    server.stop()
    loop.stop()
    recorder.close(timeout=1.0)


def wait_for(http, predicate, seconds=15.0) -> dict:
    deadline = time.monotonic() + seconds
    status = http.get("/status").json()
    while not predicate(status):
        assert time.monotonic() < deadline, f"timed out; last status {status}"
        time.sleep(0.02)
        status = http.get("/status").json()
    return status


def test_status_before_any_run_says_replay(drive):
    response = drive["http"].get("/status")
    assert response.status_code == 200
    assert response.json() == {
        "mode": "replay",
        "robot_type": "unknown",
        "cameras": ["top", "wrist"],
        "fps": 30,
        "policy": {"name": None, "loaded": False},
        "state": "idle",
        "jump_threshold_deg": 10.0,
        "replay_label": "REPLAY of the recorded dataset so101_demo. This is not a robot.",
        "station": "so101-01",
    }


def test_the_first_run_of_a_started_runner_answers_at_once(replay_dataset, tmp_path):
    """The program as an operator starts it: once it has printed its address, Run starts the run without a wait."""
    child = subprocess.Popen(
        [sys.executable, "-m", "aftershock_runner.cli", "drive", "--origin", ORIGIN, "--station", "so101-01",
         "--replay", str(replay_dataset), "--port", "0", "--root", str(tmp_path / "recorded")],
        env={**os.environ, "PYTHONUNBUFFERED": "1"}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    try:
        printed = ""
        while "Session token" not in printed:
            line = child.stdout.readline()
            assert line, f"aftershock-runner drive stopped before it printed its address:\n{printed}"
            printed += line
        address = re.search(r"Runner address: (\S+)", printed)[1]
        token = re.search(r"Session token:\s+(\S+)", printed)[1]
        with httpx.Client(base_url=address, headers={"Authorization": f"Bearer {token}", "X-AfterShock-Station": STATION}, timeout=60.0) as http:
            asked = time.monotonic()
            answer = http.post("/run", json={"model": "smolvla_100", "task": TASK})
            took = time.monotonic() - asked
        assert answer.status_code == 200 and answer.json()["state"] == "running"
        # Loading lerobot inside this call took 4 s on a warm machine and 10 s on a fresh install; the Run screen waits 5.
        assert took < 2.0, f"the first run took {took:.1f} s to answer"
    finally:
        child.terminate()
        child.wait(timeout=30)


def test_calls_without_the_token_are_refused(drive):
    assert httpx.get(drive["url"] + "/status").status_code == 401
    assert httpx.get(drive["url"] + "/status", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert httpx.post(drive["url"] + "/run", json={"model": "m"}).status_code == 401
    assert httpx.get(drive["url"] + "/stream/top.mjpg").status_code == 401
    assert httpx.get(drive["url"] + "/status", params={"token": TOKEN}).status_code == 200
    assert drive["http"].get("/status").json()["state"] == "idle"


def test_only_the_aftershock_origin_gets_cross_origin_answers(drive):
    allowed = drive["http"].get("/status", headers={"Origin": ORIGIN})
    assert allowed.status_code == 200
    assert allowed.headers["Access-Control-Allow-Origin"] == ORIGIN

    other = drive["http"].get("/status", headers={"Origin": "https://evil.example"})
    assert other.status_code == 403
    assert "Access-Control-Allow-Origin" not in other.headers
    assert drive["http"].post("/run", json={"model": "m"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert drive["http"].get("/status").json()["state"] == "idle"

    same_machine = drive["http"].get("/status")
    assert "Access-Control-Allow-Origin" not in same_machine.headers


def test_preflight_is_answered_for_the_aftershock_origin_only(drive):
    ask = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"}
    allowed = httpx.options(drive["url"] + "/takeover", headers={"Origin": ORIGIN, **ask})
    assert allowed.status_code == 204
    assert allowed.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert allowed.headers["Access-Control-Allow-Methods"] == "GET, POST, OPTIONS"
    assert allowed.headers["Access-Control-Allow-Headers"] == "Authorization, Content-Type, X-AfterShock-Station"

    refused = httpx.options(drive["url"] + "/takeover", headers={"Origin": "https://evil.example", **ask})
    assert refused.status_code == 403
    assert "Access-Control-Allow-Origin" not in refused.headers


def test_a_command_from_a_page_of_another_station_is_refused_and_moves_nothing(drive):
    """The runner drives the arm of its --station only: a takeover pressed for another station never reaches this arm."""
    http = drive["http"]
    assert http.get("/status").json()["station"] == STATION
    http.post("/run", json={"model": "pick-place r2", "task": TASK})
    wait_for(http, lambda s: s["state"] == "running")
    for path in ("/takeover", "/pause", "/end", "/handback", "/run", "/event", "/settings"):
        other = http.post(path, json={}, headers={"X-AfterShock-Station": "so101-02"})
        assert other.status_code == 409, path
        assert other.json()["error"] == "station"
        assert other.json()["reason"] == "This runner drives so101-01, and the page that called it works on so101-02. Open the Run screen of so101-01 to drive this arm."
        assert other.json()["status"]["station"] == STATION
        unnamed = httpx.post(drive["url"] + path, json={}, headers={"Authorization": f"Bearer {TOKEN}"})
        assert unnamed.status_code == 409, path
        assert unnamed.json()["reason"] == "The call did not say which station it is for. This runner drives so101-01 only."
    # Still the policy's run: nothing above changed the arm.
    assert http.get("/status").json()["state"] == "running"
    assert http.post("/takeover").status_code == 200
    http.post("/end", json={"outcome": "success"})


def test_a_runner_without_a_station_does_not_start(replay_dataset, tmp_path):
    robot = ReplayRobot(replay_dataset, leader_offset_deg=0.0)
    recorder = LoggerRecorder("so101-01", robot.fps, robot.robot_type, root=tmp_path / "recorded", upload=False)
    try:
        with pytest.raises(AftershockError, match="give --station"):
            DriveServer(Controller(robot, recorder), token=TOKEN, origin=ORIGIN, station="", port=0)
    finally:
        recorder.close(timeout=1.0)


def read_parts(response, count):
    """The first `count` JPEG images of a multipart stream."""
    buffer, images = b"", []
    for block in response.iter_bytes():
        buffer += block
        while len(images) < count:
            head_end = buffer.find(b"\r\n\r\n")
            if head_end < 0:
                break
            head = buffer[:head_end].decode()
            assert head.startswith("--frame\r\nContent-Type: image/jpeg\r\n")
            length = int(head.split("Content-Length: ")[1])
            if len(buffer) < head_end + 4 + length + 2:
                break
            images.append(buffer[head_end + 4 : head_end + 4 + length])
            buffer = buffer[head_end + 4 + length + 2 :]
        if len(images) == count:
            break
    return images


def test_mjpeg_frames_arrive_and_follow_the_run(drive):
    http = drive["http"]
    with http.stream("GET", "/stream/top.mjpg") as response:
        assert response.status_code == 200
        assert response.headers["Content-Type"] == "multipart/x-mixed-replace; boundary=frame"
        idle = read_parts(response, 2)
    assert [Image.open(io.BytesIO(data)).size for data in idle] == [(64, 48), (64, 48)]

    http.post("/run", json={"model": "pick-place r2", "planner": "Rules script", "task": TASK})
    wait_for(http, lambda s: s["episode"]["t_frames"] >= 12)
    shown = http.post("/pause").json()["episode"]["t_frames"]
    time.sleep(0.2)
    # The token also travels as a query parameter, because an <img> element cannot set a header.
    with httpx.stream("GET", drive["url"] + "/stream/top.mjpg", params={"token": TOKEN}) as response:
        paused = read_parts(response, 1)

    # Frame i of the recording's top camera has red (10 * i) % 256 outside its top-left quarter.
    def red(data):
        return int(np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[40, 50, 0])

    def apart(a, b):
        return min((a - b) % 256, (b - a) % 256)

    assert apart(red(idle[0]), 0) <= 16
    assert shown >= 12
    assert apart(red(paused[0]), (10 * shown) % 256) <= 16


def test_an_unknown_camera_is_named_with_the_ones_that_exist(drive):
    response = drive["http"].get("/stream/side.mjpg")
    assert response.status_code == 404
    assert response.json()["reason"] == 'There is no camera "side". Cameras: top, wrist.'


def test_run_takeover_handback_end_is_recorded_with_drivers_and_the_correction(drive):
    http = drive["http"]

    started = http.post("/run", json={"model": "pick-place r2", "planner": "Rules script", "task": TASK})
    assert started.status_code == 200
    assert started.json()["state"] == "running"
    assert started.json()["policy"] == {"name": "pick-place r2", "loaded": True}
    assert started.json()["episode"]["source_ref"] == "REPLAY so101_demo#0 (recorded episode played back, not a hardware rollout)"
    wait_for(http, lambda s: s["episode"]["t_frames"] >= 45)

    taken = http.post("/takeover")
    assert taken.status_code == 200
    assert taken.json()["state"] in ("syncing", "human")
    assert taken.json()["sync"]["progress"] < 1.0

    # The simulated leader rests 20 degrees from the episode's start and closes 1 degree per step on the follower.
    syncing = wait_for(http, lambda s: s["state"] == "human" or s["sync"]["joint_error_deg"] is not None)
    assert syncing["sync"]["joint_error_deg"] is not None
    human = wait_for(http, lambda s: s["state"] == "human")
    assert human["sync"]["progress"] == 1.0
    assert human["sync"]["joint_error_deg"] <= 2.0
    frames_at_handover = human["episode"]["t_frames"]
    assert frames_at_handover >= 45
    human = wait_for(http, lambda s: s["episode"]["t_frames"] >= frames_at_handover + 10)
    assert human["episode"]["driver"] == "human"
    assert len(human["episode"]["corrections"]) == 1

    back = http.post("/handback")
    assert back.json()["state"] == "running"
    assert back.json()["episode"]["driver"] == "policy"
    assert "sync" not in back.json()
    after = wait_for(http, lambda s: s["episode"]["t_frames"] >= back.json()["episode"]["t_frames"] + 5)

    ended = http.post("/end", json={"outcome": "success"})
    assert ended.status_code == 200
    assert ended.json()["state"] == "ended"
    episode_id = ended.json()["episode"]["id"]
    total = ended.json()["episode"]["t_frames"]
    assert total >= after["episode"]["t_frames"]

    (bundle,) = list_bundles(drive["root"] / "outbox")
    assert bundle.id == episode_id
    start, manifest = bundle.episode["start"], bundle.manifest
    assert start["source_ref"] == "REPLAY so101_demo#0 (recorded episode played back, not a hardware rollout)"
    assert (start["model"], start["planner"], start["task"], bundle.episode["outcome"]) == ("pick-place r2", "Rules script", TASK, "success")
    assert manifest["frames"] == total
    assert manifest["has_policy_action"] is True
    # This recording has no subtask column, so the run says nothing about subtasks.
    assert "subtasks" not in manifest and "subtask_names" not in manifest
    assert ended.json()["episode"]["subtask"] is None

    (correction,) = manifest["corrections"]
    begin, end = correction["start_frame"], correction["end_frame"]
    assert begin >= frames_at_handover - 1 and end - begin >= 10
    assert manifest["drivers"] == [["policy", 0, begin], ["human", begin, end - begin], ["policy", end, total - end]]
    assert correction["flagged"] is False
    assert correction["jump_deg"] <= 10.0

    table = pq.read_table(bundle.path / "frames.parquet")
    drivers = table["driver"].to_pylist()
    assert drivers[begin - 1 : begin + 1] == ["policy", "human"]
    assert table["intervention"].to_pylist() == [d == "human" for d in drivers]
    # In a replay the policy's action is the recorded one: joint 0 of frame i was recorded as i + 1.
    assert [row[0] for row in table["policy_action"].to_pylist()[:3]] == [1.0, 2.0, 3.0]
    assert table["action"].to_pylist()[begin] != table["policy_action"].to_pylist()[begin]


SUBTASKS = ["pick up duster", "dust top shelf", "put down duster"]


@pytest.fixture(scope="module")
def annotated_dataset(tmp_path_factory):
    """A 90-frame episode whose frames carry a subtask the way an annotated LeRobot dataset does: 30 on subtask 1, 20 with none, 40 on subtask 0."""
    root = tmp_path_factory.mktemp("annotated") / "dusting_demo"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        for i in range(90):
            log.frame(make_obs(i), np.arange(6, dtype=np.float32) + i + 1, driver="policy")
        log.end(outcome="success")
    annotate_subtasks(root, [1] * 30 + [-1] * 20 + [0] * 40, SUBTASKS)
    return root


def test_a_replay_reports_the_subtask_its_recording_has_on_each_frame_and_the_run_keeps_the_boundaries(annotated_dataset, tmp_path):
    recorded = [1] * 30 + [-1] * 20 + [0] * 40

    def wire(index):
        return None if index < 0 else {"index": index, "name": SUBTASKS[index]}

    robot = ReplayRobot(annotated_dataset)
    recorder = LoggerRecorder("so101-01", robot.fps, robot.robot_type, root=tmp_path / "recorded", upload=False)
    controller = Controller(robot, recorder)
    loop = ControlLoop(controller, robot.fps).start()
    server = DriveServer(controller, token=TOKEN, origin=ORIGIN, station=STATION, port=0).start()
    try:
        with httpx.Client(base_url=server.url, headers=AUTH, timeout=30.0) as http:
            assert http.post("/run", json={"model": "duster r1", "task": TASK}).status_code == 200
            # Paused twice on the way, so each reading is of a frame count that does not move: the subtask is the last recorded frame's.
            stretches = set()
            for at_least in (1, 35, 52):
                wait_for(http, lambda s: s["episode"]["t_frames"] >= at_least)
                episode = http.post("/pause").json()["episode"]
                assert episode == http.get("/status").json()["episode"]
                assert episode["subtask"] == wire(recorded[episode["t_frames"] - 1])
                stretches.add(episode["subtask"] and episode["subtask"]["name"])
                assert http.post("/pause").json()["state"] == "running"
            assert "pick up duster" in stretches and len(stretches) >= 2
            # The recording runs out after its last frame; the run then waits for its outcome.
            wait_for(http, lambda s: s["state"] == "paused")
            assert http.post("/end", json={"outcome": "success"}).json()["episode"]["t_frames"] == 90
    finally:
        server.stop()
        loop.stop()
        recorder.close(timeout=1.0)

    (bundle,) = list_bundles(tmp_path / "recorded" / "outbox")
    assert bundle.manifest["subtasks"] == [[1, 0, 30], [None, 30, 20], [0, 50, 40]]
    assert bundle.manifest["subtask_names"] == SUBTASKS
    assert pq.read_table(bundle.path / "frames.parquet")["subtask_index"].to_pylist() == [1] * 30 + [None] * 20 + [0] * 40


def test_a_runner_started_with_a_scripted_plan_announces_its_subtasks_and_the_saved_run_keeps_the_boundaries(replay_dataset, tmp_path):
    """The program as an operator starts it with --plan. The recording has no subtasks of its own; the plan is the only source."""
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"steps": [{"subtask": 0, "frames": 60}, {"subtask": 1, "frames": 45}, {"subtask": 2}]}))
    child = subprocess.Popen(
        [sys.executable, "-m", "aftershock_runner.cli", "drive", "--origin", ORIGIN, "--station", "so101-01",
         "--replay", str(replay_dataset), "--port", "0", "--root", str(tmp_path / "recorded"), "--plan", f"Rules={plan}"],
        env={**os.environ, "PYTHONUNBUFFERED": "1", "AFTERSHOCK_HOME": str(tmp_path / "home")}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    try:
        printed = ""
        while "Session token" not in printed:
            line = child.stdout.readline()
            assert line, f"aftershock-runner drive stopped before it printed its address:\n{printed}"
            printed += line
        assert 'Runs started with the planner "Rules" follow a scripted subtask plan. No planner runs here.' in printed
        address = re.search(r"Runner address: (\S+)", printed)[1]
        token = re.search(r"Session token:\s+(\S+)", printed)[1]
        with httpx.Client(base_url=address, headers={"Authorization": f"Bearer {token}", "X-AfterShock-Station": STATION}, timeout=60.0) as http:
            # Without the planner the plan is for, the same runner says no subtask: the recording has none.
            assert http.post("/run", json={"model": "smolvla_100", "task": TASK}).status_code == 200
            wait_for(http, lambda s: s["episode"]["t_frames"] >= 5)
            assert http.post("/pause").json()["episode"]["subtask"] is None
            assert http.post("/end", json={"outcome": "aborted"}).status_code == 200

            assert http.post("/run", json={"model": "smolvla_100", "planner": "Rules", "task": TASK}).status_code == 200
            expected = {range(1, 61): 0, range(61, 106): 1, range(106, 241): 2}
            seen = set()
            for at_least in (1, 70, 110):
                wait_for(http, lambda s: s["episode"]["t_frames"] >= at_least)
                episode = http.post("/pause").json()["episode"]
                (index,) = [i for frames, i in expected.items() if episode["t_frames"] in frames]
                assert episode["subtask"] == {"index": index, "name": None}
                seen.add(index)
                assert http.post("/pause").json()["state"] == "running"
            assert 2 in seen and len(seen) >= 2
            wait_for(http, lambda s: s["state"] == "paused")
            assert http.post("/end", json={"outcome": "success"}).json()["episode"]["t_frames"] == 240
    finally:
        child.terminate()
        child.wait(timeout=30)

    plain, planned = list_bundles(tmp_path / "recorded" / "outbox")
    assert ("planner" in plain.episode["start"], planned.episode["start"]["planner"]) == (False, "Rules")
    assert "subtasks" not in plain.manifest
    assert planned.manifest["subtasks"] == [[0, 0, 60], [1, 60, 45], [2, 105, 135]]
    assert "subtask_names" not in planned.manifest
    assert pq.read_table(planned.path / "frames.parquet")["subtask_index"].to_pylist() == [0] * 60 + [1] * 45 + [2] * 135


def test_a_plan_file_that_cannot_be_followed_stops_the_runner_at_start_with_the_reason(replay_dataset, tmp_path):
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"steps": [{"subtask": 0}, {"subtask": 1}]}))
    done = subprocess.run(
        [sys.executable, "-m", "aftershock_runner.cli", "drive", "--origin", ORIGIN, "--station", "so101-01",
         "--replay", str(replay_dataset), "--port", "0", "--root", str(tmp_path / "recorded"), "--plan", f"Rules={plan}"],
        env={**os.environ, "AFTERSHOCK_HOME": str(tmp_path / "home")}, capture_output=True, text=True, timeout=120,
    )
    assert done.returncode != 0
    assert f'The plan file {plan}: step 1 needs "frames", a whole number, 1 or more. Only the last step may leave it out.' in done.stdout + done.stderr
    assert "Runner address" not in done.stdout


def test_a_recording_that_numbers_its_subtasks_without_naming_them_reports_none(annotated_dataset, tmp_path):
    unnamed = tmp_path / "dusting_demo"
    shutil.copytree(annotated_dataset, unnamed)
    (unnamed / "meta" / "subtasks.parquet").unlink()
    robot = ReplayRobot(unnamed)
    policy = robot.policy("duster r1")
    robot.begin_episode()
    policy.act(robot.observe(), TASK)
    assert (robot.subtasks, policy.subtasks, policy.subtask_index) == (None, None, None)

    named = ReplayRobot(annotated_dataset)
    policy = named.policy("duster r1")
    named.begin_episode()
    policy.act(named.observe(), TASK)
    assert (policy.subtasks, policy.subtask_index) == (SUBTASKS, 1)


def test_a_takeover_with_a_leader_far_from_the_follower_is_flagged(replay_dataset, tmp_path):
    robot = ReplayRobot(replay_dataset, leader_offset_deg=25.0)
    recorder = LoggerRecorder("so101-01", robot.fps, robot.robot_type, root=tmp_path / "recorded", upload=False)
    controller = Controller(robot, recorder, jump_threshold_deg=10.0)
    loop = ControlLoop(controller, robot.fps).start()
    server = DriveServer(controller, token=TOKEN, origin=ORIGIN, station=STATION, port=0).start()
    try:
        with httpx.Client(base_url=server.url, headers=AUTH, timeout=30.0) as http:
            assert http.post("/settings", json={"jump_threshold_deg": 12}).json()["jump_threshold_deg"] == 12.0
            http.post("/run", json={"model": "m", "task": TASK})
            wait_for(http, lambda s: s["episode"]["t_frames"] >= 3)
            http.post("/takeover")
            human = wait_for(http, lambda s: s["state"] == "human" and s["episode"]["corrections"])
            (correction,) = human["episode"]["corrections"]
            assert correction["flagged"] is True
            assert 25.0 <= correction["jump_deg"] <= 27.0
            http.post("/end", json={"outcome": "failure"})
        (bundle,) = list_bundles(tmp_path / "recorded" / "outbox")
        assert bundle.manifest["corrections"][0]["flagged"] is True
        assert bundle.episode["outcome"] == "failure"
    finally:
        server.stop()
        loop.stop()
        recorder.close(timeout=1.0)


def test_commands_that_do_not_fit_the_state_answer_409_with_a_sentence(drive):
    http = drive["http"]
    for path, body, sentence in (
        ("/handback", None, "There is nothing to hand back: the human is not driving."),
        ("/takeover", None, "Take over works only while the policy is driving or paused."),
        ("/end", {"outcome": "success"}, "There is no run to end."),
        ("/pause", None, "Pause and resume work only while the policy is driving or paused."),
        ("/run", {}, "run needs a model."),
        ("/settings", {"jump_threshold_deg": -3}, "jump_threshold_deg must be a number above 0."),
        ("/event", {"kind": "drop"}, "There is no run to mark a failure event on."),
        ("/event", {"kind": "slip"}, 'A failure event is "drop", "wrong_grasp" or "collision".'),
    ):
        response = http.post(path, json=body) if body is not None else http.post(path)
        assert (response.status_code, response.json()["reason"]) == (409, sentence)
        assert response.json()["status"]["state"] == "idle"
    assert http.post("/dance").status_code == 404
    assert http.post("/run", content=b"not json", headers={"Content-Type": "application/json"}).status_code == 400


def test_failure_events_marked_over_http_are_in_the_status_and_in_the_recorded_episode(drive):
    http = drive["http"]
    http.post("/run", json={"model": "pick-place r2", "task": TASK})
    wait_for(http, lambda s: s["episode"]["t_frames"] >= 10)
    http.post("/pause")
    paused = wait_for(http, lambda s: s["state"] == "paused")["episode"]["t_frames"]

    marked = http.post("/event", json={"kind": "wrong_grasp"})
    assert marked.status_code == 200
    assert marked.json()["episode"]["failure_events"] == [{"kind": "wrong_grasp", "frame": paused - 1}]
    http.post("/pause")
    wait_for(http, lambda s: s["episode"]["t_frames"] >= paused + 10)
    http.post("/pause")
    later = wait_for(http, lambda s: s["state"] == "paused")["episode"]["t_frames"]
    assert http.post("/event", json={"kind": "drop"}).status_code == 200

    ended = http.post("/end", json={"outcome": "failure"})
    events = [{"kind": "wrong_grasp", "frame": paused - 1}, {"kind": "drop", "frame": later - 1}]
    assert ended.json()["episode"]["failure_events"] == events
    (bundle,) = list_bundles(drive["root"] / "outbox")
    assert bundle.manifest["failure_events"] == events
    assert bundle.manifest["frames"] == ended.json()["episode"]["t_frames"]


def test_pause_and_resume_over_http(drive):
    http = drive["http"]
    http.post("/run", json={"model": "m", "task": TASK})
    wait_for(http, lambda s: s["episode"]["t_frames"] >= 3)
    paused = http.post("/pause").json()
    assert paused["state"] == "paused"
    time.sleep(0.3)
    assert http.get("/status").json()["episode"]["t_frames"] == paused["episode"]["t_frames"]
    assert http.post("/pause").json()["state"] == "running"
    wait_for(http, lambda s: s["episode"]["t_frames"] > paused["episode"]["t_frames"])
    assert http.post("/end", json={"outcome": "aborted"}).json()["state"] == "ended"
    assert json.loads((drive["root"] / "outbox" / http.get("/status").json()["episode"]["id"] / "episode.json").read_text())["outcome"] == "aborted"


def test_a_replay_can_give_its_cameras_the_names_the_station_has(replay_dataset):
    robot = ReplayRobot(replay_dataset, camera_names={"top": "overhead"})
    assert robot.cameras == ["overhead", "wrist"]
    assert sorted(robot.observe().images) == ["overhead", "wrist"]
    robot.send_action(np.zeros(6, dtype=np.float32))
    assert sorted(robot.observe().images) == ["overhead", "wrist"]
    with pytest.raises(AftershockError, match='The recording has no camera named "up". It has: top, wrist.'):
        ReplayRobot(replay_dataset, camera_names={"up": "top"})


def test_an_ended_run_says_where_its_upload_is(drive):
    http = drive["http"]
    assert "upload" not in http.post("/run", json={"model": "m", "task": TASK}).json()
    wait_for(http, lambda s: s["episode"]["t_frames"] >= 5)
    ended = http.post("/end", json={"outcome": "failure"}).json()
    # This runner was started without a server to upload to.
    assert ended["upload"] == {
        "state": "off",
        "reason": "The runner has no AFTERSHOCK_URL and AFTERSHOCK_API_KEY, so the run stays on this machine. `aftershock upload` sends it later.",
    }


def test_the_upload_of_a_run_is_waiting_uploaded_or_refused_with_the_servers_reason(tmp_path):
    recorder = LoggerRecorder("so101-01", 30, "so101", root=tmp_path / "recorded", upload=False)
    recorder.begin(TASK, "m", None, None, None)
    for i in range(4):
        recorder.frame(Observation(make_obs(i)["observation.state"], {"top": make_obs(i)["observation.images.top"]}), np.zeros(6, dtype=np.float32), "policy", None, None)
    episode_id = recorder.end("success", [])
    (bundle,) = list_bundles(tmp_path / "recorded" / "outbox")
    try:
        recorder.sends = True
        assert recorder.upload(episode_id) == {"state": "waiting"}
        bundle.note_failure("The server could not be reached.")
        assert recorder.upload(episode_id) == {"state": "waiting", "reason": "The server could not be reached."}
        bundle.set_state(State.REFUSED, reasons=['The station has no camera named "up". It has: top, side, wrist.'], status=422)
        assert recorder.upload(episode_id) == {"state": "refused", "reason": 'The station has no camera named "up". It has: top, side, wrist.'}
        bundle.set_state(State.ENDED)
        assert recorder.upload(episode_id) == {"state": "uploaded"}
    finally:
        recorder.close(timeout=1.0)
