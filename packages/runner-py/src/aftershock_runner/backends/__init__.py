"""Training backends. One interface, a registry keyed by name."""

from __future__ import annotations

import hashlib
import os
import re
import signal
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator, Protocol

from aftershock.errors import AftershockError

from ..machine import Machine
from ..protocol import Job


class TrainFailed(AftershockError):
    """The training program stopped without finishing. The message is the reason sent to the server."""


@dataclass(frozen=True)
class Settings:
    """What the operator chose when starting the runner."""

    home: Path
    lerobot_train: str | None = None
    openpi_dir: Path | None = None
    openpi_config: str | None = None
    openpi_repo_id: str | None = None
    openpi_framework: str = "jax"
    uv: str = "uv"
    val_frames: int = 16
    hf_home: str | None = None


@dataclass(frozen=True)
class Progress:
    line: str
    step: int | None = None
    loss: float | None = None
    # Progress bars feed the step counter but are noise in a log.
    log: bool = True
    # The runner's own lines (the command it starts, what it decided). They are reported at once, because the
    # training program's output would push them out of the 50 lines an event may carry.
    announce: bool = False


@dataclass(frozen=True)
class Estimate:
    gpu_memory_gb: tuple[float, float | None] | None  # (low, high); no high means "over low"
    seconds: float | None
    source: str

    def sentence(self) -> str | None:
        parts = []
        if self.gpu_memory_gb:
            low, high = self.gpu_memory_gb
            parts.append(f"over {low:g} GB of GPU memory" if high is None else f"about {low:g} to {high:g} GB of GPU memory")
        if self.seconds:
            minutes = max(1, round(self.seconds / 60))
            parts.append(f"about {minutes} minute{'' if minutes == 1 else 's'} of training")
        return f"Estimate: {', '.join(parts)}. Source: {self.source}." if parts else None


@dataclass(frozen=True)
class Checkpoint:
    uri: str
    size_bytes: int
    sha256: str | None = None

    def wire(self) -> dict:
        body = {"uri": self.uri, "size_bytes": self.size_bytes}
        if self.sha256:
            body["sha256"] = self.sha256
        return body


@dataclass(frozen=True)
class Validation:
    action_error: float
    frames: int
    note: str


class TrainBackend(Protocol):
    name: str

    def supports(self, job: Job) -> str | None:
        """None when this backend can run the job, else the reason as a plain sentence."""

    def estimate(self, job: Job, machine: Machine) -> Estimate: ...

    def dataset_repo_id(self, job: Job) -> str: ...

    def prepare(self, job: Job, dataset_dir: Path) -> None: ...

    def run(self, job: Job) -> Iterator[Progress]: ...

    def stop(self) -> None: ...

    def checkpoint(self) -> Checkpoint: ...

    def validate(self, job: Job, val_dir: Path, repo_id: str) -> Validation | None: ...


@dataclass
class Process:
    """A training subprocess whose output is read line by line. Progress bars end lines with \\r."""

    command: list[str]
    cwd: Path | None = None
    env: dict[str, str] = field(default_factory=dict)
    _proc: subprocess.Popen | None = None
    tail: list[str] = field(default_factory=list)

    def lines(self) -> Iterator[str]:
        self._proc = subprocess.Popen(
            self.command,
            cwd=self.cwd,
            env={**os.environ, **self.env},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        pending = b""
        while True:
            block = self._proc.stdout.read1(65536)
            if not block:
                break
            *whole, pending = re.split(rb"[\r\n]", pending + block)
            for raw in whole:
                line = raw.decode("utf-8", "replace").strip()
                if line:
                    self.tail = [*self.tail[-39:], line]
                    yield line
        if pending.strip():
            yield pending.decode("utf-8", "replace").strip()
        code = self._proc.wait()
        if code != 0:
            raise TrainFailed(f"{Path(self.command[0]).name} stopped with exit code {code}. {failure_line(self.tail)[:300]}")

    def stop(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            try:
                os.killpg(self._proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                return
            try:
                self._proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                os.killpg(self._proc.pid, signal.SIGKILL)


def failure_line(tail: list[str]) -> str:
    """The line that names the error when a traceback ended the program, else its last line."""
    lines = [line for line in tail if not is_progress_bar(line)]
    named = [line for line in lines if re.match(r"[\w.]*(Error|Exception|Interrupt)\b", line)]
    return (named or lines or ["It printed nothing."])[-1]


def is_progress_bar(line: str) -> bool:
    return bool(re.search(r"\d+%\|", line))


def directory_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "model"


def registry() -> dict[str, type]:
    from .lerobot import LeRobotBackend
    from .openpi import OpenpiBackend

    return {LeRobotBackend.name: LeRobotBackend, OpenpiBackend.name: OpenpiBackend}


def pick(job: Job, backends: list[TrainBackend]) -> tuple[TrainBackend | None, str]:
    """The first backend that supports the job, or the reasons none does."""
    reasons = []
    for backend in backends:
        reason = backend.supports(job)
        if reason is None:
            return backend, ""
        reasons.append(reason)
    return None, " ".join(reasons)
