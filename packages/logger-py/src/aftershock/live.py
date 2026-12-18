"""Tell the server who drives while an episode is being recorded.

The control loop only hands over the latest driver. A thread of its own does the talking, so a slow or missing
server costs the loop nothing, and a report that fails is tried again with the next one.
"""

from __future__ import annotations

import logging
import threading
import time

from .client import IngestClient, NotFound, Refused
from .errors import AftershockError

log = logging.getLogger("aftershock")

# The server stops naming a driver 15 seconds after the last report, so two reports in a row may be lost.
REPEAT_S = 5.0
TIMEOUT_S = 5.0


class LiveReport:
    def __init__(self, client: IngestClient, *, repeat: float = REPEAT_S):
        self._client = client
        self._repeat = repeat
        self._lock = threading.Lock()
        self._current: tuple[dict, str] | None = None
        self._logged = 0.0
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="aftershock-live", daemon=True)
        self._thread.start()

    def frame(self, start: dict, driver: str) -> None:
        """One frame of the episode was logged with this driver. `start` is the episode's POST /episodes body: the server must know the episode before it takes its driver."""
        with self._lock:
            changed = self._current is None or self._current[0] is not start or self._current[1] != driver
            self._current = (start, driver)
            self._logged = time.monotonic()
        if changed:
            self._wake.set()

    def clear(self) -> None:
        """The episode is over. Nothing more is said about it."""
        with self._lock:
            self._current = None

    def _loop(self) -> None:
        opened: str | None = None
        refused: str | None = None
        warned = False
        while not self._stop.is_set():
            changed = self._wake.wait(self._repeat)
            self._wake.clear()
            with self._lock:
                current, logged = self._current, self._logged
            if current is None or self._stop.is_set():
                continue
            # A loop that stopped logging frames is not driven by anyone: the report is repeated only while frames come.
            if not changed and time.monotonic() - logged > self._repeat:
                continue
            start, driver = current
            if start["id"] == refused:
                continue
            try:
                if opened != start["id"]:
                    self._client.start(start, timeout=TIMEOUT_S)
                    opened = start["id"]
                self._client.driver(start["id"], driver, timeout=TIMEOUT_S)
                warned = False
            except Refused as refusal:
                # The upload of the episode will be refused for the same reason and keeps the sentence. Asking again cannot help.
                refused = start["id"]
                log.warning("aftershock: the server does not show who drives this episode: %s", refusal)
            except NotFound:
                # The episode was opened a moment ago, so it is the route that is missing: a server from before driver reports.
                log.warning("aftershock: this server does not take driver reports, so its station list will not say who drives.")
                return
            except Exception as err:  # the control loop must never die because of a report
                opened = None
                if not warned:
                    warned = True
                    level = logging.WARNING if isinstance(err, AftershockError) else logging.ERROR
                    log.log(level, "aftershock: could not tell the server who drives: %s (the episode is still recorded)", err)

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        self._thread.join(timeout=1.0)
