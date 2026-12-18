"""Run one real training job through `aftershock-runner train --once`, with a TEST DOUBLE as the job API.

The training is real: real episodes of a LeRobot dataset, the real lerobot-train, a real checkpoint. Only
the AfterShock server is replaced, by tests/job_api_double.py, because this script exists to prove the
runner before the server does. The episodes are turned into upload bundles with the SDK's import code
(the same frames.parquet and H.264 files the ingest API stores), and the double serves them as the job's
dataset listing.

    python train_against_double.py --dataset <LeRobot v3 dir> --episodes 10 --steps 250 --out <dir>

Writes into --out: runner.log (the runner's own output), requests.json (every request the runner sent),
loss.csv and loss.svg (the loss per reported step), result.json.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))

from job_api_double import API_KEY, JobApiTestDouble  # noqa: E402

from aftershock.from_v3 import Mapping, bundle_episode  # noqa: E402
from aftershock.v3 import V3Dataset  # noqa: E402


def bundle(dataset_dir: Path, repo_id: str, count: int, outbox: Path, takeover_at: int | None) -> tuple[list[dict], dict]:
    """(listing episodes, files per run) for the first `count` episodes.

    The dataset holds teleoperated demos, so every frame is listed as human-driven. With `takeover_at` the
    listing instead claims the policy drove up to that frame and a human rescued from there on. That split is
    made up; it exists to exercise the trim and weight options on real frames.
    """
    source = V3Dataset.open(dataset_dir, repo_id)
    mapping = Mapping(station="so101-01", source="import", driver_default="human", outcome_default="success")
    episodes, files = [], {}
    for ref in source.episodes()[:count]:
        run_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"{repo_id}#{ref.index}"))
        made = bundle_episode(outbox, source, ref, episode_id=run_id, source_ref=f"{repo_id}#{ref.index}", mapping=mapping)
        start, manifest = made.episode["start"], made.manifest
        episodes.append({
            "run_id": run_id,
            "task": start["task"],
            # A demo: the human drove every frame and the episode succeeded.
            "outcome": "completed_with_help",
            "fps": start["fps"],
            "frames": manifest["frames"],
            "drive": [{"kind": "correction", "start": 0, "end": manifest["frames"]}] if takeover_at is None else [
                {"kind": "policy", "start": 0, "end": takeover_at},
                {"kind": "correction", "start": takeover_at, "end": manifest["frames"]},
            ],
            "subtask": [],
            "excluded": False,
            "flags": [],
            "demo": True,
        })
        files[run_id] = {f["name"]: made.path / f["name"] for f in manifest["files"]}
        print(f"bundled episode {ref.index}: {manifest['frames']} frames", flush=True)
    return episodes, files


def loss_svg(points: list[tuple[int, float]]) -> str:
    width, height, pad = 640, 320, 40
    steps = [s for s, _ in points]
    losses = [v for _, v in points]
    lo, hi = min(losses), max(losses)
    span = (hi - lo) or 1.0

    def xy(step: int, loss: float) -> str:
        x = pad + (width - 2 * pad) * (step - steps[0]) / max(1, steps[-1] - steps[0])
        y = height - pad - (height - 2 * pad) * (loss - lo) / span
        return f"{x:.1f},{y:.1f}"

    line = " ".join(xy(s, v) for s, v in points)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" font-family="sans-serif" font-size="12">'
        f'<rect width="{width}" height="{height}" fill="white"/>'
        f'<polyline fill="none" stroke="#1f6feb" stroke-width="1.5" points="{line}"/>'
        f'<text x="{pad}" y="20">loss per reported step: {losses[0]:.3f} at step {steps[0]}, {losses[-1]:.3f} at step {steps[-1]}</text>'
        f'<text x="4" y="{pad}">{hi:.3f}</text><text x="4" y="{height - pad}">{lo:.3f}</text>'
        f'<text x="{pad}" y="{height - 10}">step {steps[0]}</text><text x="{width - pad - 50}" y="{height - 10}">step {steps[-1]}</text>'
        "</svg>"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--repo-id", default="lerobot/svla_so101_pickplace")
    parser.add_argument("--episodes", type=int, default=10)
    parser.add_argument("--steps", type=int, default=250)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--model", default="smolvla-so101-pickplace-r1")
    parser.add_argument("--rescue-weight", type=float, default=1.0)
    parser.add_argument("--trim-before-takeover-s", type=float, default=0.0)
    parser.add_argument("--takeover-at", type=int, help="list each episode as policy-driven up to this frame and a rescue after it (made up)")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--home", type=Path, help="AFTERSHOCK_HOME for the runner (default: <out>/home)")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    home = args.home or args.out / "home"

    episodes, files = bundle(args.dataset, args.repo_id, args.episodes, args.out / "outbox", args.takeover_at)
    double = JobApiTestDouble().start()
    job_id = str(uuid.uuid4())
    double.queue(
        {
            "id": job_id,
            "model": args.model,
            "base": {"name": "SmolVLA", "family": "smolvla", "hub_path": "lerobot/smolvla_base"},
            "method": "full",
            "steps": args.steps,
            "batch_size": args.batch_size,
            "holdout_fraction": 0.1,
            "data": {
                "pack_ids": [],
                "demo_dataset_ids": [args.repo_id],
                "options": {
                    "trim_before_takeover_s": args.trim_before_takeover_s,
                    "rescue_weight": args.rescue_weight,
                    "include_recovery": True,
                    "drop_intervention": False,
                },
            },
        },
        episodes,
        files,
    )
    print(f"job API test double at {double.url}; queued job {job_id}", flush=True)

    began = time.time()
    env = {**os.environ, "AFTERSHOCK_URL": double.url, "AFTERSHOCK_API_KEY": API_KEY, "AFTERSHOCK_HOME": str(home)}
    with (args.out / "runner.log").open("w") as log:
        runner = subprocess.Popen(
            [sys.executable, "-m", "aftershock_runner.cli", "train", "--once", "--name", "proof-runner"],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        for line in runner.stdout:
            log.write(line)
            log.flush()
            print(line, end="", flush=True)
        code = runner.wait()
    wall = time.time() - began

    record = double.jobs[job_id]
    (args.out / "requests.json").write_text(json.dumps(double.requests, indent=1))
    points = [(e["step"], e["loss"]) for e in record["applied"] if e["state"] == "training" and "loss" in e]
    points = sorted(dict(points).items())
    (args.out / "loss.csv").write_text("step,loss\n" + "".join(f"{s},{v}\n" for s, v in points))
    if points:
        (args.out / "loss.svg").write_text(loss_svg(points))
    result = {
        "runner_exit_code": code,
        "wall_seconds": round(wall, 1),
        "job_status_on_double": record["status"],
        "events_applied": len(record["applied"]),
        "last_event": record["applied"][-1] if record["applied"] else None,
        "models_on_double": double.models,
        "first_loss": points[0] if points else None,
        "last_loss": points[-1] if points else None,
    }
    (args.out / "result.json").write_text(json.dumps(result, indent=1))
    print(json.dumps(result, indent=1), flush=True)
    double.stop()
    sys.exit(code)


if __name__ == "__main__":
    main()
