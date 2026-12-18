"""Cut one episode out of a LeRobot video file as its own browser-playable H.264 mp4."""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Iterator

import av
import numpy as np

from .errors import BundleError


@dataclass(frozen=True)
class VideoInfo:
    codec: str
    frames: int
    width: int
    height: int


def probe(path: Path) -> VideoInfo:
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        frames = sum(1 for packet in container.demux(stream) if packet.size)
        ctx = stream.codec_context
        return VideoInfo(codec=ctx.name, frames=frames, width=ctx.width, height=ctx.height)


def decode(path: Path, from_ts: float = 0.0, to_ts: float | None = None, fps: float = 30.0) -> Iterator[np.ndarray]:
    """RGB frames whose presentation time lies in [from_ts, to_ts)."""
    half = 0.5 / fps
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        if from_ts > 0:
            container.seek(int(from_ts / stream.time_base), stream=stream, backward=True)
        for frame in container.decode(stream):
            t = float(frame.pts * stream.time_base)
            if t < from_ts - half:
                continue
            if to_ts is not None and t >= to_ts - half:
                break
            yield frame.to_ndarray(format="rgb24")


def _transcode(src: Path, dst: Path, from_ts: float, to_ts: float, fps: float) -> None:
    rate = Fraction(fps).limit_denominator(1001)
    with av.open(str(dst), "w", options={"movflags": "faststart"}) as out:
        stream = None
        for i, image in enumerate(decode(src, from_ts, to_ts, fps)):
            if stream is None:
                stream = out.add_stream("libx264", rate=rate)
                stream.height, stream.width = image.shape[:2]
                stream.pix_fmt = "yuv420p"
                stream.options = {"crf": "23", "preset": "veryfast", "g": str(max(1, round(fps)))}
            frame = av.VideoFrame.from_ndarray(image, format="rgb24")
            frame.pts = i
            frame.time_base = 1 / rate
            out.mux(stream.encode(frame))
        if stream is not None:
            out.mux(stream.encode(None))


def extract(src: Path, dst: Path, from_ts: float, to_ts: float, frames: int, fps: float) -> VideoInfo:
    """Write the segment [from_ts, to_ts) of src to dst as H.264 and return what was written.

    A file that already is exactly this episode in H.264 is copied byte for byte. Anything else is
    decoded and encoded again, because cutting a compressed stream without re-encoding is only exact
    at keyframes and Hub datasets are mostly AV1.
    """
    if not src.exists():
        raise BundleError(f"The video file {src} is missing.")
    dst.parent.mkdir(parents=True, exist_ok=True)
    source = probe(src)
    if source.codec == "h264" and from_ts == 0 and source.frames == frames:
        shutil.copyfile(src, dst)
    else:
        _transcode(src, dst, from_ts, to_ts, fps)
    written = probe(dst)
    if written.frames != frames:
        raise BundleError(
            f"The video {src.name} holds {written.frames} frames for this episode but the episode has {frames}. "
            "Frames were dropped while recording or the file is damaged."
        )
    return written
