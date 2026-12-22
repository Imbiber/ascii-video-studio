"""Automated tests for ASCII video processing and headless Pygame rendering."""

from __future__ import annotations

import os
from pathlib import Path
import tempfile
import unittest

import numpy as np

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")

import pygame

from ascii_engine import (
    DEFAULT_RAMP,
    compute_grid_rows,
    load_video_frames,
    map_gray_to_ascii,
)
from ascii_player import (
    GlyphCache,
    build_scatter_particles,
    ease_out_cubic,
    render_ascii_frame,
    render_scatter_step,
)
from generate_demo import generate_demo_video


class TestAsciiEngine(unittest.TestCase):
    def test_compute_grid_rows_aspect_ratio(self) -> None:
        rows = compute_grid_rows(frame_height=1080, frame_width=1920, cols=100, char_aspect=0.5)
        self.assertEqual(rows, 28)

    def test_map_gray_to_ascii_endpoints_and_invert(self) -> None:
        gray = np.array([[0, 255]], dtype=np.uint8)
        normal = map_gray_to_ascii(gray, low=0.0, high=255.0, ramp=DEFAULT_RAMP, invert=False)
        inverted = map_gray_to_ascii(gray, low=0.0, high=255.0, ramp=DEFAULT_RAMP, invert=True)
        self.assertEqual(normal, [DEFAULT_RAMP[0] + DEFAULT_RAMP[-1]])
        self.assertEqual(inverted, [DEFAULT_RAMP[-1] + DEFAULT_RAMP[0]])

    def test_load_demo_video_and_headless_render(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            video_path = str(Path(tmpdir) / "sample.mp4")
            generate_demo_video(video_path, width=320, height=180, fps=15, duration_seconds=1.0)

            ascii_video = load_video_frames(video_path, cols=60, include_color=True)
            self.assertGreaterEqual(len(ascii_video.frames), 10)
            self.assertEqual(ascii_video.cols, 60)
            self.assertEqual(len(ascii_video.frames[0]), ascii_video.rows)
            self.assertEqual(len(ascii_video.frames[0][0]), 60)
            self.assertIsNotNone(ascii_video.colors)

            pygame.init()
            try:
                font = pygame.font.SysFont("monospace", 12)
                cache = GlyphCache(font)
                surface = pygame.Surface((640, 360))
                particles = build_scatter_particles(
                    ascii_video.frames[0],
                    ascii_video.colors[0],
                    8,
                    14,
                    10,
                    10,
                    640,
                    360,
                    theme_color=None,
                    seed=42,
                )
                self.assertGreater(len(particles), 0)
                self.assertAlmostEqual(ease_out_cubic(0.0), 0.0)
                self.assertAlmostEqual(ease_out_cubic(1.0), 1.0)

                render_scatter_step(surface, cache, particles, 0.5)
                render_ascii_frame(
                    surface,
                    cache,
                    ascii_video.frames[0],
                    ascii_video.colors[0],
                    8,
                    14,
                    10,
                    10,
                    theme_color=None,
                )
            finally:
                pygame.quit()


if __name__ == "__main__":
    unittest.main()
