"""Plays tests/fixtures/job_api_conversation.json against a job API: the test double here, the real server in the live test."""

from __future__ import annotations

import json
import uuid
from pathlib import Path

import httpx

FIXTURE = Path(__file__).parent / "fixtures" / "job_api_conversation.json"


def new_uuid() -> str:
    return str(uuid.uuid4())


def load() -> dict:
    return json.loads(FIXTURE.read_text())


class Variables:
    """$job is given; every other $name is a fresh UUID the first time it is asked for."""

    def __init__(self, job_id: str):
        self.values = {"$job": job_id}

    def fill(self, value):
        if isinstance(value, str):
            for name in sorted({part for part in value.replace("/", " ").split() if part.startswith("$")}, key=len, reverse=True):
                value = value.replace(name, self.values.setdefault(name, str(uuid.uuid4())))
            return value
        if isinstance(value, list):
            return [self.fill(item) for item in value]
        if isinstance(value, dict):
            return {key: self.fill(item) for key, item in value.items()}
        return value


def contains(answer, expected) -> bool:
    """Every key of `expected` is in `answer` with the same value, at every depth. Lists must be equal."""
    if isinstance(expected, dict):
        return isinstance(answer, dict) and all(key in answer and contains(answer[key], item) for key, item in expected.items())
    return answer == expected


def play(base_url: str, api_key: str, job_id: str) -> None:
    fixture = load()
    variables = Variables(job_id)
    with httpx.Client(base_url=base_url, timeout=30.0) as http:
        for step in fixture["steps"]:
            headers = {"Authorization": f"Bearer {step.get('key', api_key)}"}
            body = variables.fill(step.get("body"))
            response = http.request(step["method"], variables.fill(step["path"]), json=body, headers=headers)
            assert response.status_code == step["status"], f'{step["name"]}: answered {response.status_code} {response.text[:300]}'
            if "response" in step:
                assert contains(response.json(), variables.fill(step["response"])), f'{step["name"]}: answered {response.text[:600]}'
            if "episodes" in step:
                episodes = response.json()["episodes"]
                assert len(episodes) == step["episodes"], step["name"]
                for episode in episodes:
                    assert set(fixture["episode_keys"]) <= set(episode), f'{step["name"]}: an episode lacks {set(fixture["episode_keys"]) - set(episode)}'
                    assert episode["files"], step["name"]
                    for f in episode["files"]:
                        assert set(fixture["file_keys"]) <= set(f), step["name"]
