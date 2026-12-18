import numpy as np
import pytest

from aftershock_runner.drive.control import Command, Controller, Mode, Refused, jump_deg, next_mode, sync_progress
from aftershock_runner.drive.lerobot_robot import LeRobotRobot
from aftershock_runner.drive.plan import parse_plan
from aftershock_runner.drive.robot import Observation, step_toward

IMAGE = np.zeros((4, 6, 3), dtype=np.uint8)


class FakePolicy:
    name, loaded = "fake", True

    def __init__(self, on=(), subtasks=None):
        """`on` is the subtask the policy says it is on, step by step; past its end, and by default, it says none."""
        self.resets, self.steps, self.on = 0, 0, list(on)
        self.subtask_index, self.subtasks = None, subtasks

    def reset(self):
        self.resets += 1

    def act(self, obs, task):
        self.subtask_index = self.on[self.steps] if self.steps < len(self.on) else None
        self.steps += 1
        return obs.state + 1.0


class FakeRobot:
    """A follower that moves to whatever it is sent, and a leader that starts `leader_away` degrees off and then commands `human_offset` past the follower."""

    mode, replay_label, robot_type, cameras, fps, source_ref, exhausted = "robot", None, "fake", ["top"], 30, None, False

    def __init__(self, leader_away=12.0, human_offset=1.0):
        self.state = np.zeros(3, dtype=np.float32)
        self.leader = self.state + leader_away
        self.human_offset = human_offset
        self.calls = []
        self.fake_policy = FakePolicy()

    def begin_episode(self):
        self.calls.append("begin_episode")

    def observe(self):
        return Observation(self.state.copy(), {"top": IMAGE})

    def send_action(self, action):
        self.state = np.asarray(action, dtype=np.float32)
        return self.state.copy()

    def leader_action(self):
        return self.state + self.human_offset

    def sync_leader(self, target):
        self.leader = step_toward(self.leader, target, 4.0)
        return float(np.max(np.abs(self.leader - target)))

    def release_leader(self):
        self.calls.append("release_leader")

    def hold_leader(self):
        self.calls.append("hold_leader")

    def policy(self, model):
        return self.fake_policy if model == "fake" else None


class FakeRecorder:
    def __init__(self):
        self.frames, self.subtasks, self.subtask_names, self.ended, self.begun = [], [], None, None, None
        self.failure_events = []

    def begin(self, task, model, planner, source_ref, subtasks):
        self.begun, self.subtask_names = (task, model, planner, source_ref), subtasks
        return task or "the station's task"

    def frame(self, obs, action, driver, policy_action, subtask_index):
        self.frames.append((driver, float(action[0]), float(policy_action[0])))
        self.subtasks.append(subtask_index)

    def failure_event(self, kind, frame):
        self.failure_events.append((kind, frame))

    def end(self, outcome, corrections):
        self.ended = (outcome, corrections)
        return "episode-1"

    def upload(self, episode_id):
        return {"state": "waiting"}


def controller(**robot_options):
    robot, recorder = FakeRobot(**robot_options), FakeRecorder()
    return Controller(robot, recorder, jump_threshold_deg=5.0, sync_tolerance_deg=2.0), robot, recorder


def test_the_transition_table_in_literals():
    assert next_mode(Mode.IDLE, Command.RUN) is Mode.RUNNING
    assert next_mode(Mode.RUNNING, Command.PAUSE) is Mode.PAUSED
    assert next_mode(Mode.PAUSED, Command.PAUSE) is Mode.RUNNING
    assert next_mode(Mode.RUNNING, Command.TAKEOVER) is Mode.SYNCING
    assert next_mode(Mode.PAUSED, Command.TAKEOVER) is Mode.SYNCING
    assert next_mode(Mode.SYNCING, Command.SYNCED) is Mode.HUMAN
    assert next_mode(Mode.HUMAN, Command.HANDBACK) is Mode.RUNNING
    assert next_mode(Mode.HUMAN, Command.END) is Mode.ENDED
    assert next_mode(Mode.ENDED, Command.RUN) is Mode.RUNNING


@pytest.mark.parametrize(
    "mode, command, sentence",
    [
        (Mode.RUNNING, Command.RUN, "A run is already going. End it first."),
        (Mode.IDLE, Command.TAKEOVER, "Take over works only while the policy is driving or paused."),
        (Mode.HUMAN, Command.TAKEOVER, "Take over works only while the policy is driving or paused."),
        (Mode.HUMAN, Command.PAUSE, "Pause and resume work only while the policy is driving or paused."),
        (Mode.RUNNING, Command.HANDBACK, "There is nothing to hand back: the human is not driving."),
        (Mode.IDLE, Command.END, "There is no run to end."),
        (Mode.ENDED, Command.END, "There is no run to end."),
    ],
)
def test_a_command_that_does_not_fit_the_state_is_refused_in_words(mode, command, sentence):
    with pytest.raises(Refused) as refusal:
        next_mode(mode, command)
    assert str(refusal.value) == sentence


def test_jump_is_the_largest_joint_difference():
    assert jump_deg(np.array([1.0, -7.0, 3.0]), np.array([0.0, 0.0, 0.0])) == 7.0
    assert jump_deg(np.array([10.0, 20.0]), np.array([10.0, 20.0])) == 0.0


def test_sync_progress_runs_from_the_first_error_to_the_tolerance():
    assert sync_progress(12.0, 12.0, 2.0) == 0.0
    assert sync_progress(7.0, 12.0, 2.0) == 0.5
    assert sync_progress(2.0, 12.0, 2.0) == 1.0
    assert sync_progress(1.0, 1.0, 2.0) == 1.0


def test_step_toward_moves_each_joint_by_at_most_the_step():
    assert step_toward(np.array([0.0, 10.0]), np.array([5.0, 0.0]), 2.0).tolist() == [2.0, 8.0]
    assert step_toward(np.array([0.0]), np.array([1.5]), 2.0).tolist() == [1.5]


def test_a_run_records_policy_frames_and_passes_model_planner_and_task():
    control, robot, recorder = controller()
    control.run("fake", "Rules script", "Pick up the tube")
    for _ in range(3):
        control.tick()

    assert recorder.begun == ("Pick up the tube", "fake", "Rules script", None)
    assert recorder.frames == [("policy", 1.0, 1.0), ("policy", 2.0, 2.0), ("policy", 3.0, 3.0)]
    status = control.status()
    assert status["state"] == "running"
    assert status["policy"] == {"name": "fake", "loaded": True}
    assert status["episode"]["t_frames"] == 3
    assert status["episode"]["driver"] == "policy"
    assert control.image("top") is IMAGE


def test_the_subtask_the_policy_says_it_is_on_goes_on_each_frame_and_into_the_status():
    control, robot, recorder = controller()
    robot.fake_policy = FakePolicy(on=[0, 0, 2, None, 1], subtasks=["reach", "grasp", "lift"])
    control.run("fake", None, "Pick up the tube")
    assert recorder.subtask_names == ["reach", "grasp", "lift"]
    assert control.status()["episode"]["subtask"] is None

    seen = []
    for _ in range(5):
        control.tick()
        seen.append(control.status()["episode"]["subtask"])
    assert recorder.subtasks == [0, 0, 2, None, 1]
    assert seen == [{"index": 0, "name": "reach"}, {"index": 0, "name": "reach"}, {"index": 2, "name": "lift"}, None, {"index": 1, "name": "grasp"}]

    # A person drives: the policy still runs for its wanted action, and what it says about the subtask is still recorded.
    robot.fake_policy.on += [1, 2]
    control.takeover()
    while control.mode is not Mode.HUMAN:
        control.tick()
    control.tick()
    control.tick()
    assert recorder.subtasks[5:] == [1, 2]
    assert [frame[0] for frame in recorder.frames[5:]] == ["human", "human"]


def test_a_policy_with_no_list_of_its_own_reports_a_bare_index_and_one_that_says_nothing_records_none():
    control, robot, recorder = controller()
    robot.fake_policy = FakePolicy(on=[3])
    control.run("fake", None, None)
    control.tick()
    control.tick()
    assert recorder.subtask_names is None
    assert recorder.subtasks == [3, None]
    assert control.status()["episode"]["subtask"] is None
    control.end("success")

    robot.fake_policy.steps = 0
    control.run("fake", None, None)
    control.tick()
    assert control.status()["episode"]["subtask"] == {"index": 3, "name": None}


def test_a_run_started_with_a_planner_that_has_a_scripted_plan_follows_the_plan_by_recorded_frames():
    robot, recorder = FakeRobot(), FakeRecorder()
    plan = parse_plan({"subtasks": ["reach", "grasp", "lift"], "steps": [{"subtask": 0, "frames": 2}, {"subtask": 1, "frames": 3}, {"subtask": 2}]})
    control = Controller(robot, recorder, plans={"Rules": plan}, jump_threshold_deg=5.0, sync_tolerance_deg=2.0)
    # The policy says something else on every step. A run with a plan does not listen to it.
    robot.fake_policy = FakePolicy(on=[2] * 20, subtasks=["its own a", "its own b", "its own c"])
    control.run("fake", "Rules", "Pick up the tube")
    assert recorder.subtask_names == ["reach", "grasp", "lift"]
    assert control.status()["episode"]["subtask"] is None

    control.tick()
    control.tick()
    assert control.status()["episode"]["subtask"] == {"index": 0, "name": "reach"}
    control.tick()
    assert control.status()["episode"]["subtask"] == {"index": 1, "name": "grasp"}
    # Paused, and then while the leader arm syncs, no frame is recorded and the plan does not move on.
    control.pause()
    for _ in range(4):
        control.tick()
    control.takeover()
    while control.mode is not Mode.HUMAN:
        control.tick()
    assert recorder.subtasks == [0, 0, 1]
    # Frames a person drives count like any other.
    for _ in range(3):
        control.tick()
    assert recorder.subtasks == [0, 0, 1, 1, 1, 2]
    assert [frame[0] for frame in recorder.frames] == ["policy"] * 3 + ["human"] * 3
    assert control.status()["episode"]["subtask"] == {"index": 2, "name": "lift"}
    control.end("success")

    # The next run starts the plan again, and a run with another planner, or none, is the policy's own.
    control.run("fake", "Rules", "Pick up the tube")
    control.tick()
    assert recorder.subtasks[6:] == [0]
    control.end("success")
    robot.fake_policy.steps = 0
    control.run("fake", "Gemini", "Pick up the tube")
    control.tick()
    assert recorder.subtask_names == ["its own a", "its own b", "its own c"]
    assert control.status()["episode"]["subtask"] == {"index": 2, "name": "its own c"}


def test_a_plan_without_names_counts_through_the_station_tasks_subtasks():
    robot, recorder = FakeRobot(), FakeRecorder()
    control = Controller(robot, recorder, plans={"Rules": parse_plan({"steps": [{"subtask": 0, "frames": 1}, {"subtask": 3}]})})
    control.run("fake", "Rules", None)
    control.tick()
    control.tick()
    assert recorder.subtask_names is None
    assert recorder.subtasks == [0, 3]
    assert control.status()["episode"]["subtask"] == {"index": 3, "name": None}


def test_pause_holds_the_robot_and_records_nothing():
    control, robot, recorder = controller()
    control.run("fake", None, None)
    control.tick()
    control.pause()
    control.tick()
    control.tick()
    assert (control.status()["state"], len(recorder.frames), robot.state[0]) == ("paused", 1, 1.0)
    control.pause()
    control.tick()
    assert (control.status()["state"], len(recorder.frames)) == ("running", 2)


def test_takeover_syncs_the_leader_before_the_human_gets_control():
    control, robot, recorder = controller(leader_away=12.0)
    control.run("fake", None, None)
    control.tick()
    control.takeover()
    assert control.status()["state"] == "syncing"
    assert control.status()["sync"] == {"progress": 0.0, "joint_error_deg": None}

    seen = []
    while control.status()["state"] == "syncing":
        control.tick()
        seen.append(control.status()["sync"])

    # The leader is 11 degrees from the follower (which moved to 1) and closes 4 degrees per step.
    assert seen == [
        {"progress": 0.0, "joint_error_deg": 7.0},
        {"progress": 0.8, "joint_error_deg": 3.0},
        {"progress": 1.0, "joint_error_deg": 0.0},
    ]
    assert control.status()["state"] == "human"
    assert robot.calls == ["begin_episode", "release_leader"]
    assert len(recorder.frames) == 1


def test_the_first_human_command_sets_the_jump_and_handback_closes_the_correction():
    control, robot, recorder = controller(leader_away=0.0, human_offset=1.5)
    control.run("fake", None, None)
    control.tick()
    control.tick()
    control.takeover()
    control.tick()
    for _ in range(3):
        control.tick()
    assert control.status()["episode"]["driver"] == "human"
    control.handback()
    control.tick()
    episode_id = control.end("success")

    assert episode_id == "episode-1"
    assert [driver for driver, _, _ in recorder.frames] == ["policy", "policy", "human", "human", "human", "policy"]
    # While the human drives, the policy's own action is still recorded beside the sent one.
    assert recorder.frames[2] == ("human", 3.5, 3.0)
    assert recorder.ended == ("success", [{"start_frame": 2, "end_frame": 5, "jump_deg": 1.5, "flagged": False}])
    assert control.status()["state"] == "ended"
    assert control.status()["episode"]["id"] == "episode-1"
    assert robot.fake_policy.resets == 2
    assert robot.calls[-2:] == ["hold_leader", "hold_leader"]


def test_a_first_command_beyond_the_threshold_flags_the_correction():
    control, robot, recorder = controller(leader_away=0.0, human_offset=8.0)
    control.run("fake", None, None)
    control.tick()
    control.takeover()
    control.tick()
    control.tick()
    control.end("failure")
    assert recorder.ended == ("failure", [{"start_frame": 1, "end_frame": 2, "jump_deg": 8.0, "flagged": True}])


def test_the_threshold_can_be_set_and_decides_the_next_correction():
    control, robot, recorder = controller(leader_away=0.0, human_offset=8.0)
    control.set_jump_threshold(9.0)
    assert control.status()["jump_threshold_deg"] == 9.0
    control.run("fake", None, None)
    control.tick()
    control.takeover()
    control.tick()
    control.tick()
    control.end("success")
    assert recorder.ended[1][0]["flagged"] is False
    for bad in (0, -1, "ten", None, True):
        with pytest.raises(Refused, match="jump_threshold_deg must be a number above 0"):
            control.set_jump_threshold(bad)


def test_two_takeovers_make_two_corrections():
    control, robot, recorder = controller(leader_away=0.0)
    control.run("fake", None, None)
    for _ in range(2):
        control.tick()
        control.takeover()
        control.tick()
        control.tick()
        control.handback()
    control.end("success")
    assert [(c["start_frame"], c["end_frame"]) for c in recorder.ended[1]] == [(1, 2), (3, 4)]


def test_a_failure_event_goes_on_the_frame_recorded_last_whoever_drives_and_into_the_status():
    c, robot, recorder = controller(leader_away=1.0)
    c.run("fake", None, None)
    for _ in range(3):
        c.tick()
    c.failure_event("wrong_grasp")
    c.failure_event("wrong_grasp")
    c.pause()
    c.failure_event("collision")
    c.takeover()
    for _ in range(3):
        c.tick()
    assert c.mode is Mode.HUMAN
    c.failure_event("drop")

    assert recorder.failure_events == [("wrong_grasp", 2), ("collision", 2), ("drop", 4)]
    events = [{"kind": "wrong_grasp", "frame": 2}, {"kind": "collision", "frame": 2}, {"kind": "drop", "frame": 4}]
    assert c.status()["episode"]["failure_events"] == events
    c.end("failure")
    assert c.status()["episode"]["failure_events"] == events

    c.run("fake", None, None)
    assert c.status()["episode"]["failure_events"] == []


def test_a_failure_event_needs_a_run_with_a_frame_and_one_of_the_three_kinds():
    c, robot, recorder = controller()
    with pytest.raises(Refused, match="There is no run to mark a failure event on."):
        c.failure_event("drop")
    c.run("fake", None, None)
    with pytest.raises(Refused, match="The run has no frames yet. A failure event goes on a recorded frame."):
        c.failure_event("drop")
    c.tick()
    for kind in ("slip", None, ["drop"]):
        with pytest.raises(Refused, match='A failure event is "drop", "wrong_grasp" or "collision".'):
            c.failure_event(kind)
    c.end("failure")
    with pytest.raises(Refused, match="There is no run to mark a failure event on."):
        c.failure_event("drop")
    assert recorder.failure_events == []


def test_run_refuses_a_model_with_no_checkpoint_and_an_empty_run_cannot_end():
    control, robot, recorder = controller()
    with pytest.raises(Refused, match='No checkpoint is loaded for the model "pi0.5 r3"'):
        control.run("pi0.5 r3", None, None)
    assert control.status()["state"] == "idle"
    control.run("fake", None, None)
    with pytest.raises(Refused, match="The run has no frames yet"):
        control.end("success")
    with pytest.raises(Refused, match='outcome must be "success", "failure" or "aborted"'):
        control.end("great")


# ---- the lerobot hardware adapter, against fakes with lerobot's method names. No hardware was used. ----


class FakeFollower:
    action_features = {"shoulder_pan.pos": float, "gripper.pos": float}
    observation_features = {"shoulder_pan.pos": float, "gripper.pos": float, "top": (480, 640, 3)}

    def __init__(self):
        self.sent = []

    def get_observation(self):
        return {"gripper.pos": 30.0, "shoulder_pan.pos": -12.5, "top": IMAGE}

    def send_action(self, action):
        self.sent.append(action)
        return {key: min(value, 20.0) for key, value in action.items()}


class FakeLeader:
    def __init__(self):
        self.position = {"shoulder_pan.pos": 0.0, "gripper.pos": 0.0}
        self.calls = []

    def get_action(self):
        return dict(self.position)

    def enable_torque(self):
        self.calls.append("enable_torque")

    def disable_torque(self):
        self.calls.append("disable_torque")

    def send_feedback(self, feedback):
        self.calls.append(("send_feedback", feedback))
        self.position = dict(feedback)


def test_lerobot_adapter_maps_joints_and_cameras_in_the_followers_order():
    robot = LeRobotRobot(FakeFollower(), FakeLeader(), fps=30)
    obs = robot.observe()
    assert (robot.joints, robot.cameras, robot.mode, robot.replay_label) == (["shoulder_pan", "gripper"], ["top"], "robot", None)
    assert obs.state.tolist() == [-12.5, 30.0]
    assert obs.images["top"] is IMAGE


def test_lerobot_adapter_returns_the_action_the_follower_really_sent():
    follower = FakeFollower()
    robot = LeRobotRobot(follower, FakeLeader(), fps=30)
    sent = robot.send_action(np.array([5.0, 45.0], dtype=np.float32))
    assert follower.sent == [{"shoulder_pan.pos": 5.0, "gripper.pos": 45.0}]
    assert sent.tolist() == [5.0, 20.0]


def test_lerobot_adapter_drives_the_leader_to_the_follower_in_bounded_steps_then_frees_it():
    leader = FakeLeader()
    robot = LeRobotRobot(FakeFollower(), leader, fps=30, sync_speed_deg_s=60.0)
    target = np.array([5.0, -1.0], dtype=np.float32)

    errors = [robot.sync_leader(target) for _ in range(4)]
    robot.release_leader()
    robot.hold_leader()

    assert errors == [5.0, 3.0, 1.0, 0.0]
    assert leader.calls == [
        "enable_torque",
        ("send_feedback", {"shoulder_pan.pos": 2.0, "gripper.pos": -1.0}),
        ("send_feedback", {"shoulder_pan.pos": 4.0, "gripper.pos": -1.0}),
        ("send_feedback", {"shoulder_pan.pos": 5.0, "gripper.pos": -1.0}),
        ("send_feedback", {"shoulder_pan.pos": 5.0, "gripper.pos": -1.0}),
        "disable_torque",
        "enable_torque",
    ]
    assert robot.leader_action().tolist() == [5.0, -1.0]
