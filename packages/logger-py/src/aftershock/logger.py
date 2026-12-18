from __future__ import annotations

import atexit
import json
import logging
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import numpy as np

from . import bundle as bundles
from .bundle import FrameColumns
from .client import ENV_KEY, ENV_URL, IngestClient, NotFound, Retry, Unauthorized
from .errors import BundleError, FrameError
from .live import LiveReport
from .schema import (
    MAX_FAILURE_EVENTS, Frame, Layout, check_corrections, check_failure_event, check_outcome, check_same_layout, check_subtasks, check_task,
    feature_declaration, parse_frame,
)
from .uploader import Uploader
from .writer import V3Writer, append_sidecar

log = logging.getLogger("aftershock")

ENV_HOME = "AFTERSHOCK_HOME"
STATION_LOOKUP_TIMEOUT_S = 5.0


def home() -> Path:
    return Path(os.environ.get(ENV_HOME, "~/.aftershock")).expanduser()


def default_root(station: str) -> Path:
    return home() / "stations" / station


class _Episode:
    def __init__(self, t0: float) -> None:
        self.id = str(uuid.uuid4())
        self.started_at = datetime.now(timezone.utc).isoformat()
        self.t0 = t0
        self.columns = FrameColumns([], [], [], [], [], [])
        self.held: Frame | None = None
        # The POST /episodes body. Made once, so the live report and the upload start the same episode.
        self.start: dict = {}
        self.failure_events: list[dict] = []


class Logger:
    """Record what a control loop does, one call per step.

        log = Logger(station="so101-01")
        log.frame(obs, sent_action, driver="policy", policy_action=a_policy)
        log.end(outcome="success")

    While an episode is recorded, the station list of AfterShock names who drives it. `log.failure_event("drop")`
    marks a drop, a wrong grasp or a collision on the frame just logged.

    Frames go into a LeRobotDataset v3 at `root`. Each finished episode is also queued for upload to
    AfterShock; a background thread sends it and picks up where it stopped after a crash or an offline spell.
    """

    def __init__(
        self,
        station: str,
        *,
        task: str | None = None,
        fps: int = 30,
        root: str | os.PathLike | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        upload: bool = True,
        robot_type: str | None = None,
        model: str | None = None,
        planner: str | None = None,
        source_ref: str | None = None,
        subtasks: list[str] | None = None,
        report_driver: bool = True,
    ):
        if not isinstance(station, str) or not station.strip():
            raise FrameError('A station name is required, for example Logger(station="so101-01").')
        if isinstance(fps, bool) or not isinstance(fps, int) or fps <= 0:
            raise FrameError(f"fps must be a whole number above 0, got {fps!r}.")
        self.station = station
        self.fps = fps
        self.root = Path(root).expanduser() if root is not None else default_root(station)
        client = IngestClient.from_env(base_url, api_key)
        try:
            self._task = check_task(task) if task is not None else self._task_in_use(client)
        except BaseException:
            if client is not None:
                client.close()
            raise
        self.repo_id = f"aftershock/{station}"
        self.robot_type, self.model, self.planner, self.source_ref = robot_type, model, planner, source_ref
        self._subtasks = check_subtasks(subtasks)
        self._layout: Layout | None = None
        self._writer: V3Writer | None = None
        self._episode: _Episode | None = None
        self._closed = False
        # Importing lerobot pulls in torch and takes seconds. Pay that here, not inside the first frame().
        import lerobot.datasets.lerobot_dataset  # noqa: F401

        if self.outbox.is_dir():
            bundles.recover(self.outbox)
        self._uploader: Uploader | None = None
        self._live: LiveReport | None = None
        if upload and client is not None:
            self._uploader = Uploader(self.outbox, client)
            self._uploader.notify()
            if report_driver:
                self._live = LiveReport(client)
        elif client is not None:
            client.close()
        elif upload:
            log.warning(
                "aftershock: recording to %s only. Set %s and %s to upload; `aftershock upload --root %s` sends it later.",
                self.root, ENV_URL, ENV_KEY, self.root,
            )
        atexit.register(self.close)

    def _task_in_use(self, client: IngestClient | None) -> str:
        """The task the station has in use on the server. The last answer is kept under the AfterShock home for a start without network."""
        kept = home() / "tasks-in-use" / f"{quote(self.station, safe='')}.json"
        if client is not None:
            try:
                station = client.station(self.station, timeout=STATION_LOOKUP_TIMEOUT_S)
            except NotFound:
                raise FrameError(f'The server at {client.base_url} does not know a station named "{self.station}".') from None
            except (Retry, Unauthorized) as err:
                log.warning("aftershock: could not ask the server for the task of %s: %s", self.station, err)
            else:
                if not station["task"]:
                    raise FrameError(
                        f'The station "{self.station}" has no task in use. Press "Use" on a task on the Station screen, '
                        'or pass task="..." to Logger(...).'
                    )
                kept.parent.mkdir(parents=True, exist_ok=True)
                kept.write_text(json.dumps(station))
                return station["task"]
        if kept.is_file():
            return check_task(json.loads(kept.read_text())["task"])
        raise FrameError(
            f'No task. Pass task="Pick up the tube by the cap and lift it" to Logger(...), or set {ENV_URL} and {ENV_KEY} '
            "so the Logger records the task the station has in use."
        )

    @property
    def outbox(self) -> Path:
        return self.root / "outbox"

    @property
    def uploads(self) -> bool:
        """True when this Logger sends its episodes to a server; False when it only records to disk."""
        return self._uploader is not None

    @property
    def subtasks(self) -> list[str] | None:
        """The names `subtask_index` counts through, when the loop's subtask list is its own and not the station's."""
        return self._subtasks

    @subtasks.setter
    def subtasks(self, value: list[str] | None) -> None:
        if self._episode is not None:
            raise FrameError("The subtask names cannot change in the middle of an episode. Call end() first.")
        self._subtasks = check_subtasks(value)

    @property
    def task(self) -> str:
        return self._task

    @task.setter
    def task(self, value: str) -> None:
        if self._episode is not None:
            raise FrameError("The task cannot change in the middle of an episode. Call end() first.")
        self._task = check_task(value)

    def frame(
        self,
        obs: Any,
        sent_action: Any,
        driver: str = "policy",
        policy_action: Any = None,
        *,
        subtask_index: int | None = None,
    ) -> None:
        """Record one control step. Never waits for the network."""
        if self._closed:
            raise FrameError("This Logger is closed. Make a new one.")
        now = time.monotonic()
        frame = parse_frame(obs, sent_action, driver, policy_action, subtask_index)
        if self._layout is None:
            self._layout = frame.layout
            self._writer = V3Writer(self.root, self.repo_id, self.fps, self._layout.features(), self.robot_type)
        else:
            check_same_layout(self._layout, frame.layout)

        episode = self._episode
        if episode is None:
            episode = self._episode = _Episode(now)
            episode.start = self._start_body(episode)
        if self._live is not None:
            self._live.frame(episode.start, frame.driver)
        if episode.held is not None:
            self._write(episode.held, success=False)
        # The camera driver may reuse its buffer before the next call.
        # State and action buffers can be reused by the caller too, so they are copied as well.
        policy_action = None if frame.policy_action is None else frame.policy_action.copy()
        episode.held = Frame(
            frame.state.copy(), frame.action.copy(), policy_action, frame.driver, frame.subtask_index,
            {name: image.copy() for name, image in frame.images.items()},
        )
        columns = episode.columns
        columns.timestamp.append(now - episode.t0)
        columns.state.append(episode.held.state)
        columns.action.append(episode.held.action)
        columns.policy_action.append(policy_action)
        columns.driver.append(frame.driver)
        columns.subtask_index.append(frame.subtask_index)

    def _write(self, frame: Frame, *, success: bool) -> None:
        # The outcome is only known at end(), and LeRobot has no per-episode slot for it, so each
        # frame is written one call late and the last one carries next.success.
        policy = frame.policy_action
        if policy is None:
            policy = np.full(frame.action.shape, np.nan, dtype=np.float32)
        row = {
            "observation.state": frame.state,
            "action": frame.action,
            "policy_action": policy,
            "intervention": np.array([frame.driver == "human"], dtype=bool),
            "next.success": np.array([success], dtype=bool),
            "task": self._task,
        }
        for name, image in frame.images.items():
            row[f"observation.images.{name}"] = image
        self._writer.add(row)

    def failure_event(self, kind: str, *, frame: int | None = None) -> None:
        """Mark a "drop", a "wrong_grasp" or a "collision" on the frame just logged, or on an earlier `frame` of the episode.

        The events show on the run's timeline in Review, where a person can move or delete them. The same kind on the
        same frame twice is one event. An episode holds at most 50.
        """
        if self._closed:
            raise FrameError("This Logger is closed. Make a new one.")
        logged = 0 if self._episode is None else len(self._episode.columns.timestamp)
        event = check_failure_event(kind, frame, logged)
        events = self._episode.failure_events
        if event in events:
            return
        if len(events) >= MAX_FAILURE_EVENTS:
            raise FrameError(
                f"An episode holds at most {MAX_FAILURE_EVENTS} failure events. Mark the frame a failure starts on, not every frame it lasts."
            )
        events.append(event)

    def end(self, outcome: str, *, corrections: list[dict] | None = None) -> str:
        """Close the episode with "success", "failure" or "aborted". Returns the episode id.

        corrections, when a takeover-aware control loop has them, go into the manifest as
        [{start_frame, end_frame, jump_deg, flagged}], one per human stretch.
        """
        outcome = check_outcome(outcome)
        corrections = check_corrections(corrections, 0 if self._episode is None else len(self._episode.columns.timestamp))
        episode = self._episode
        if episode is None or episode.held is None:
            raise FrameError("end() was called before any frame(). Log at least one frame per episode.")
        writer = self._writer
        self._write(episode.held, success=outcome == "success")
        self._episode = None
        if self._live is not None:
            self._live.clear()
        if writer.dropped_frames():
            writer.discard()
            raise BundleError(
                "The video encoder could not keep up and dropped frames, so this episode was not saved. "
                "Lower the camera resolution or the fps."
            )
        index = writer.num_episodes
        with bundles.build_lock(self.outbox):
            made = bundles.begin(
                self.outbox,
                start=episode.start,
                outcome=outcome,
                frames=episode.columns,
                dataset_root=None,
                episode_index=index,
                corrections=corrections,
                subtask_names=self._subtasks,
                failure_events=episode.failure_events,
            )
            writer.save()
            append_sidecar(
                self.root,
                {
                    "episode_index": index,
                    "episode_id": episode.id,
                    "outcome": outcome,
                    "task": self._task,
                    "station": self.station,
                    "started_at": episode.started_at,
                    "frames": len(episode.columns.timestamp),
                    **({"failure_events": episode.failure_events} if episode.failure_events else {}),
                },
            )
            bundles.finish(made)
        if self._uploader is not None:
            self._uploader.notify()
        return episode.id

    def _start_body(self, episode: _Episode) -> dict:
        layout = self._layout
        features = {
            name: feature_declaration(f) for name, f in layout.features().items()
        }
        body = {
            "id": episode.id,
            "station": self.station,
            "task": self._task,
            "fps": self.fps,
            "cameras": [{"name": c.name, "width": c.width, "height": c.height} for c in layout.cameras],
            "features": features,
            "started_at": episode.started_at,
            "source": "logger",
        }
        for key in ("robot_type", "model", "planner", "source_ref"):
            if getattr(self, key):
                body[key] = getattr(self, key)
        return body

    def close(self, timeout: float = 30.0) -> None:
        """Save an unfinished episode as "aborted", give the uploader `timeout` seconds, then stop it."""
        if self._closed:
            return
        try:
            if self._episode is not None and self._episode.held is not None:
                log.warning('aftershock: close() with an open episode; saving it with outcome "aborted".')
                self.end("aborted")
        finally:
            self._closed = True
            atexit.unregister(self.close)
            if self._writer is not None:
                self._writer.close()
            if self._live is not None:
                self._live.stop()
            if self._uploader is not None:
                self._uploader.drain(timeout)
                self._uploader.stop()
                self._uploader.client.close()

    def __enter__(self) -> "Logger":
        return self

    def __exit__(self, *exc) -> None:
        self.close()
