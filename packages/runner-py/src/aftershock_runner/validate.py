"""Validation action error of a lerobot checkpoint on held-out frames.

What it measures: for up to --frames frames spread evenly over the held-out dataset, the policy is reset,
given that one frame (images, joint state, task text) and asked for an action. The number is the mean
absolute difference between that action and the action recorded at the same frame, over all joints and
sampled frames, in the units of the dataset's action column. It is an open-loop, one-step number: it says
how close the first action of a fresh chunk is to the demonstration, not whether a rollout succeeds.

The policy is loaded with the loader lerobot-rollout uses (lerobot.rollout.context._load_pretrained_policy).
Prints one JSON line last.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

NOTE = (
    "mean absolute error between the policy's first predicted action and the recorded action, "
    "over {frames} held-out frames and all joints, in the dataset's action units"
)


def load_policy(checkpoint: str, device: str):
    """(policy, preprocessor, postprocessor), built the way lerobot-rollout builds them."""
    from lerobot.configs.policies import PreTrainedConfig
    from lerobot.policies.factory import make_pre_post_processors
    from lerobot.rollout.context import _load_pretrained_policy

    # lerobot-train saves its config next to the weights; the camera renames a rollout must repeat are in it.
    train_config = Path(checkpoint) / "train_config.json"
    renames = json.loads(train_config.read_text()).get("rename_map") or {} if train_config.is_file() else {}
    config = PreTrainedConfig.from_pretrained(checkpoint)
    config.pretrained_path = checkpoint
    config.device = device
    policy = _load_pretrained_policy(config)
    policy.to(device)
    policy.eval()
    preprocessor, postprocessor = make_pre_post_processors(
        policy_cfg=config,
        pretrained_path=checkpoint,
        preprocessor_overrides={
            "device_processor": {"device": device},
            "rename_observations_processor": {"rename_map": renames},
        },
    )
    return policy, preprocessor, postprocessor


def sample_indices(total: int, frames: int) -> list[int]:
    """[0, 25, 50, 75] for (100, 4): evenly spread, never more than there are."""
    count = min(total, frames)
    return [i * total // count for i in range(count)]


def action_error(checkpoint: str, dataset_root: str, repo_id: str, frames: int, device: str) -> dict:
    import torch
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    policy, preprocessor, postprocessor = load_policy(checkpoint, device)
    dataset = LeRobotDataset(repo_id, root=dataset_root)
    indices = sample_indices(len(dataset), frames)
    loader = torch.utils.data.DataLoader(torch.utils.data.Subset(dataset, indices), batch_size=1)
    errors = []
    # SmolVLA draws the noise its action starts from. Unseeded, the same weights scored 7.65 and 9.52 on the same 16 frames.
    torch.manual_seed(0)
    with torch.inference_mode():
        for batch in loader:
            recorded = batch["action"].float().flatten()
            policy.reset()
            predicted = postprocessor(policy.select_action(preprocessor(batch)))
            errors.append((predicted.float().cpu().flatten()[: recorded.numel()] - recorded).abs().mean().item())
    return {
        "val_action_error": round(sum(errors) / len(errors), 6),
        "frames": len(errors),
        "note": NOTE.format(frames=len(errors)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--repo-id", required=True)
    parser.add_argument("--frames", type=int, default=16)
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args()
    print(json.dumps(action_error(args.checkpoint, args.dataset, args.repo_id, args.frames, args.device)), flush=True)


if __name__ == "__main__":
    main()
