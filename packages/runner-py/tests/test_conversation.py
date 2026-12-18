"""The job API test double answers the shared conversation the way the fixture says. The server is held to the same file."""

import conversation
from conftest import job_body, listing_episode
from job_api_double import API_KEY


def test_the_double_answers_the_shared_conversation(double, recorded):
    fixture = conversation.load()
    wanted = fixture["job"]
    body = job_body(
        model=wanted["model"], method=wanted["method"], steps=wanted["steps"], batch_size=wanted["batch_size"],
        holdout_fraction=wanted["holdout_fraction"],
        data={"pack_ids": ["p1"], "demo_dataset_ids": [], "options": wanted["options"]},
    )
    episode = recorded["episodes"][0]
    job_id = double.queue(body, [listing_episode(episode)], {episode["id"]: episode["files"]})

    conversation.play(double.url, API_KEY, job_id)

    after = fixture["after"]
    record = double.jobs[job_id]
    assert len(record["applied"]) == after["applied_events"]
    assert list(record["log"]) == after["log_tail"]
    assert double.models == [{"name": wanted["model"], "checkpoint": after["checkpoint"], "pack": "Not run yet"}]
    assert record["applied"][-1]["val_action_error"] == after["val_action_error"]
