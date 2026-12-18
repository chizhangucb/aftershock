import numpy as np
import pytest

from aftershock.bundle import fps_measured, has_policy_action
from aftershock.errors import FrameError
from aftershock.schema import check_outcome, check_task, parse_frame, run_length
from aftershock.uploader import backoff_delay

IMAGE = np.zeros((48, 64, 3), dtype=np.uint8)
STATE = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]


@pytest.mark.parametrize(
    "obs",
    [
        {"observation.state": STATE, "observation.images.top": IMAGE},
        {"state": STATE, "images": {"top": IMAGE}},
        {"observation.state": np.array(STATE), "observation.images": {"top": IMAGE}},
    ],
)
def test_the_three_documented_obs_forms_parse_to_the_same_frame(obs):
    frame = parse_frame(obs, STATE, "human", STATE)
    assert frame.state.tolist() == STATE
    assert frame.state.dtype == np.float32
    assert list(frame.images) == ["top"]
    assert frame.driver == "human"
    assert frame.layout.describe() == "state[6], action[6], cameras: top 48x64"


@pytest.mark.parametrize(
    "obs, action, kwargs, message",
    [
        ({"observation.images.top": IMAGE}, STATE, {}, "obs has no joint state"),
        ({"state": STATE}, STATE, {}, "obs has no camera image"),
        ({"state": STATE, "images": {"top": IMAGE}, "gripper_force": 1.0}, STATE, {}, "does not know: 'gripper_force'"),
        ({"state": STATE, "images": {"top": IMAGE.astype(np.float32)}}, STATE, {}, "dtype uint8"),
        ({"state": STATE, "images": {"top": np.zeros((3, 48, 64), np.uint8)}}, STATE, {}, "shape (height, width, 3)"),
        ({"state": STATE, "images": {"top": np.zeros((47, 64, 3), np.uint8)}}, STATE, {}, "even height and width"),
        ({"state": STATE, "images": {"top": IMAGE.tolist()}}, STATE, {}, "must be a numpy array"),
        ({"state": STATE, "images": {"my cam": IMAGE}}, STATE, {}, "Camera name 'my cam' is not usable"),
        ({"state": STATE, "images": {"top": IMAGE}}, STATE, {"driver": "robot"}, 'driver must be "policy" or "human"'),
        ({"state": STATE, "images": {"top": IMAGE}}, STATE, {"policy_action": [1.0, 2.0]}, "policy_action has 2 values but sent_action has 6"),
        ({"state": STATE, "images": {"top": IMAGE}}, [float("nan")] * 6, {}, "sent_action contains NaN"),
        ({"state": STATE, "images": {"top": IMAGE}}, "go", {}, "sent_action must be a flat list of numbers"),
        ({"state": STATE, "images": {"top": IMAGE}}, STATE, {"subtask_index": -1}, "subtask_index must be a whole number"),
        ([1, 2, 3], STATE, {}, "obs must be a dict"),
    ],
)
def test_frames_outside_the_schema_are_refused_with_a_reason(obs, action, kwargs, message):
    with pytest.raises(FrameError) as err:
        parse_frame(obs, action, **kwargs)
    assert message in str(err.value)


def test_task_and_outcome_checks():
    assert check_task("  Lift the tube ") == "Lift the tube"
    for bad in (None, "", "   "):
        with pytest.raises(FrameError, match="The task is empty"):
            check_task(bad)
    assert check_outcome("aborted") == "aborted"
    with pytest.raises(FrameError, match='outcome must be "success", "failure" or "aborted", got \'done\''):
        check_outcome("done")


def test_run_length_of_drivers():
    assert run_length(["policy", "policy", "human", "human", "human", "policy"]) == [
        ["policy", 0, 2],
        ["human", 2, 3],
        ["policy", 5, 1],
    ]
    assert run_length([]) == []


def test_fps_measured_on_a_steady_clock():
    assert fps_measured([i / 30 for i in range(90)], 30) == {"mean": 30.0, "min": 30.0, "max": 30.0}


def test_fps_measured_sees_a_one_second_stall():
    stamps = [i / 30 for i in range(60)] + [(i + 30) / 30 for i in range(60, 120)]
    assert fps_measured(stamps, 30) == {"mean": 23.96, "min": 15.0, "max": 30.0}


def test_fps_measured_falls_back_to_nominal_for_one_frame():
    assert fps_measured([0.0], 30) == {"mean": 30.0, "min": 30.0, "max": 30.0}


def test_has_policy_action():
    assert has_policy_action(["policy", "human"], [False, True]) is True
    assert has_policy_action(["policy", "policy"], [False, True]) is False
    assert has_policy_action(["human", "human"], [True, True]) is False


def test_backoff_doubles_up_to_the_cap():
    assert [backoff_delay(n) for n in range(1, 9)] == [1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 60.0, 60.0]
