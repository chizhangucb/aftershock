"""Replay recorded SO-101 episodes through aftershock.Logger, the way a control loop would log them live.

The joints and camera frames are the real ones of a LeRobot dataset from the Hugging Face Hub
(lerobot/svla_so101_pickplace by default). The loop runs at the recorded 30 fps and calls the Logger exactly
as the sample on the Station screen does. What a recorded demo cannot hold is made up here and said so:
who drove (a "human" stretch per --plan), the outcome, and the policy action (the recorded action stands for
what the policy wanted; inside a human stretch the sent action is moved a little away from it).

    export AFTERSHOCK_URL=http://127.0.0.1:4713 AFTERSHOCK_API_KEY=aftr_...
    python replay_so101.py --plan 0:success 1:success:human=100-160 2:failure

One --plan item is <episode>:<outcome>[:human=<from>-<to>][:no-policy-action][:unstable-fps].
"""

from __future__ import annotations

import argparse
import logging
import time
from collections.abc import Callable, Iterable, Iterator

import numpy as np

from aftershock import Logger
from aftershock.bundle import list_bundles
from aftershock.hub import download
from aftershock.v3 import V3Dataset
from aftershock.video import decode

# The dataset names its overhead camera "up"; the station so101-01 calls it "top". A logger uses the station's names.
CAMERA_NAMES = {"observation.images.up": "observation.images.top"}


def parse(item: str) -> dict:
    episode, outcome, *flags = item.split(":")
    plan = {"episode": int(episode), "outcome": outcome, "human": range(0), "policy_action": True, "unstable": False}
    for flag in flags:
        if flag.startswith("human="):
            first, last = flag[6:].split("-")
            plan["human"] = range(int(first), int(last) if last else 10**9)
        elif flag == "no-policy-action":
            plan["policy_action"] = False
        elif flag == "unstable-fps":
            plan["unstable"] = True
        else:
            raise SystemExit(f"unknown plan flag {flag!r}")
    return plan


def frames(source: V3Dataset, ref) -> Iterator[tuple[dict, np.ndarray]]:
    """One (obs, recorded action) pair per frame of an episode, with the station's camera names."""
    rows = source.rows(ref)
    state = rows["observation.state"].to_pylist()
    action = rows["action"].to_pylist()
    streams = {CAMERA_NAMES.get(v.key, v.key): decode(v.path, v.from_ts, v.to_ts, source.fps) for v in ref.videos}
    for i in range(ref.length):
        yield {"observation.state": state[i], **{key: next(stream) for key, stream in streams.items()}}, np.asarray(action[i], dtype=np.float32)


class Pacer:
    """Holds a loop to a frame rate the way a rate limiter does.

    A loop that is late starts its schedule again from now. Repaying the lost time in a burst would log frames
    faster than the robot ever moved: a first frame that takes 0.25 s to open from a cold disk made the first
    second read 40 fps. A stall still shows, as one long interval.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep):
        self._clock, self._sleep = clock, sleep
        self._due: float | None = None

    def wait(self, period: float) -> None:
        """Returns when the next step is due, and books the one after it `period` seconds later."""
        now = self._clock()
        if self._due is None or now > self._due:
            self._due = now
        else:
            self._sleep(self._due - now)
        self._due += period


def play(log: Logger, steps: Iterable[tuple[dict, np.ndarray]], fps: float, plan: dict) -> int:
    """Logs every step at the recorded frame rate, as a control loop would. Returns how many frames it logged."""
    pacer = Pacer()
    scheduled = 0.0
    count = 0
    for i, (obs, a_policy) in enumerate(steps):
        human = i in plan["human"]
        sent_action = a_policy + (1.0 if human else 0.0)
        # An unstable loop: every other second runs at 20 fps instead of 30.
        period = 1 / (20.0 if plan["unstable"] and int(scheduled) % 2 else fps)
        pacer.wait(period)
        scheduled += period

        # once per control step
        log.frame(obs, sent_action,
                  driver="human" if human else "policy",
                  policy_action=a_policy if plan["policy_action"] else None)
        count = i + 1
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-id", default="lerobot/svla_so101_pickplace")
    parser.add_argument("--local", help="a directory that already holds the dataset, instead of downloading it")
    parser.add_argument("--station", default="so101-01")
    parser.add_argument("--root", help="the Logger's root (default: its own under ~/.aftershock)")
    parser.add_argument("--plan", nargs="+", required=True)
    parser.add_argument("--no-wait", action="store_true", help="exit right after the last end() without waiting for the upload")
    parser.add_argument("--verbose", action="store_true", help="print every HTTP request the uploader makes")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO if args.verbose else logging.WARNING, format="%(asctime)s %(name)s %(message)s")

    plans = [parse(item) for item in args.plan]
    root = args.local or download(args.repo_id, [p["episode"] for p in plans])
    source = V3Dataset.open(root, args.repo_id)
    refs = source.episodes()

    log = Logger(station=args.station, **({"root": args.root} if args.root else {}))
    print(f'task in use on {args.station}: "{log.task}"', flush=True)
    for plan in plans:
        ref = refs[plan["episode"]]
        began = time.monotonic()
        play(log, frames(source, ref), source.fps, plan)
        episode_id = log.end(outcome=plan["outcome"])
        print(f"episode {plan['episode']}: {ref.length} frames in {time.monotonic() - began:.1f} s, ended {plan['outcome']}, id {episode_id}", flush=True)
    if args.no_wait:
        return
    log.close(timeout=120)
    for bundle in list_bundles(log.outbox):
        state = bundle.read_state()
        print(f"{bundle.id}: {state['state']}", state.get("run") or state.get("reasons") or state.get("last_error") or "", flush=True)


if __name__ == "__main__":
    main()
