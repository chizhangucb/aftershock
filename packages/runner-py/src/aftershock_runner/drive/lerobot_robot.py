"""An SO-101 follower and leader through lerobot's own classes.

UNTESTED ON HARDWARE. This adapter was written from the source of lerobot 0.7.0 (robots/so_follower,
teleoperators/so_leader, common/control_utils.teleop_smooth_move_to) on a machine with no robot attached.
Its tests drive it with fakes that have the same methods. Nothing here has moved a motor.

The follower gives joint positions as "<motor>.pos" and one frame per camera, and takes goal positions
the same way. The leader gives its joint positions from get_action(), and can be driven to a pose with
enable_torque() and send_feedback(), which is how lerobot's own DAgger strategy syncs it before a takeover.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .robot import Observation, Policy, step_toward


class LeRobotRobot:
    mode = "robot"
    replay_label = None
    source_ref = None
    exhausted = False

    def __init__(self, follower: Any, leader: Any, *, fps: int = 30, robot_type: str = "so101_follower", sync_speed_deg_s: float = 45.0):
        self.follower, self.leader = follower, leader
        self.fps, self.robot_type = fps, robot_type
        self.joints = [key.removesuffix(".pos") for key in follower.action_features]
        self.cameras = [key for key, kind in follower.observation_features.items() if isinstance(kind, tuple)]
        self._sync_step = sync_speed_deg_s / fps
        self._leader_torque = False

    def connect(self) -> None:
        self.follower.connect()
        self.leader.connect()

    def close(self) -> None:
        self.leader.disconnect()
        self.follower.disconnect()

    def begin_episode(self) -> None:
        pass

    def _vector(self, values: dict) -> np.ndarray:
        return np.asarray([values[f"{joint}.pos"] for joint in self.joints], dtype=np.float32)

    def _dict(self, vector: np.ndarray) -> dict[str, float]:
        return {f"{joint}.pos": float(value) for joint, value in zip(self.joints, vector)}

    def observe(self) -> Observation:
        raw = self.follower.get_observation()
        return Observation(self._vector(raw), {camera: raw[camera] for camera in self.cameras})

    def send_action(self, action: np.ndarray) -> np.ndarray:
        # The follower may clip the goal (max_relative_target); what it returns is what was sent.
        return self._vector(self.follower.send_action(self._dict(action)))

    def leader_action(self) -> np.ndarray:
        return self._vector(self.leader.get_action())

    def sync_leader(self, target: np.ndarray) -> float:
        if not self._leader_torque:
            self.leader.enable_torque()
            self._leader_torque = True
        current = self._vector(self.leader.get_action())
        self.leader.send_feedback(self._dict(step_toward(current, target, self._sync_step)))
        return float(np.max(np.abs(current - target)))

    def release_leader(self) -> None:
        self.leader.disable_torque()
        self._leader_torque = False

    def hold_leader(self) -> None:
        self.leader.enable_torque()
        self._leader_torque = True

    def policy(self, model: str) -> Policy | None:
        return None


def connect_so101(follower_port: str, leader_port: str, follower_id: str, leader_id: str, cameras: dict[str, int], fps: int) -> LeRobotRobot:
    """Build the lerobot objects for an SO-101 pair with OpenCV cameras. Needs `pip install 'aftershock-runner[robot]'`."""
    from lerobot.cameras.opencv.configuration_opencv import OpenCVCameraConfig
    from lerobot.robots.so_follower import SO101Follower, SO101FollowerConfig
    from lerobot.teleoperators.so_leader import SO101Leader, SO101LeaderConfig

    follower = SO101Follower(
        SO101FollowerConfig(
            port=follower_port,
            id=follower_id,
            cameras={name: OpenCVCameraConfig(index_or_path=index, fps=fps, width=640, height=480) for name, index in cameras.items()},
        )
    )
    leader = SO101Leader(SO101LeaderConfig(port=leader_port, id=leader_id))
    return LeRobotRobot(follower, leader, fps=fps)


class CheckpointPolicy:
    """A lerobot checkpoint as the driving policy, loaded the way lerobot-rollout loads one.

    One call gives one action: lerobot policies that predict chunks keep a queue and replan when it is empty.
    """

    # select_action gives an action and nothing about a subtask, so a run this policy drives is cut by AfterShock's rules.
    subtask_index = None
    subtasks = None

    def __init__(self, name: str, checkpoint: str, device: str = "cpu"):
        self.name, self.checkpoint, self.device = name, checkpoint, device
        self.loaded = False
        self._parts = None

    def load(self) -> None:
        from ..validate import load_policy

        self._parts = load_policy(self.checkpoint, self.device)
        self.loaded = True

    def reset(self) -> None:
        if self._parts is None:
            self.load()
        self._parts[0].reset()

    def act(self, obs: Observation, task: str) -> np.ndarray:
        import torch

        policy, preprocessor, postprocessor = self._parts
        batch: dict = {"observation.state": torch.from_numpy(np.asarray(obs.state, dtype=np.float32)).unsqueeze(0), "task": [task]}
        for name, image in obs.images.items():
            batch[f"observation.images.{name}"] = torch.from_numpy(image).permute(2, 0, 1).float().div(255).unsqueeze(0)
        with torch.inference_mode():
            action = postprocessor(policy.select_action(preprocessor(batch)))
        return action.float().cpu().flatten().numpy()
