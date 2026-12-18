"""`aftershock-runner train`: register, settle what an earlier process left, then claim and run jobs."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Callable

from aftershock.client import Retry

from . import __version__, machine as machines
from .backends import Settings, TrainBackend, registry
from .job import State, recover, run_job
from .protocol import JobClient, new_id

POLL_S = 5.0


def runner_identity(home: Path) -> str:
    """A UUID made once per machine home, so registering again is the same runner."""
    path = home / "runner" / "runner.json"
    if path.is_file():
        return json.loads(path.read_text())["id"]
    path.parent.mkdir(parents=True, exist_ok=True)
    identity = new_id()
    path.write_text(json.dumps({"id": identity}))
    return identity


def available_backends(settings: Settings) -> dict[str, str | None]:
    """Backend name -> None when usable, else why not."""
    return {name: cls.available(settings) for name, cls in registry().items()}


def register_body(settings: Settings, machine: machines.Machine, name: str) -> dict:
    return {
        "id": runner_identity(settings.home),
        "name": name,
        "host": machine.host,
        "gpus": [
            {"name": g.name, "memory_total_gb": g.memory_total_gb, "memory_free_gb": g.memory_free_gb} for g in machine.gpus
        ],
        "backends": [name for name, missing in available_backends(settings).items() if missing is None],
        "version": __version__,
    }


def _until_reachable(call: Callable[[], object], log: Callable[[str], None], sleep: Callable[[float], None]):
    delay = 1.0
    while True:
        try:
            return call()
        except Retry as err:
            log(f"{err} Trying again in {delay:.0f} s.")
            sleep(delay)
            delay = min(60.0, delay * 2)


def serve(
    client: JobClient,
    settings: Settings,
    *,
    name: str,
    once: bool = False,
    poll_s: float = POLL_S,
    log: Callable[[str], None] = print,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    """Returns 0, or 1 when --once ran a job that did not end done."""
    machine = machines.detect()
    runner_id = _until_reachable(lambda: client.register(register_body(settings, machine, name)), log, sleep)
    log(f"Registered as runner {runner_id} ({name} on {machine.host}).")
    recover(client, settings.home, log)

    def make_backends(work: Path) -> list[TrainBackend]:
        return [cls(settings, work, machine) for cls in registry().values()]

    claim_id = new_id()
    while True:
        raw = _until_reachable(lambda: client.claim(runner_id, claim_id), log, sleep)
        held, claim_id = claim_id, new_id()
        if raw is None:
            sleep(poll_s)
            continue
        log(f"Claimed job {raw.get('id')}: {raw.get('model')}.")
        # Free memory changes between jobs; the guard needs today's number.
        machine = machines.detect()
        state = run_job(client, raw, settings, machine, make_backends, claim_id=held, log=log)
        log(f"Job {raw.get('id')} is {state.value}.")
        if once:
            return 0 if state is State.DONE else 1
