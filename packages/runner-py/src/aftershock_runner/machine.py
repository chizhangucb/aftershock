"""What this machine has to train on."""

from __future__ import annotations

import shutil
import socket
import subprocess
from dataclasses import dataclass

NVIDIA_SMI_QUERY = ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"]


@dataclass(frozen=True)
class Gpu:
    name: str
    memory_total_gb: float
    memory_free_gb: float


@dataclass(frozen=True)
class Machine:
    host: str
    gpus: tuple[Gpu, ...]

    @property
    def free_gpu_gb(self) -> float:
        """Free memory on the emptiest GPU. A job trains on one GPU."""
        return max((gpu.memory_free_gb for gpu in self.gpus), default=0.0)

    @property
    def device(self) -> str:
        return "cuda" if self.gpus else "cpu"


def parse_nvidia_smi(text: str) -> tuple[Gpu, ...]:
    """One line per GPU: "NVIDIA A100-SXM4-80GB, 81920, 81037" (MiB)."""
    gpus = []
    for line in text.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) != 3:
            continue
        try:
            total, free = float(parts[1]), float(parts[2])
        except ValueError:
            continue
        gpus.append(Gpu(parts[0], round(total / 1024, 1), round(free / 1024, 1)))
    return tuple(gpus)


def detect() -> Machine:
    host = socket.gethostname()
    exe = shutil.which("nvidia-smi")
    if exe is None:
        return Machine(host, ())
    try:
        out = subprocess.run([exe, *NVIDIA_SMI_QUERY], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return Machine(host, ())
    return Machine(host, parse_nvidia_smi(out.stdout) if out.returncode == 0 else ())
