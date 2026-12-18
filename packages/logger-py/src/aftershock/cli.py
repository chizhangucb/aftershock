from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from .bundle import Bundle, State, list_bundles
from .client import ENV_KEY, ENV_URL, IngestClient
from .errors import AftershockError
from .logger import default_root, home
from .uploader import backoff_delay, retry_refused, run_pass

FIELD_WORDS = {
    "cameras": "cameras",
    "joints": "joints",
    "driver": "who drove",
    "policy_action": "policy action",
    "outcome": "outcome",
}


def _root(args) -> Path:
    if args.root:
        return Path(args.root).expanduser()
    if getattr(args, "station", None):
        return default_root(args.station)
    raise AftershockError("Say which recording: pass --root DIR or --station NAME.")


def _client(args) -> IngestClient:
    client = IngestClient.from_env(args.url, args.api_key)
    if client is None:
        raise AftershockError(
            f"This command talks to your AfterShock server. Set {ENV_URL} to its address and {ENV_KEY} to a key from My account."
        )
    return client


def check_line(response: dict) -> str:
    last = response.get("last_episode")
    if not last:
        return "No episode received yet."
    check = last["check"]
    fields = check.get("fields", {})
    if check.get("ok"):
        return "✓ Last episode had every field: " + ", ".join(FIELD_WORDS.values()) + "."
    missing = [word for key, word in FIELD_WORDS.items() if not fields.get(key)]
    line = "✗ Last episode " + (f"is missing: {', '.join(missing)}." if missing else "has a problem.")
    return "\n".join([line, *("  " + reason for reason in check.get("reasons", []))])


def cmd_status(args) -> int:
    root = _root(args)
    found = list_bundles(root / "outbox")
    counts = {state: 0 for state in State}
    for b in found:
        counts[b.state] += 1
    print(f"{root}: {len(found)} episodes")
    print("  " + ", ".join(f"{counts[state]} {state.value}" for state in State))
    for b in found:
        state = b.read_state()
        if b.state is State.REFUSED:
            print(f"  refused {b.id}")
            for reason in state.get("reasons") or []:
                print(f"    {reason}")
        elif b.state is not State.ENDED and state.get("last_error"):
            print(f"  {b.state.value} {b.id}, {state.get('attempts', 0)} attempts, last error: {state['last_error']}")
    return 0


def _already_line(bundle: Bundle) -> str:
    start, run = bundle.episode["start"], bundle.read_state().get("run") or {}
    verb = "imported" if start["source"] == "import" else "uploaded"
    return f"already {verb} {start.get('source_ref') or bundle.id}: run {run.get('index')} of pack {run.get('pack_id')}, nothing was sent again"


def _ended_line(bundle: Bundle) -> str:
    state = bundle.read_state()
    if state.get("already"):
        return _already_line(bundle)
    check = state.get("check") or {}
    verdict = "check ok" if check.get("ok") else "check: " + "; ".join(check.get("reasons") or ["not ok"])
    return f"uploaded {bundle.id} ({verdict})"


def _drain(outbox: Path, client: IngestClient, timeout: float) -> int:
    """Run passes with backoff until nothing is waiting or the time is up. Prints one line per episode."""
    deadline = time.monotonic() + timeout
    failures = 0
    while True:
        result = run_pass(outbox, client)
        for episode_id in result.ended:
            print(_ended_line(Bundle(outbox / episode_id)))
        for episode_id in result.refused:
            print(f"refused {episode_id}: " + "; ".join(Bundle(outbox / episode_id).read_state().get("reasons") or []))
        if result.done:
            return 0
        failures += 1
        wait = backoff_delay(failures)
        if time.monotonic() + wait > deadline:
            reason = "another process is uploading this outbox" if result.locked else result.error
            print(f"{len(result.waiting)} episodes still waiting: {reason}", file=sys.stderr)
            return 1
        time.sleep(wait)


def cmd_upload(args) -> int:
    outbox = _root(args) / "outbox"
    if args.retry_refused:
        print(f"{retry_refused(outbox)} refused episodes put back in line")
    code = _drain(outbox, _client(args), args.timeout)
    refused = sum(1 for b in list_bundles(outbox) if b.state is State.REFUSED)
    if refused:
        print(f"{refused} episodes are refused. `aftershock status` shows why.", file=sys.stderr)
    return code or (2 if refused else 0)


def cmd_check(args) -> int:
    response = _client(args).check(args.station)
    print(check_line(response))
    last = response.get("last_episode")
    return 0 if last and last["check"].get("ok") else 1


def cmd_import_hub(args) -> int:
    from . import hub

    episodes = hub.parse_episodes(args.episodes)
    client = None if args.dry_run else _client(args)
    root = Path(args.local).expanduser() if args.local else hub.download(args.repo_id, episodes)
    outbox = Path(args.root).expanduser() if args.root else home() / "imports" / args.repo_id.replace("/", "__") / "outbox"
    from .v3 import V3Dataset

    dataset = V3Dataset.open(root, args.repo_id)
    column = dataset.intervention_column()
    if column:
        print(f'driver: from the "{column}" column (true means a human drove)')
    else:
        print(f"driver: the dataset has no intervention column, so every frame is imported as {args.driver}-driven")
    if "next.success" in dataset.features:
        print('outcome: from the "next.success" column')
    else:
        print(f'outcome: the dataset has no outcome, so every episode is imported as "{args.outcome}"')
    made = hub.import_dataset(
        root, args.repo_id, outbox, station=args.station, episodes=episodes, driver=args.driver, outcome=args.outcome
    )
    print(f"{len(made)} episodes prepared in {outbox}")
    if client is None:
        return 0
    for bundle in made:
        if bundle.state is State.ENDED:
            print(_already_line(bundle))
    return _drain(outbox, client, args.timeout)


def cmd_export(args) -> int:
    from .export import export_pack

    done = export_pack(
        _client(args), station=args.station, pack_id=args.pack, out=Path(args.out).expanduser(),
        drop_intervention=args.drop_intervention,
    )
    print(f"Wrote {done.episodes} episodes, {done.frames} frames to {done.root}")
    print(f"Columns: {', '.join(done.features)}")
    print()
    print(done.commands())
    return 0


def cmd_rollout_adapter(args) -> int:
    from .adapter import follow
    from .from_v3 import Mapping

    dataset_dir = Path(args.dataset).expanduser()
    outbox = Path(args.root).expanduser() if args.root else home() / "rollouts" / dataset_dir.resolve().name / "outbox"
    mapping = Mapping(
        station=args.station, source="logger", driver_default="policy", outcome_default=args.outcome,
        model=args.model, planner=args.planner,
    )
    client = IngestClient.from_env(args.url, args.api_key)
    if client is None:
        print(f"Set {ENV_URL} and {ENV_KEY} to upload. Episodes are prepared in {outbox} meanwhile.", file=sys.stderr)
    try:
        follow(dataset_dir, outbox, mapping, client, interval=args.interval, once=args.once)
    except KeyboardInterrupt:
        pass
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="aftershock", description="Record, upload, import and export robot episodes for AfterShock.")
    parser.add_argument("--url", help=f"AfterShock server address (default: ${ENV_URL})")
    parser.add_argument("--api-key", help=f"API key (default: ${ENV_KEY})")
    sub = parser.add_subparsers(dest="command", required=True)

    def where(p):
        p.add_argument("--root", help="recording directory (the Logger's root)")
        p.add_argument("--station", help="station name; uses the Logger's default directory for it")

    p = sub.add_parser("status", help="show what is waiting, uploaded or refused")
    where(p)
    p.set_defaults(run=cmd_status)

    p = sub.add_parser("upload", help="send episodes that are waiting")
    where(p)
    p.add_argument("--retry-refused", action="store_true", help="also retry episodes the server refused")
    p.add_argument("--timeout", type=float, default=60.0, help="seconds to keep retrying (default 60)")
    p.set_defaults(run=cmd_upload)

    p = sub.add_parser("check", help="print the station's Check line from the server")
    p.add_argument("--station", required=True)
    p.set_defaults(run=cmd_check)

    p = sub.add_parser("import-hub", help="import a LeRobot v3 dataset from the Hugging Face Hub")
    p.add_argument("repo_id")
    p.add_argument("--station", required=True)
    p.add_argument("--episodes", help='which episodes, for example "0,3-5" (default: all)')
    p.add_argument("--driver", choices=("human", "policy"), default="human", help="who drove when the dataset does not say (default human)")
    p.add_argument("--outcome", choices=("success", "failure", "aborted"), default="success", help="outcome when the dataset does not say (default success)")
    p.add_argument("--local", help="read the dataset from this directory instead of downloading it")
    p.add_argument("--root", help="where to keep the upload bundles")
    p.add_argument("--dry-run", action="store_true", help="prepare the bundles and do not upload")
    p.add_argument("--timeout", type=float, default=600.0)
    p.set_defaults(run=cmd_import_hub)

    p = sub.add_parser("export", help="write a pack as a LeRobotDataset v3")
    p.add_argument("--pack", required=True)
    p.add_argument("--station", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--drop-intervention", action="store_true", help="leave the intervention column out (needed to merge with plain demos)")
    p.set_defaults(run=cmd_export)

    p = sub.add_parser("rollout-adapter", help="feed a dataset that lerobot-rollout is recording to Watch mode")
    p.add_argument("--dataset", required=True, help="the dataset directory lerobot-rollout writes (its --dataset.root)")
    p.add_argument("--station", required=True)
    p.add_argument("--outcome", choices=("success", "failure", "aborted"), default="success", help="outcome for episodes without next.success (default success)")
    p.add_argument("--model")
    p.add_argument("--planner")
    p.add_argument("--root", help="where to keep the upload bundles")
    p.add_argument("--interval", type=float, default=2.0)
    p.add_argument("--once", action="store_true", help="look once and exit")
    p.set_defaults(run=cmd_rollout_adapter)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.run(args)
    except AftershockError as err:
        print(f"aftershock: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
