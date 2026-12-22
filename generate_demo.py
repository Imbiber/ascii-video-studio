"""Generates a synthetic sample MP4 video (demo.mp4) for testing the ASCII player."""

from __future__ import annotations

import argparse
import math

import cv2
import numpy as np


def generate_demo_video(
    output_path: str = "demo.mp4",
    width: int = 640,
    height: int = 360,
    fps: int = 30,
    duration_seconds: float = 5.0,
) -> str:
    """Create a high-contrast animated MP4 with orbiting spheres and wave strings."""
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(output_path, fourcc, float(fps), (width, height))
    if not writer.isOpened():
        raise RuntimeError(f"Could not create video writer for '{output_path}'.")

    total_frames = int(fps * duration_seconds)
    y_grid, x_grid = np.mgrid[0:height, 0:width].astype(np.float32)

    try:
        for i in range(total_frames):
            t = (i / fps) * 2.0 * math.pi / duration_seconds
            frame = np.zeros((height, width, 3), dtype=np.uint8)

            # Soft radial spotlight background
            cx0, cy0 = width * 0.5, height * 0.5
            dist_center = np.sqrt((x_grid - cx0) ** 2 + (y_grid - cy0) ** 2)
            bg = np.clip(90.0 - dist_center * 0.25, 8.0, 90.0).astype(np.uint8)
            frame[:, :, 0] = bg // 2
            frame[:, :, 1] = bg
            frame[:, :, 2] = bg // 3

            # Guitar-string wave curves
            for s_idx in range(5):
                base_y = int(height * (0.28 + s_idx * 0.11))
                amp = 18.0 * math.sin(t * (s_idx + 2))
                xs = np.arange(0, width, 4)
                ys = (base_y + amp * np.sin(xs * 0.025 + t * 4.0 + s_idx)).astype(np.int32)
                pts = np.stack([xs, ys], axis=1).reshape((-1, 1, 2))
                color = (80 + s_idx * 35, 220, 255 - s_idx * 30)
                cv2.polylines(frame, [pts], False, color, thickness=2, lineType=cv2.LINE_AA)

            # Two bright orbiting shaded spheres
            for orb_idx, (rx, ry, phase, col) in enumerate(
                [
                    (170.0, 85.0, 0.0, (90, 255, 160)),
                    (140.0, 75.0, math.pi, (255, 160, 70)),
                ]
            ):
                ox = int(cx0 + rx * math.cos(t * 2.0 + phase))
                oy = int(cy0 + ry * math.sin(t * 2.0 + phase))
                radius = 44 + int(10 * math.sin(t * 3.0 + orb_idx))
                cv2.circle(frame, (ox, oy), radius, col, -1, lineType=cv2.LINE_AA)
                cv2.circle(
                    frame,
                    (ox - radius // 3, oy - radius // 3),
                    max(6, radius // 4),
                    (255, 255, 255),
                    -1,
                    lineType=cv2.LINE_AA,
                )

            writer.write(frame)
    finally:
        writer.release()

    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate a sample MP4 for the ASCII player.")
    parser.add_argument("-o", "--output", default="demo.mp4", help="Output MP4 path")
    parser.add_argument("--seconds", type=float, default=5.0, help="Duration in seconds")
    args = parser.parse_args()
    out = generate_demo_video(output_path=args.output, duration_seconds=args.seconds)
    print(f"Generated sample video: {out}")


if __name__ == "__main__":
    main()
