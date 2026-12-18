"""Open-loop action error of a lerobot checkpoint on single recorded episodes. Used by the T5 live proof to give replay runs an outcome by a stated rule.

For each episode asked for, 8 frames spread evenly over it are given to the policy one at a time (policy reset before each, torch seeded
with 0 before each episode), and the number is the mean absolute difference between the policy's first predicted action and the recorded
action, over those frames and all joints, in the dataset's action units. This is aftershock_runner.validate's measure, per episode.
It is a one-step, open-loop number. It is not a rollout and says nothing about whether the robot would succeed.

    python t5-episode-errors.py --checkpoint <pretrained_model dir> --dataset <LeRobot v3 dir> --repo-id <id> --episodes 0-9

Prints one JSON object: {"episodes": {"0": error, ...}, "frames_per_episode": 8}.
"""

import argparse
import json

import torch
from lerobot.datasets.lerobot_dataset import LeRobotDataset

from aftershock_runner.validate import load_policy, sample_indices

parser = argparse.ArgumentParser()
parser.add_argument("--checkpoint", required=True)
parser.add_argument("--dataset", required=True)
parser.add_argument("--repo-id", required=True)
parser.add_argument("--episodes", required=True, help="first-last, inclusive")
parser.add_argument("--frames", type=int, default=8)
args = parser.parse_args()

first, last = (int(x) for x in args.episodes.split("-"))
policy, preprocessor, postprocessor = load_policy(args.checkpoint, "cpu")
errors = {}
for episode in range(first, last + 1):
    dataset = LeRobotDataset(args.repo_id, root=args.dataset, episodes=[episode])
    indices = sample_indices(len(dataset), args.frames)
    loader = torch.utils.data.DataLoader(torch.utils.data.Subset(dataset, indices), batch_size=1)
    per_frame = []
    torch.manual_seed(0)
    with torch.inference_mode():
        for batch in loader:
            recorded = batch["action"].float().flatten()
            policy.reset()
            predicted = postprocessor(policy.select_action(preprocessor(batch)))
            per_frame.append((predicted.float().cpu().flatten()[: recorded.numel()] - recorded).abs().mean().item())
    errors[str(episode)] = round(sum(per_frame) / len(per_frame), 6)
    print(f"episode {episode}: {len(per_frame)} frames of {len(dataset)}, error {errors[str(episode)]}", flush=True)
print(json.dumps({"episodes": errors, "frames_per_episode": args.frames}), flush=True)
