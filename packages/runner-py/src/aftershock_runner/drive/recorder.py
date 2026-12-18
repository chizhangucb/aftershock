"""Record a driven episode through aftershock-logger."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from aftershock import Logger
from aftershock.bundle import Bundle, State

from .robot import Observation


class LoggerRecorder:
    """One Logger for the session. It is made at the first run because it needs that run's task."""

    def __init__(self, station: str, fps: int, robot_type: str | None, root: str | Path | None = None, upload: bool = True):
        # The Run screen that holds the runner link reports this arm to the station list, with "needs help" as well.
        # A second report from the logger would disagree with it for seconds after every pause and stop.
        self._options = dict(station=station, fps=fps, robot_type=robot_type, upload=upload, report_driver=False)
        if root is not None:
            self._options["root"] = root
        self._log: Logger | None = None
        # The Logger imports lerobot, and with it torch, which takes seconds. Paid here, before the runner says it is
        # ready, and not inside the first run command, which holds the controller's lock until it has answered.
        import lerobot.datasets.lerobot_dataset  # noqa: F401
        # Whether saved runs go to a server. Known once the Logger exists; it needs the first run's task.
        self.sends = False

    def begin(self, task: str | None, model: str, planner: str | None, source_ref: str | None, subtasks: list[str] | None) -> str:
        if self._log is None:
            self._log = Logger(task=task or None, **self._options)
            self.sends = self._log.uploads
        elif task:
            self._log.task = task
        self._log.model, self._log.planner, self._log.source_ref = model, planner, source_ref
        self._log.subtasks = subtasks
        return self._log.task

    def frame(self, obs: Observation, action: np.ndarray, driver: str, policy_action: np.ndarray | None, subtask_index: int | None) -> None:
        self._log.frame(
            {"observation.state": obs.state, **{f"observation.images.{name}": image for name, image in obs.images.items()}},
            action,
            driver=driver,
            policy_action=policy_action,
            subtask_index=subtask_index,
        )

    def failure_event(self, kind: str, frame: int) -> None:
        self._log.failure_event(kind, frame=frame)

    def end(self, outcome: str, corrections: list[dict]) -> str:
        return self._log.end(outcome, corrections=corrections)

    def upload(self, episode_id: str) -> dict:
        """Where a saved run is on its way to AfterShock: waiting, uploaded, refused with the server's reason, or off."""
        try:
            state = Bundle(self._log.outbox / episode_id).read_state()
        except (OSError, ValueError, AttributeError):
            return {"state": "waiting"}
        if state["state"] == State.ENDED.value:
            return {"state": "uploaded"}
        if state["state"] == State.REFUSED.value:
            return {"state": "refused", "reason": " ".join(state.get("reasons") or []) or "The server refused the run."}
        if not self.sends:
            return {
                "state": "off",
                "reason": "The runner has no AFTERSHOCK_URL and AFTERSHOCK_API_KEY, so the run stays on this machine. `aftershock upload` sends it later.",
            }
        return {"state": "waiting", **({"reason": state["last_error"]} if state.get("last_error") else {})}

    def close(self, timeout: float = 60.0) -> None:
        if self._log is not None:
            self._log.close(timeout=timeout)
