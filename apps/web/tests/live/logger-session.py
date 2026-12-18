"""A control loop that logs through aftershock.Logger and takes its cues from stdin, for tests that watch the app meanwhile.

It logs made-up frames (six joints on a slow sine, two small cameras) at 30 fps for as long as it runs. Nothing here is a
robot. What is real is the Logger: the calls a control loop makes, the local dataset, the live driver report and the upload.

    AFTERSHOCK_URL=... AFTERSHOCK_API_KEY=... python logger-session.py --station so101-01 --model "logger session"

One line on stdin per cue, answered by one line on stdout:

    policy | human        who drives from the next frame on; the first of these starts the episode    -> driver <who> <frame>
    event <kind>          log.failure_event(kind) on the frame just logged                             -> event <kind> <frame>
    end <outcome>         log.end(outcome), wait for the upload, exit                                  -> ended <episode id> <frames>
"""

from __future__ import annotations

import argparse
import math
import queue
import sys
import threading
import time

import numpy as np

from aftershock import Logger

FPS = 30
CAMERAS = ("top", "wrist")


def observation(i: int) -> dict:
    state = np.array([20.0 * math.sin(i / 15.0 + joint) for joint in range(6)], dtype=np.float32)
    obs: dict = {"observation.state": state}
    for n, name in enumerate(CAMERAS):
        image = np.full((48, 64, 3), 40, dtype=np.uint8)
        image[:, (i * 2) % 64, n] = 255
        obs[f"observation.images.{name}"] = image
    return obs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--station", default="so101-01")
    parser.add_argument("--model", default="logger session")
    parser.add_argument("--root", help="the Logger's root (default: its own under AFTERSHOCK_HOME)")
    args = parser.parse_args()

    cues: queue.Queue[str] = queue.Queue()
    threading.Thread(target=lambda: [cues.put(line.strip()) for line in sys.stdin], daemon=True).start()

    log = Logger(station=args.station, fps=FPS, model=args.model, **({"root": args.root} if args.root else {}))
    print(f'ready "{log.task}"', flush=True)
    driver: str | None = None
    frame = 0
    due = time.monotonic()
    while True:
        while not cues.empty():
            cue, _, argument = cues.get().partition(" ")
            if cue in ("policy", "human"):
                driver = cue
                print(f"driver {driver} {frame}", flush=True)
            elif cue == "event":
                log.failure_event(argument)
                print(f"event {argument} {frame - 1}", flush=True)
            elif cue == "end":
                episode_id = log.end(outcome=argument)
                log.close(timeout=120)
                print(f"ended {episode_id} {frame}", flush=True)
                return 0
            elif cue:
                print(f"unknown cue {cue!r}", file=sys.stderr, flush=True)
                return 2
        if driver is not None:
            obs = observation(frame)
            wanted = obs["observation.state"] + 1.0
            # once per control step
            log.frame(obs, wanted + (0.5 if driver == "human" else 0.0), driver=driver, policy_action=wanted)
            frame += 1
        due += 1.0 / FPS
        time.sleep(max(0.0, due - time.monotonic()))


if __name__ == "__main__":
    sys.exit(main())
