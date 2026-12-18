"""Prove a checkpoint loads: load it the way lerobot-rollout does and run one inference on a real frame.

lerobot-rollout itself needs a robot to start. What it does with --policy.path before it touches the robot
is: PreTrainedConfig.from_pretrained(path), then lerobot.rollout.context._load_pretrained_policy(config), then
make_pre_post_processors(...). aftershock_runner.validate.load_policy makes exactly those calls, and the
drive mode's CheckpointPolicy uses it. This script runs that on one recorded frame of a LeRobot dataset.

    python load_checkpoint.py --checkpoint <.../pretrained_model> --dataset <LeRobot v3 dir> [--frame 0]
"""

from __future__ import annotations

import argparse
import inspect
import json
import time

import numpy as np

from aftershock.schema import IMAGE_PREFIX
from aftershock.v3 import V3Dataset
from aftershock.video import decode
from aftershock_runner.drive.lerobot_robot import CheckpointPolicy
from aftershock_runner.drive.robot import Observation


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--frame", type=int, default=0, help="frame of the first episode to run on")
    args = parser.parse_args()

    import lerobot
    from lerobot.rollout import context

    print(f"lerobot {lerobot.__version__}; loader: {context._load_pretrained_policy.__module__}._load_pretrained_policy "
          f"(defined at line {inspect.getsourcelines(context._load_pretrained_policy)[1]})", flush=True)

    dataset = V3Dataset.open(args.dataset)
    ref = dataset.episodes()[0]
    rows = dataset.rows(ref)
    state = np.asarray(rows["observation.state"][args.frame].as_py(), dtype=np.float32)
    recorded = np.asarray(rows["action"][args.frame].as_py(), dtype=np.float32)
    task = dataset.tasks()[rows["task_index"][args.frame].as_py()]
    images = {}
    for video in ref.videos:
        stream = decode(video.path, video.from_ts, video.to_ts, dataset.fps)
        for _ in range(args.frame):
            next(stream)
        images[video.key.removeprefix(IMAGE_PREFIX)] = next(stream)

    began = time.time()
    policy = CheckpointPolicy("proof", args.checkpoint, device="cpu")
    policy.reset()
    loaded = time.time() - began
    model = policy._parts[0]
    began = time.time()
    action = policy.act(Observation(state, images), task)
    result = {
        "checkpoint": args.checkpoint,
        "policy_class": f"{type(model).__module__}.{type(model).__name__}",
        "parameters": sum(p.numel() for p in model.parameters()),
        "load_seconds": round(loaded, 1),
        "inference_seconds": round(time.time() - began, 1),
        "task": task,
        "frame": args.frame,
        "cameras": {name: list(image.shape) for name, image in images.items()},
        "state": [round(float(v), 3) for v in state],
        "predicted_action": [round(float(v), 3) for v in action],
        "recorded_action": [round(float(v), 3) for v in recorded],
        "mean_abs_error": round(float(np.abs(action[: len(recorded)] - recorded).mean()), 4),
    }
    print(json.dumps(result, indent=1), flush=True)


if __name__ == "__main__":
    main()
