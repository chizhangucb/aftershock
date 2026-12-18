"""The memory guard. It runs before anything is downloaded and its sentences are fixed by the protocol."""

from __future__ import annotations

import math
from dataclasses import dataclass

from .machine import Machine
from .protocol import Job

PI05_FULL_MIN_FREE_GB = 70
PI05_LORA_PYTORCH = "LoRA for pi0.5 is JAX only in openpi."
SMOLVLA_ON_CPU = "This machine has no GPU. SmolVLA will train on the CPU, which is slow."


def pi05_full_refusal(free_gb: float) -> str:
    return (
        "A full fine-tune of pi0.5 needs over 70 GB of free GPU memory. "
        f"This machine has {math.floor(free_gb)} GB free. Use LoRA, or a larger GPU."
    )


@dataclass(frozen=True)
class Verdict:
    refusal: str | None = None
    warnings: tuple[str, ...] = ()


def check(job: Job, machine: Machine, openpi_framework: str = "jax") -> Verdict:
    family, method = job.base.family, job.method
    if family == "pi05" and method == "lora" and openpi_framework == "pytorch":
        return Verdict(refusal=PI05_LORA_PYTORCH)
    if family == "pi05" and method == "full" and machine.free_gpu_gb < PI05_FULL_MIN_FREE_GB:
        return Verdict(refusal=pi05_full_refusal(machine.free_gpu_gb))
    if family == "smolvla" and not machine.gpus:
        return Verdict(warnings=(SMOLVLA_ON_CPU,))
    return Verdict()
