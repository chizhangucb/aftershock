"""pi0.5 through openpi: compute_norm_stats, then train.

NOT RUN. This adapter builds the commands the openpi README documents and parses the step lines that
openpi's scripts/train.py and scripts/train_pytorch.py print. It has never been executed against openpi:
the machine it was written on has no GPU, and pi0.5 needs about 24 to 40 GB of GPU memory for LoRA and
more than 70 GB for a full fine-tune. Its tests feed it output written from those scripts' log statements.

What the operator must provide, because openpi takes its data mapping from Python code and not from flags:
an openpi checkout (--openpi-dir), the name of a TrainConfig in it (--openpi-config) whose LeRobot data
config names a repo_id (--openpi-repo-id). The runner writes the job's dataset under that repo_id in a
private HF_LEROBOT_HOME and starts openpi with it.

From the README: `uv run scripts/compute_norm_stats.py --config-name <config>`,
`XLA_PYTHON_CLIENT_MEM_FRACTION=0.9 uv run scripts/train.py <config> --exp-name=<name> --overwrite`,
`uv run scripts/train_pytorch.py <config> --exp_name <name> --save_interval <interval>`, checkpoints under
`checkpoints/<config>/<name>/<step>`. The step-count and batch-size flags are not in the README; they are
the tyro flags of TrainConfig.num_train_steps and TrainConfig.batch_size.
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path
from typing import Iterator

from ..machine import Machine
from ..protocol import Job
from . import Checkpoint, Estimate, Process, Progress, Settings, TrainFailed, directory_size, is_progress_bar, slug

JAX_STEP = re.compile(r"\bStep (\d+): (.*)")
PYTORCH_STEP = re.compile(r"\bstep=(\d+) loss=([0-9.eE+-]+|nan|inf)")
LOSS = re.compile(r"\bloss=([0-9.eE+-]+|nan|inf)")
FRAMEWORKS = ("jax", "pytorch")


def parse_line(line: str) -> Progress:
    jax = JAX_STEP.search(line)
    if jax:
        loss = LOSS.search(jax.group(2))
        return Progress(line[jax.start():], step=int(jax.group(1)), loss=float(loss.group(1)) if loss else None)
    torch = PYTORCH_STEP.search(line)
    if torch:
        return Progress(line[torch.start():], step=int(torch.group(1)), loss=float(torch.group(2)))
    return Progress(line, log=not is_progress_bar(line))


class OpenpiBackend:
    name = "openpi"

    def __init__(self, settings: Settings, work: Path, machine: Machine):
        self.settings, self.work, self.machine = settings, work, machine
        self.lerobot_home = work / "lerobot_home"
        self._process: Process | None = None
        self._exp = ""

    @classmethod
    def available(cls, settings: Settings) -> str | None:
        if settings.openpi_dir is None or not (settings.openpi_dir / "scripts" / "train.py").is_file():
            return "openpi was not found. Start the runner with --openpi-dir pointing at your openpi checkout."
        if not settings.openpi_config or not settings.openpi_repo_id:
            return (
                "openpi needs a training config. Start the runner with --openpi-config (the name of a TrainConfig "
                "in your checkout) and --openpi-repo-id (the repo_id its data config reads)."
            )
        if shutil.which(settings.uv) is None and not Path(settings.uv).is_file():
            return "uv was not found. openpi is started with `uv run`."
        return None

    def supports(self, job: Job) -> str | None:
        if job.base.family != "pi05":
            return "openpi trains pi0.5 only."
        missing = self.available(self.settings)
        if missing:
            return missing
        if not self.machine.gpus:
            return "pi0.5 needs a GPU and this machine has none."
        return None

    def estimate(self, job: Job, machine: Machine) -> Estimate:
        memory = (70, None) if job.method == "full" else (24, 40)
        return Estimate(memory, None, "openpi README memory table")

    def dataset_repo_id(self, job: Job) -> str:
        return self.settings.openpi_repo_id or f"aftershock/{slug(job.model)}"

    def norm_stats_command(self) -> list[str]:
        return [self.settings.uv, "run", "scripts/compute_norm_stats.py", "--config-name", self.settings.openpi_config]

    def train_command(self, job: Job) -> list[str]:
        config = self.settings.openpi_config
        if self.settings.openpi_framework == "pytorch":
            return [
                self.settings.uv, "run", "scripts/train_pytorch.py", config,
                "--exp_name", self._exp, "--save_interval", str(job.steps),
                "--num_train_steps", str(job.steps), "--batch_size", str(job.batch_size),
            ]
        return [
            self.settings.uv, "run", "scripts/train.py", config,
            f"--exp-name={self._exp}", "--overwrite",
            f"--num-train-steps={job.steps}", f"--batch-size={job.batch_size}",
        ]

    def env(self) -> dict[str, str]:
        env = {"HF_LEROBOT_HOME": str(self.lerobot_home)}
        if self.settings.openpi_framework == "jax":
            env["XLA_PYTHON_CLIENT_MEM_FRACTION"] = "0.9"
        return env

    def prepare(self, job: Job, dataset_dir: Path) -> None:
        """openpi finds a LeRobot dataset by repo_id under HF_LEROBOT_HOME."""
        self._exp = slug(job.model)
        target = self.lerobot_home / self.dataset_repo_id(job)
        if target.is_symlink():
            target.unlink()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(dataset_dir, target_is_directory=True)

    def run(self, job: Job) -> Iterator[Progress]:
        for command in (self.norm_stats_command(), self.train_command(job)):
            self._process = Process(command, cwd=self.settings.openpi_dir, env=self.env())
            yield Progress("$ " + " ".join(command), announce=True)
            for line in self._process.lines():
                yield parse_line(line)

    def stop(self) -> None:
        if self._process is not None:
            self._process.stop()

    def checkpoint(self) -> Checkpoint:
        folder = self.settings.openpi_dir / "checkpoints" / self.settings.openpi_config / self._exp
        steps = sorted((int(p.name), p) for p in folder.iterdir() if p.is_dir() and p.name.isdigit()) if folder.is_dir() else []
        if not steps:
            raise TrainFailed(f"openpi ended without writing a checkpoint under {folder}.")
        last = steps[-1][1]
        return Checkpoint(str(last), directory_size(last))

    def validate(self, job: Job, val_dir: Path, repo_id: str) -> None:
        """Not implemented for openpi: the job is reported without a validation action error."""
        return None
