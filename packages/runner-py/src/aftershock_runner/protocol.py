"""AfterShock runner protocol v1, plane A: the training job API. One method per request in the contract."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from aftershock.client import IngestClient
from aftershock.errors import AftershockError

FAMILIES = ("smolvla", "pi05", "other")
METHODS = ("full", "lora")
EVENT_STATES = ("preparing", "training", "done", "failed")
MAX_LOG_LINES = 50
LEASE_S = 120.0


class ProtocolError(AftershockError):
    """The server sent something the contract does not allow."""


@dataclass(frozen=True)
class Base:
    name: str
    family: str
    hub_path: str | None


@dataclass(frozen=True)
class DataOptions:
    trim_before_takeover_s: float = 0.0
    rescue_weight: float = 1.0
    include_recovery: bool = True
    drop_intervention: bool = False


@dataclass(frozen=True)
class Job:
    id: str
    model: str
    base: Base
    method: str
    steps: int
    batch_size: int
    holdout_fraction: float
    options: DataOptions
    export_url: str


def parse_job(body: Any) -> Job:
    try:
        base = body["base"]
        family, method = base["family"], body["method"]
        if family not in FAMILIES:
            raise ProtocolError(f'The job names a base family the runner does not know: "{family}".')
        if method not in METHODS:
            raise ProtocolError(f'The job names a method the runner does not know: "{method}".')
        options = (body.get("data") or {}).get("options") or {}
        job = Job(
            id=str(body["id"]),
            model=str(body["model"]),
            base=Base(str(base["name"]), family, base.get("hub_path") or None),
            method=method,
            steps=int(body["steps"]),
            batch_size=int(body["batch_size"]),
            holdout_fraction=float(body.get("holdout_fraction", 0.1)),
            options=DataOptions(
                trim_before_takeover_s=float(options.get("trim_before_takeover_s", 0)),
                rescue_weight=float(options.get("rescue_weight", 1)),
                include_recovery=bool(options.get("include_recovery", True)),
                drop_intervention=bool(options.get("drop_intervention", False)),
            ),
            export_url=str(body["export"]["url"]),
        )
    except (KeyError, TypeError, ValueError) as err:
        raise ProtocolError(f"The job the server sent is not a valid job: {err!r}.") from None
    if job.steps <= 0 or job.batch_size <= 0 or not 0 <= job.holdout_fraction < 1:
        raise ProtocolError("The job has steps, batch_size or holdout_fraction out of range.")
    return job


class JobClient(IngestClient):
    """Same Bearer key, error classes and signed-URL downloads as the ingest client."""

    def register(self, body: dict) -> str:
        return self._call("POST", "/api/v1/runner/register", body)["runner_id"]

    def claim(self, runner_id: str, claim_id: str) -> dict | None:
        """The raw job, or None. claim_id makes a claim whose answer was lost safe to send again."""
        return self._call("POST", "/api/v1/runner/claim", {"id": claim_id, "runner_id": runner_id})["job"]

    def dataset(self, export_url: str) -> dict:
        return self._call("GET", export_url)

    def event(self, job_id: str, body: dict) -> dict:
        return self._call("POST", f"/api/v1/runner/jobs/{job_id}/events", body)


def new_id() -> str:
    return str(uuid.uuid4())
