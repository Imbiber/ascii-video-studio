"""Core video-to-ASCII frame extraction, contrast normalization, and mapping."""

from __future__ import annotations

from dataclasses import dataclass
import sys
from typing import Callable, Optional

import cv2
import numpy as np

DEFAULT_RAMP = " .:-=+*#%@"
DENSE_RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"


@dataclass
class AsciiVideo:
    """Container for precomputed ASCII video frames and metadata."""

    frames: list[list[str]]
    colors: Optional[list[np.ndarray]]
    cols: int
    rows: int
    fps: float
    ramp: str


def compute_grid_rows(
    frame_height: int,
    frame_width: int,
    cols: int,
    char_aspect: float = 0.55,
) -> int:
    """Compute output row count adjusted for rectangular monospace characters."""
    if frame_width <= 0 or frame_height <= 0:
        raise ValueError("Frame dimensions must be positive.")
    if cols <= 0:
        raise ValueError("Column count must be positive.")
    return max(1, int(round(cols * (frame_height / frame_width) * char_aspect)))


def map_gray_to_ascii(
    gray_frame: np.ndarray,
    low: float,
    high: float,
    ramp: str = DEFAULT_RAMP,
    invert: bool = False,
) -> list[str]:
    """Map a 2D grayscale frame into a list of ASCII strings using [low, high] contrast bounds."""
    if len(ramp) < 2:
        raise ValueError("ASCII ramp must contain at least 2 characters.")

    active_ramp = ramp[::-1] if invert else ramp
    span = max(high - low, 1e-6)
    normalized = np.clip((gray_frame.astype(np.float32) - low) / span, 0.0, 1.0)
    indices = np.rint(normalized * (len(active_ramp) - 1)).astype(np.int32)

    ramp_array = np.array(list(active_ramp))
    char_grid = ramp_array[indices]
    return ["".join(row.tolist()) for row in char_grid]


def load_video_frames(
    path: str,
    cols: int = 120,
    ramp: str = DEFAULT_RAMP,
    invert: bool = False,
    include_color: bool = True,
    char_aspect: float = 0.55,
    max_frames: Optional[int] = None,
    target_fps: Optional[float] = None,
    percentile_clip: tuple[float, float] = (1.0, 99.0),
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    raise_on_error: bool = False,
) -> AsciiVideo:
    """Loads video frames, computes a global contrast range, and maps them to ASCII."""
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        msg = f"Error: Could not open video '{path}'"
        if raise_on_error:
            raise ValueError(msg)
        print(msg)
        sys.exit(1)

    source_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    if source_fps <= 1.0 or source_fps > 120.0:
        source_fps = 30.0

    total_source_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

    # Optionally downsample high-FPS clips (e.g. 60fps -> 30fps) while preserving duration.
    effective_fps = source_fps
    frame_step = 1
    if target_fps is not None and target_fps > 0 and source_fps > target_fps * 1.15:
        frame_step = max(1, int(round(source_fps / target_fps)))
        effective_fps = source_fps / frame_step

    est_output_frames = (
        max(1, total_source_frames // frame_step) if total_source_frames > 0 else 0
    )
    if max_frames is not None and est_output_frames > 0:
        est_output_frames = min(est_output_frames, max_frames)

    raw_gray_frames: list[np.ndarray] = []
    raw_color_frames: list[np.ndarray] = []
    rows: Optional[int] = None
    source_idx = 0

    try:
        while True:
            if frame_step > 1 and source_idx % frame_step != 0:
                if not cap.grab():
                    break
                source_idx += 1
                continue

            ret, frame = cap.read()
            if not ret:
                break
            source_idx += 1

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            if rows is None:
                h, w = gray.shape
                rows = compute_grid_rows(h, w, cols, char_aspect=char_aspect)

            resized_gray = cv2.resize(gray, (cols, rows), interpolation=cv2.INTER_AREA)
            raw_gray_frames.append(resized_gray)

            if include_color:
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                resized_rgb = cv2.resize(rgb, (cols, rows), interpolation=cv2.INTER_AREA)
                raw_color_frames.append(resized_rgb)

            if progress_callback is not None and (len(raw_gray_frames) % 10 == 0 or len(raw_gray_frames) == 1):
                progress_callback(len(raw_gray_frames), est_output_frames, "decoding")

            if max_frames is not None and len(raw_gray_frames) >= max_frames:
                break
    finally:
        cap.release()

    if not raw_gray_frames or rows is None:
        raise ValueError(f"No readable frames found in video '{path}'.")

    if progress_callback is not None:
        progress_callback(len(raw_gray_frames), len(raw_gray_frames), "normalizing")

    stacked = np.stack(raw_gray_frames, axis=0)
    low_pct, high_pct = percentile_clip
    global_low = float(np.percentile(stacked, low_pct))
    global_high = float(np.percentile(stacked, high_pct))
    if global_high <= global_low:
        global_low = float(stacked.min())
        global_high = float(stacked.max())

    total_frames = len(raw_gray_frames)
    ascii_frames: list[list[str]] = []
    for idx, frame in enumerate(raw_gray_frames):
        ascii_frames.append(
            map_gray_to_ascii(frame, global_low, global_high, ramp=ramp, invert=invert)
        )
        if progress_callback is not None and (idx % 20 == 0 or idx + 1 == total_frames):
            progress_callback(idx + 1, total_frames, "mapping")

    return AsciiVideo(
        frames=ascii_frames,
        colors=raw_color_frames if include_color else None,
        cols=cols,
        rows=rows,
        fps=effective_fps,
        ramp=ramp,
    )
