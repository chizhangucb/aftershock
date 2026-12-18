"""SmolVLA through `lerobot-train`, run as a subprocess. Flags as proven on lerobot 0.7.0."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Iterator

from ..machine import Machine
from ..protocol import Job
from . import Checkpoint, Estimate, Process, Progress, Settings, TrainFailed, Validation, directory_size, is_progress_bar, sha256_file, slug

SMOLVLA_BASE = "lerobot/smolvla_base"
METRIC = re.compile(r"\bstep:(\d+)([KMBTQ]?)\b.*?\bloss:([0-9.eE+-]+|nan|inf)")
BAR = re.compile(r"\|\s*(\d+)/(\d+)\s*\[")
# Measured on 4 CPU cores at batch 4 with lerobot 0.7.0: 2.7 to 3.5 s per step.
CPU_SECONDS_PER_SAMPLE = 0.8


def find_lerobot_train(configured: str | None) -> str | None:
    if configured:
        return configured if Path(configured).is_file() else None
    beside = Path(sys.executable).parent / "lerobot-train"
    if beside.is_file():
        return str(beside)
    return shutil.which("lerobot-train")


def expected_cameras(base: str) -> list[str]:
    """The camera inputs a base policy was trained with, from its config.json (a local directory or a Hub repo)."""
    if Path(base).is_dir():
        path = Path(base) / "config.json"
    else:
        from huggingface_hub import hf_hub_download

        path = Path(hf_hub_download(base, "config.json", token=False))
    features = json.loads(path.read_text()).get("input_features") or {}
    return [name for name, feature in features.items() if feature.get("type") == "VISUAL"]


def rename_map(dataset_cameras: list[str], expected: list[str]) -> dict[str, str]:
    """Dataset camera -> the policy input it feeds, for cameras the policy does not know by name.

    ["observation.images.side", "observation.images.up"] against camera1..camera3 gives side -> camera1,
    up -> camera2: the dataset's cameras in name order onto the policy's free inputs in their order.
    lerobot accepts a dataset whose cameras are a subset of the policy's, so camera3 stays empty.
    """
    have, want = set(dataset_cameras), set(expected)
    if not want or have <= want or want <= have:
        return {}
    free = [name for name in expected if name not in have]
    unknown = [name for name in sorted(dataset_cameras) if name not in want]
    return dict(zip(unknown, free))


def parse_line(line: str, bar_step: int | None) -> Progress:
    """lerobot prints "step:1K" from 1000 on, so the exact step comes from the progress bar when there is one."""
    metric = METRIC.search(line)
    if metric:
        number, suffix, loss = metric.groups()
        step = int(number) if not suffix or bar_step is None else bar_step
        if suffix and bar_step is None:
            step = int(number) * 1000 ** " KMBTQ".index(suffix)
        return Progress(line[metric.start():], step=step, loss=float(loss))
    return Progress(line, log=not is_progress_bar(line))


class LeRobotBackend:
    name = "lerobot"

    def __init__(self, settings: Settings, work: Path, machine: Machine):
        self.settings, self.work, self.machine = settings, work, machine
        self.exe = find_lerobot_train(settings.lerobot_train)
        self.output = work / "output"
        self._process: Process | None = None
        self._command: list[str] = []
        self._notes: list[str] = []

    @classmethod
    def available(cls, settings: Settings) -> str | None:
        exe = find_lerobot_train(settings.lerobot_train)
        if exe is None:
            return "lerobot-train was not found. Install it with: pip install 'aftershock-runner[smolvla]'."
        # lerobot installs lerobot-train even without the SmolVLA extras, and then it fails at its first import.
        if Path(exe).parent == Path(sys.executable).parent and importlib.util.find_spec("transformers") is None:
            return "lerobot-train is installed without the SmolVLA extras. Install them with: pip install 'aftershock-runner[smolvla]'."
        return None

    def supports(self, job: Job) -> str | None:
        if job.base.family == "pi05":
            return "pi0.5 trains with openpi, not with lerobot-train."
        if job.base.family == "other" and not job.base.hub_path:
            return f'The base model "{job.base.name}" has no Hub path, so lerobot-train cannot load it.'
        if job.method == "lora":
            return "This runner trains SmolVLA in full only. LoRA through lerobot-train is not wired up."
        return self.available(self.settings)

    def estimate(self, job: Job, machine: Machine) -> Estimate:
        if machine.gpus:
            return Estimate((10, 16), None, "LeRobot hardware guide (SmolVLA about 10 to 16 GB)")
        seconds = job.steps * job.batch_size * CPU_SECONDS_PER_SAMPLE
        return Estimate(None, seconds, "measured on a 4-core CPU with lerobot 0.7.0")

    def dataset_repo_id(self, job: Job) -> str:
        return f"aftershock/{slug(job.model)}"

    def command(self, job: Job, dataset_dir: Path, renames: dict[str, str] | None = None) -> list[str]:
        weighted = job.options.rescue_weight != 1
        head = [sys.executable, "-m", "aftershock_runner.weighted_train"] if weighted else [self.exe]
        return [
            *head,
            f"--dataset.repo_id={self.dataset_repo_id(job)}",
            f"--dataset.root={dataset_dir}",
            f"--policy.path={job.base.hub_path or SMOLVLA_BASE}",
            f"--policy.device={self.machine.device}",
            "--policy.push_to_hub=false",
            f"--batch_size={job.batch_size}",
            f"--steps={job.steps}",
            f"--log_freq={max(1, min(50, job.steps // 50))}",
            f"--save_freq={job.steps}",
            f"--num_workers={4 if self.machine.gpus else 0}",
            f"--output_dir={self.output}",
            f"--job_name={slug(job.model)}",
            "--trackio.enable=false",
            *(["--sample_weighting.type=uniform"] if weighted else []),
            *([f"--rename_map={json.dumps(renames)}"] if renames else []),
        ]

    def prepare(self, job: Job, dataset_dir: Path) -> None:
        # lerobot-train refuses an output directory that exists; one can be left by a run that crashed.
        shutil.rmtree(self.output, ignore_errors=True)
        info = json.loads((dataset_dir / "meta" / "info.json").read_text())
        cameras = [name for name, feature in info["features"].items() if feature.get("dtype") == "video"]
        renames: dict[str, str] = {}
        try:
            renames = rename_map(cameras, expected_cameras(job.base.hub_path or SMOLVLA_BASE))
        except Exception as err:  # a base model whose config cannot be read is left to lerobot-train to judge
            self._notes.append(f"Could not read the base model's camera names ({type(err).__name__}); cameras keep their names.")
        if renames:
            pairs = ", ".join(f"{a.rsplit('.', 1)[-1]} -> {b.rsplit('.', 1)[-1]}" for a, b in renames.items())
            self._notes.append(f"Cameras are fed to the base model's inputs as: {pairs}. A rollout needs the same --rename_map.")
        self._command = self.command(job, dataset_dir, renames)

    def _env(self) -> dict[str, str]:
        env = {"HF_HUB_DISABLE_IMPLICIT_TOKEN": "1"}
        if self.settings.hf_home:
            env["HF_HOME"] = self.settings.hf_home
        return env

    def run(self, job: Job) -> Iterator[Progress]:
        self._process = Process(self._command, env=self._env())
        for note in self._notes:
            yield Progress(note, announce=True)
        yield Progress("$ " + " ".join(self._command), announce=True)
        bar_step = None
        for line in self._process.lines():
            bar = BAR.search(line)
            if bar and int(bar.group(2)) == job.steps:
                bar_step = int(bar.group(1))
            yield parse_line(line, bar_step)

    def stop(self) -> None:
        if self._process is not None:
            self._process.stop()

    def checkpoint(self) -> Checkpoint:
        last = self.output / "checkpoints" / "last" / "pretrained_model"
        if not (last / "model.safetensors").is_file():
            raise TrainFailed(f"lerobot-train ended without writing a checkpoint under {self.output}.")
        folder = last.resolve()
        return Checkpoint(str(folder), directory_size(folder), sha256_file(folder / "model.safetensors"))

    def validate(self, job: Job, val_dir: Path, repo_id: str) -> Validation | None:
        """Runs in its own process so the model's memory is returned before the next job."""
        out = subprocess.run(
            [
                sys.executable, "-m", "aftershock_runner.validate",
                "--checkpoint", self.checkpoint().uri,
                "--dataset", str(val_dir),
                "--repo-id", repo_id,
                "--frames", str(self.settings.val_frames),
                "--device", self.machine.device,
            ],
            capture_output=True, text=True,
            env={**os.environ, **self._env()},
        )
        last = out.stdout.strip().splitlines()[-1] if out.stdout.strip() else ""
        if out.returncode != 0 or not last.startswith("{"):
            reason = (out.stderr.strip().splitlines() or ["no output"])[-1]
            raise TrainFailed(f"The validation step could not run: {reason[:300]}")
        result = json.loads(last)
        return Validation(result["val_action_error"], result["frames"], result["note"])
