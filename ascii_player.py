"""Pygame & terminal ASCII video player with scatter-to-frame intro and live themes."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
import random
import sys
import time
from typing import Optional

import cv2
import numpy as np
import pygame

from ascii_engine import (
    DENSE_RAMP,
    DEFAULT_RAMP,
    AsciiVideo,
    compute_grid_rows,
    load_video_frames,
    map_gray_to_ascii,
)

THEMES: list[tuple[str, Optional[tuple[int, int, int]]]] = [
    ("phosphor-green", (85, 255, 125)),
    ("amber-crt", (255, 184, 72)),
    ("crisp-white", (235, 240, 245)),
    ("video-color", None),
]


@dataclass
class ScatterParticle:
    """Single character particle used during the scatter-to-frame intro."""

    char: str
    start_x: float
    start_y: float
    target_x: float
    target_y: float
    color: tuple[int, int, int]


class GlyphCache:
    """Caches pre-rendered monospace character surfaces for fast frame blitting."""

    def __init__(self, font: pygame.font.Font, quantize_step: int = 16) -> None:
        self.font = font
        self.quantize_step = quantize_step
        self._cache: dict[tuple[str, tuple[int, int, int]], pygame.Surface] = {}

    def _quantize_color(self, color: tuple[int, int, int]) -> tuple[int, int, int]:
        step = self.quantize_step
        if step <= 1:
            return color
        return (
            min(255, (color[0] // step) * step),
            min(255, (color[1] // step) * step),
            min(255, (color[2] // step) * step),
        )

    def get(self, char: str, color: tuple[int, int, int]) -> pygame.Surface:
        q_color = self._quantize_color(color)
        key = (char, q_color)
        surf = self._cache.get(key)
        if surf is None:
            surf = self.font.render(char, True, q_color)
            self._cache[key] = surf
        return surf


def ease_out_cubic(t: float) -> float:
    """Smooth deceleration curve for scatter convergence."""
    clamped = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - clamped) ** 3


def build_scatter_particles(
    frame_lines: list[str],
    frame_colors: Optional[np.ndarray],
    cell_w: int,
    cell_h: int,
    margin_x: int,
    margin_y: int,
    window_w: int,
    window_h: int,
    theme_color: Optional[tuple[int, int, int]],
    seed: Optional[int] = None,
) -> list[ScatterParticle]:
    """Create scattered start positions for every non-space glyph in the opening frame."""
    rng = random.Random(seed)
    particles: list[ScatterParticle] = []

    for r, line in enumerate(frame_lines):
        ty = float(margin_y + r * cell_h)
        for c, ch in enumerate(line):
            if ch == " ":
                continue
            tx = float(margin_x + c * cell_w)
            if theme_color is None and frame_colors is not None:
                rgb = frame_colors[r, c]
                color = (int(rgb[0]), int(rgb[1]), int(rgb[2]))
            else:
                color = theme_color or (85, 255, 125)

            particles.append(
                ScatterParticle(
                    char=ch,
                    start_x=rng.uniform(0.0, max(1.0, float(window_w - cell_w))),
                    start_y=rng.uniform(0.0, max(1.0, float(window_h - cell_h))),
                    target_x=tx,
                    target_y=ty,
                    color=color,
                )
            )
    return particles


def render_ascii_frame(
    surface: pygame.Surface,
    cache: GlyphCache,
    frame_lines: list[str],
    frame_colors: Optional[np.ndarray],
    cell_w: int,
    cell_h: int,
    margin_x: int,
    margin_y: int,
    theme_color: Optional[tuple[int, int, int]],
) -> None:
    """Blit an ASCII frame onto a Pygame surface using the pre-rendered glyph cache."""
    use_video_color = theme_color is None and frame_colors is not None
    fallback_color = theme_color or (85, 255, 125)

    for r, line in enumerate(frame_lines):
        y = margin_y + r * cell_h
        for c, ch in enumerate(line):
            if ch == " ":
                continue
            if use_video_color:
                rgb = frame_colors[r, c]
                color = (int(rgb[0]), int(rgb[1]), int(rgb[2]))
            else:
                color = fallback_color
            glyph = cache.get(ch, color)
            surface.blit(glyph, (margin_x + c * cell_w, y))


def render_scatter_step(
    surface: pygame.Surface,
    cache: GlyphCache,
    particles: list[ScatterParticle],
    progress: float,
) -> None:
    """Render one frame of the scatter-to-frame intro transition."""
    eased = ease_out_cubic(progress)
    for p in particles:
        x = p.start_x + (p.target_x - p.start_x) * eased
        y = p.start_y + (p.target_y - p.start_y) * eased
        surface.blit(cache.get(p.char, p.color), (int(x), int(y)))


def draw_hud(
    surface: pygame.Surface,
    hud_font: pygame.font.Font,
    frame_idx: int,
    total_frames: int,
    fps: float,
    speed: float,
    paused: bool,
    theme_name: str,
) -> None:
    """Draw a compact overlay bar at the bottom of the Pygame window."""
    status = "PAUSED" if paused else "PLAYING"
    text = (
        f" {status} | Frame {frame_idx + 1}/{total_frames} | "
        f"{fps * speed:.1f} fps ({speed:.2f}x) | Theme: {theme_name} | "
        "Space:Pause  R:Replay  G:Theme  H:Hide HUD  Q:Quit "
    )
    label = hud_font.render(text, True, (210, 220, 215), (18, 20, 24))
    y = surface.get_height() - label.get_height() - 8
    surface.blit(label, (10, max(0, y)))


def play_pygame(
    video: AsciiVideo,
    font_size: int = 14,
    intro_seconds: float = 2.0,
    initial_theme_index: int = 0,
    initial_speed: float = 1.0,
    loop: bool = True,
    show_hud: bool = True,
    title: str = "ASCII Video Player",
) -> None:
    """Run the interactive Pygame ASCII video window."""
    pygame.init()
    try:
        font = pygame.font.SysFont("menlo,consolas,dejavusansmono,monospace", font_size)
        hud_font = pygame.font.SysFont("menlo,consolas,dejavusansmono,monospace", 12)
        cell_w, cell_h = font.size("M")
        cell_w = max(1, cell_w)
        cell_h = max(1, cell_h)

        margin_x = 16
        margin_y = 16
        hud_reserve = 28
        win_w = video.cols * cell_w + margin_x * 2
        win_h = video.rows * cell_h + margin_y * 2 + hud_reserve

        screen = pygame.display.set_mode((win_w, win_h))
        pygame.display.set_caption(title)
        clock = pygame.time.Clock()
        cache = GlyphCache(font)

        theme_idx = initial_theme_index % len(THEMES)
        theme_name, theme_color = THEMES[theme_idx]

        def make_particles() -> list[ScatterParticle]:
            return build_scatter_particles(
                video.frames[0],
                video.colors[0] if video.colors is not None else None,
                cell_w,
                cell_h,
                margin_x,
                margin_y,
                win_w,
                win_h - hud_reserve,
                theme_color,
            )

        particles = make_particles() if intro_seconds > 0 else []
        intro_elapsed = 0.0
        in_intro = intro_seconds > 0.0

        frame_idx = 0
        frame_accum = 0.0
        speed = max(0.25, min(4.0, initial_speed))
        paused = False
        hud_visible = show_hud
        running = True

        while running:
            dt = clock.tick(60) / 1000.0

            for event in pygame.event.get():
                if event.type == pygame.QUIT:
                    running = False
                elif event.type == pygame.KEYDOWN:
                    if event.key in (pygame.K_ESCAPE, pygame.K_q):
                        running = False
                    elif event.key == pygame.K_SPACE:
                        paused = not paused
                    elif event.key == pygame.K_r:
                        frame_idx = 0
                        frame_accum = 0.0
                        in_intro = intro_seconds > 0.0
                        intro_elapsed = 0.0
                        particles = make_particles() if in_intro else []
                        paused = False
                    elif event.key == pygame.K_g:
                        theme_idx = (theme_idx + 1) % len(THEMES)
                        theme_name, theme_color = THEMES[theme_idx]
                        if in_intro:
                            particles = make_particles()
                    elif event.key == pygame.K_h:
                        hud_visible = not hud_visible
                    elif event.key == pygame.K_RIGHT:
                        in_intro = False
                        frame_idx = min(len(video.frames) - 1, frame_idx + int(video.fps * 2))
                    elif event.key == pygame.K_LEFT:
                        in_intro = False
                        frame_idx = max(0, frame_idx - int(video.fps * 2))
                    elif event.key == pygame.K_UP:
                        speed = min(4.0, speed + 0.25)
                    elif event.key == pygame.K_DOWN:
                        speed = max(0.25, speed - 0.25)

            screen.fill((8, 10, 12))

            if in_intro:
                if not paused:
                    intro_elapsed += dt
                progress = intro_elapsed / intro_seconds if intro_seconds > 0 else 1.0
                render_scatter_step(screen, cache, particles, progress)
                if progress >= 1.0:
                    in_intro = False
                    frame_idx = 0
                    frame_accum = 0.0
            else:
                frame_colors = video.colors[frame_idx] if video.colors is not None else None
                render_ascii_frame(
                    screen,
                    cache,
                    video.frames[frame_idx],
                    frame_colors,
                    cell_w,
                    cell_h,
                    margin_x,
                    margin_y,
                    theme_color,
                )

                if not paused:
                    frame_accum += dt * video.fps * speed
                    step = int(frame_accum)
                    if step > 0:
                        frame_accum -= step
                        frame_idx += step
                        if frame_idx >= len(video.frames):
                            if loop:
                                frame_idx %= len(video.frames)
                            else:
                                frame_idx = len(video.frames) - 1
                                paused = True

            if hud_visible:
                draw_hud(
                    screen,
                    hud_font,
                    frame_idx,
                    len(video.frames),
                    video.fps,
                    speed,
                    paused,
                    theme_name,
                )

            pygame.display.flip()
    finally:
        pygame.quit()


def play_terminal(
    video: AsciiVideo,
    color: bool = False,
    loop: bool = False,
    speed: float = 1.0,
) -> None:
    """Render precomputed ASCII frames directly in the terminal."""
    clamped_speed = max(0.25, min(4.0, speed))
    delay = 1.0 / max(video.fps * clamped_speed, 1.0)
    sys.stdout.write("\033[2J\033[?25l")
    sys.stdout.flush()
    try:
        while True:
            for idx, lines in enumerate(video.frames):
                t0 = time.perf_counter()
                if color and video.colors is not None:
                    rgb_grid = video.colors[idx]
                    rendered_rows: list[str] = []
                    for r, line in enumerate(lines):
                        parts = [
                            (
                                " "
                                if ch == " "
                                else f"\033[38;2;{int(rgb_grid[r, c, 0])};{int(rgb_grid[r, c, 1])};{int(rgb_grid[r, c, 2])}m{ch}"
                            )
                            for c, ch in enumerate(line)
                        ]
                        rendered_rows.append("".join(parts) + "\033[0m")
                    output = "\n".join(rendered_rows)
                else:
                    output = "\n".join(lines)

                sys.stdout.write("\033[H" + output)
                sys.stdout.flush()
                elapsed = time.perf_counter() - t0
                if elapsed < delay:
                    time.sleep(delay - elapsed)
            if not loop:
                break
    except KeyboardInterrupt:
        pass
    finally:
        sys.stdout.write("\033[0m\033[?25h\n")
        sys.stdout.flush()


def run_webcam(
    cols: int = 110,
    font_size: int = 14,
    ramp: str = DEFAULT_RAMP,
    invert: bool = False,
    initial_theme_index: int = 0,
) -> None:
    """Stream live webcam feed as ASCII characters in a Pygame window."""
    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("Error: Could not open default webcam (camera index 0).")
        sys.exit(1)

    ret, first = cap.read()
    if not ret:
        cap.release()
        print("Error: Could not read frame from webcam.")
        sys.exit(1)

    h, w = first.shape[:2]
    rows = compute_grid_rows(h, w, cols)

    pygame.init()
    try:
        font = pygame.font.SysFont("menlo,consolas,dejavusansmono,monospace", font_size)
        cell_w, cell_h = font.size("M")
        margin = 16
        screen = pygame.display.set_mode((cols * cell_w + margin * 2, rows * cell_h + margin * 2))
        pygame.display.set_caption("ASCII Webcam Mirror")
        clock = pygame.time.Clock()
        cache = GlyphCache(font)
        theme_idx = initial_theme_index % len(THEMES)
        _, theme_color = THEMES[theme_idx]

        running = True
        while running:
            clock.tick(30)
            for event in pygame.event.get():
                if event.type == pygame.QUIT:
                    running = False
                elif event.type == pygame.KEYDOWN:
                    if event.key in (pygame.K_ESCAPE, pygame.K_q):
                        running = False
                    elif event.key == pygame.K_g:
                        theme_idx = (theme_idx + 1) % len(THEMES)
                        _, theme_color = THEMES[theme_idx]

            ret, frame = cap.read()
            if not ret:
                break

            frame = cv2.flip(frame, 1)
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            resized_gray = cv2.resize(gray, (cols, rows), interpolation=cv2.INTER_AREA)
            low = float(np.percentile(resized_gray, 2.0))
            high = float(np.percentile(resized_gray, 98.0))
            ascii_lines = map_gray_to_ascii(resized_gray, low, high, ramp=ramp, invert=invert)

            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            resized_rgb = cv2.resize(rgb, (cols, rows), interpolation=cv2.INTER_AREA)

            screen.fill((8, 10, 12))
            render_ascii_frame(
                screen,
                cache,
                ascii_lines,
                resized_rgb,
                cell_w,
                cell_h,
                margin,
                margin,
                theme_color,
            )
            pygame.display.flip()
    finally:
        cap.release()
        pygame.quit()


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Render any video or webcam feed in real time as ASCII characters."
    )
    parser.add_argument("video", nargs="?", help="Path to input video file (e.g. demo.mp4)")
    parser.add_argument("--webcam", action="store_true", help="Use live webcam instead of a video file")
    parser.add_argument("--cols", type=int, default=120, help="ASCII grid width in characters (default: 120)")
    parser.add_argument("--font-size", type=int, default=13, help="Monospace font size in Pygame mode")
    parser.add_argument("--intro", type=float, default=2.0, help="Seconds for scatter-to-frame intro (default: 2.0)")
    parser.add_argument("--dense", action="store_true", help="Use a 70-character dense ASCII ramp")
    parser.add_argument("--invert", action="store_true", help="Invert brightness mapping")
    parser.add_argument("--color", action="store_true", help="Start in original video RGB color mode")
    parser.add_argument("--terminal", action="store_true", help="Render directly in terminal instead of Pygame")
    parser.add_argument("--no-loop", action="store_true", help="Stop at the end instead of looping")
    parser.add_argument("--no-hud", action="store_true", help="Hide bottom status bar")
    parser.add_argument("--speed", type=float, default=1.0, help="Initial playback speed multiplier (0.25-4.0)")
    parser.add_argument("--max-frames", type=int, default=None, help="Optional limit on loaded frames")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> None:
    args = parse_args(argv)
    ramp = DENSE_RAMP if args.dense else DEFAULT_RAMP
    theme_idx = 3 if args.color else 0

    if args.webcam:
        run_webcam(
            cols=args.cols,
            font_size=args.font_size,
            ramp=ramp,
            invert=args.invert,
            initial_theme_index=theme_idx,
        )
        return

    if not args.video:
        print("Error: Provide a video path or pass --webcam.")
        sys.exit(1)

    print("Loading and processing video frames...")
    video = load_video_frames(
        args.video,
        cols=args.cols,
        ramp=ramp,
        invert=args.invert,
        include_color=True,
        max_frames=args.max_frames,
    )
    print(f"Loaded {len(video.frames)} frames ({video.cols}x{video.rows} @ {video.fps:.1f} fps).")

    if args.terminal:
        play_terminal(video, color=args.color, loop=not args.no_loop, speed=args.speed)
    else:
        play_pygame(
            video,
            font_size=args.font_size,
            intro_seconds=max(0.0, args.intro),
            initial_theme_index=theme_idx,
            initial_speed=args.speed,
            loop=not args.no_loop,
            show_hud=not args.no_hud,
        )


if __name__ == "__main__":
    main()
