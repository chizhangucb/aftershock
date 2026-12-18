"""The scripted subtask plan: which subtask each recorded frame is on, and what a plan file may hold."""

import json

import pytest

from aftershock.errors import AftershockError
from aftershock_runner.drive.plan import load_plan, parse_plan


def test_each_step_holds_its_subtask_for_its_frames_and_the_last_step_holds_to_the_end():
    plan = parse_plan({"subtasks": ["reach", "grasp", "lift"], "steps": [{"subtask": 0, "frames": 60}, {"subtask": 1, "frames": 45}, {"subtask": 2}]})
    assert plan.subtasks == ["reach", "grasp", "lift"]
    assert [plan.subtask_at(frame) for frame in (0, 59, 60, 104, 105, 5000)] == [0, 0, 1, 1, 2, 2]


def test_a_plan_shorter_than_the_run_stays_on_its_last_step_and_a_plan_may_come_back_to_a_subtask():
    plan = parse_plan({"steps": [{"subtask": 1, "frames": 2}, {"subtask": 0, "frames": 3}, {"subtask": 1, "frames": 1}]})
    assert plan.subtasks is None
    assert [plan.subtask_at(frame) for frame in range(8)] == [1, 1, 0, 0, 0, 1, 1, 1]


@pytest.mark.parametrize(
    "raw, sentence",
    [
        ([], 'The plan must be a JSON object with a list "steps" of at least one step.'),
        ({"steps": []}, 'The plan must be a JSON object with a list "steps" of at least one step.'),
        ({"steps": [{"frames": 3}]}, 'The plan: step 1 needs "subtask", a whole number, 0 or more.'),
        ({"steps": [{"subtask": True}]}, 'The plan: step 1 needs "subtask", a whole number, 0 or more.'),
        ({"steps": [{"subtask": 0}, {"subtask": 1}]}, 'The plan: step 1 needs "frames", a whole number, 1 or more. Only the last step may leave it out.'),
        ({"steps": [{"subtask": 0, "frames": 0}]}, 'The plan: step 1 needs "frames", a whole number, 1 or more. Only the last step may leave it out.'),
        ({"subtasks": ["reach"], "steps": [{"subtask": 1}]}, 'The plan: step 1 is on subtask 1, but "subtasks" names 1.'),
        ({"subtasks": "reach", "steps": [{"subtask": 0}]}, 'The plan: "subtasks" must be a list of names, for example ["reach", "grasp"]. Leave it out to count through the station task\'s subtasks.'),
    ],
)
def test_a_plan_that_cannot_be_followed_is_refused_in_words(raw, sentence):
    with pytest.raises(AftershockError) as refusal:
        parse_plan(raw)
    assert str(refusal.value) == sentence


def test_a_plan_file_is_read_and_one_that_is_missing_or_not_json_is_named(tmp_path):
    good = tmp_path / "plan.json"
    good.write_text(json.dumps({"steps": [{"subtask": 3, "frames": 10}, {"subtask": 4}]}))
    assert [load_plan(good).subtask_at(frame) for frame in (9, 10)] == [3, 4]

    bad = tmp_path / "bad.json"
    bad.write_text("subtask: 0")
    with pytest.raises(AftershockError) as refusal:
        load_plan(bad)
    assert str(refusal.value) == f"The plan file {bad} is not JSON."
    with pytest.raises(AftershockError) as refusal:
        load_plan(tmp_path / "none.json")
    assert str(refusal.value) == f"The plan file {tmp_path / 'none.json'} cannot be read: No such file or directory."
