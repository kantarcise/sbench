#!/usr/bin/env python3
"""Slice an audio file into MP3 chunks near silence midpoints."""

from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


SILENCE_START_RE = re.compile(r"silence_start:\s*([-+]?\d+(?:\.\d+)?)")
SILENCE_END_RE = re.compile(r"silence_end:\s*([-+]?\d+(?:\.\d+)?)")


def fail(message: str, code: int = 1) -> None:
    print(f"Error: {message}", file=sys.stderr)
    sys.exit(code)


def check_dependencies() -> None:
    for tool in ("ffmpeg", "ffprobe"):
        if shutil.which(tool) is None:
            fail(f"Required executable '{tool}' was not found in PATH.")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Slice an audio file into MP3 chunks using ffmpeg silencedetect."
    )
    parser.add_argument("input", help="Path to the input audio/media file.")
    parser.add_argument("--out-dir", required=True, help="Output directory for MP3 chunks.")
    parser.add_argument(
        "--target",
        type=float,
        default=12.0,
        help="Target chunk duration in seconds (default: 12).",
    )
    parser.add_argument(
        "--min-sec",
        type=float,
        default=8.0,
        help="Minimum chunk duration in seconds (default: 8).",
    )
    parser.add_argument(
        "--max-sec",
        type=float,
        default=16.0,
        help="Maximum chunk duration in seconds (default: 16).",
    )
    parser.add_argument(
        "--noise",
        default="-32dB",
        help="Noise tolerance for ffmpeg silencedetect (default: -32dB).",
    )
    parser.add_argument(
        "--min-silence",
        type=float,
        default=0.25,
        help="Minimum silence duration in seconds (default: 0.25).",
    )
    parser.add_argument(
        "--manifest",
        default=None,
        help="Optional output path for JSON manifest.",
    )
    return parser.parse_args(argv)


def validate_args(args: argparse.Namespace) -> Path:
    input_path = Path(args.input)
    if not input_path.exists():
        fail(f"Input file does not exist: {input_path}")
    if not input_path.is_file():
        fail(f"Input path is not a file: {input_path}")

    for name, value in (
        ("--target", args.target),
        ("--min-sec", args.min_sec),
        ("--max-sec", args.max_sec),
        ("--min-silence", args.min_silence),
    ):
        if not math.isfinite(value) or value <= 0:
            fail(f"{name} must be a finite positive number (got {value}).")

    if args.min_sec > args.max_sec:
        fail(f"--min-sec ({args.min_sec}) cannot be greater than --max-sec ({args.max_sec}).")

    if not (args.min_sec <= args.target <= args.max_sec):
        fail(
            f"--target ({args.target}) must be between --min-sec ({args.min_sec}) "
            f"and --max-sec ({args.max_sec})."
        )

    if not isinstance(args.noise, str) or not args.noise.strip():
        fail("--noise must be a non-empty string (e.g. -32dB).")

    return input_path


def get_duration(input_path: Path) -> float:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(input_path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip() or "unknown ffprobe error"
        fail(f"ffprobe failed for '{input_path}': {detail}")

    raw = result.stdout.strip()
    try:
        duration = float(raw)
    except ValueError:
        fail(f"Could not parse duration from ffprobe output: {raw!r}")

    if not math.isfinite(duration) or duration <= 0:
        fail(f"Input media has invalid duration: {duration}")

    return duration


def detect_silence_midpoints(
    input_path: Path, noise: str, min_silence: float, duration: float
) -> list[float]:
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-nostats",
        "-i",
        str(input_path),
        "-af",
        f"silencedetect=noise={noise}:d={min_silence}",
        "-f",
        "null",
        "-",
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()
        msg = detail[-1] if detail else "unknown ffmpeg error"
        fail(f"ffmpeg silencedetect failed: {msg}")

    midpoints: list[float] = []
    current_start: float | None = None

    for line in result.stderr.splitlines():
        start_match = SILENCE_START_RE.search(line)
        if start_match:
            current_start = max(0.0, float(start_match.group(1)))
            continue

        end_match = SILENCE_END_RE.search(line)
        if end_match and current_start is not None:
            end_val = min(duration, float(end_match.group(1)))
            if end_val >= current_start:
                midpoints.append((current_start + end_val) / 2.0)
            current_start = None

    if current_start is not None and duration - current_start >= min_silence:
        midpoints.append((current_start + duration) / 2.0)

    midpoints.sort()
    return midpoints


def plan_chunks(
    duration: float,
    midpoints: list[float],
    target: float,
    min_sec: float,
    max_sec: float,
) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    pos = 0.0
    eps = 1e-9

    while duration - pos > max_sec + eps:
        win_start = pos + min_sec
        win_end = min(pos + max_sec, duration)
        target_pos = pos + target

        candidates = [m for m in midpoints if win_start - eps <= m <= win_end + eps]
        if candidates:
            cut = min(candidates, key=lambda m: (abs(m - target_pos), m))
            cut = max(win_start, min(win_end, cut))
            cut_on_silence = True
        else:
            cut = win_end
            cut_on_silence = False

        chunks.append(
            {
                "start": pos,
                "end": cut,
                "cut_on_silence": cut_on_silence,
            }
        )
        pos = cut

    if duration - pos > eps or not chunks:
        chunks.append(
            {
                "start": pos,
                "end": duration,
                "cut_on_silence": False,
            }
        )

    if len(chunks) >= 2:
        last = chunks[-1]
        prev = chunks[-2]
        last_dur = last["end"] - last["start"]
        combined_dur = last["end"] - prev["start"]
        if last_dur < 2.5 and combined_dur <= max_sec + 3.0 + eps:
            prev["end"] = last["end"]
            prev["cut_on_silence"] = last["cut_on_silence"]
            chunks.pop()

    return chunks


def export_chunk(input_path: Path, out_path: Path, start: float, end: float) -> None:
    chunk_duration = end - start
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(input_path),
        "-ss",
        f"{start:.6f}",
        "-t",
        f"{chunk_duration:.6f}",
        "-vn",
        "-c:a",
        "libmp3lame",
        "-q:a",
        "2",
        str(out_path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip() or "unknown ffmpeg error"
        fail(f"Failed to export '{out_path}': {detail}")


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    input_path = validate_args(args)
    check_dependencies()

    out_dir = Path(args.out_dir)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        fail(f"Could not create output directory '{out_dir}': {exc}")

    duration = get_duration(input_path)
    midpoints = detect_silence_midpoints(
        input_path=input_path,
        noise=args.noise,
        min_silence=args.min_silence,
        duration=duration,
    )
    planned = plan_chunks(
        duration=duration,
        midpoints=midpoints,
        target=args.target,
        min_sec=args.min_sec,
        max_sec=args.max_sec,
    )

    manifest_chunks: list[dict[str, Any]] = []
    for idx, chunk in enumerate(planned):
        filename = f"chunk_{idx:03d}.mp3"
        out_path = out_dir / filename
        start = chunk["start"]
        end = chunk["end"]
        export_chunk(input_path, out_path, start, end)

        manifest_chunks.append(
            {
                "index": idx,
                "file": filename,
                "start": round(start, 6),
                "end": round(end, 6),
                "duration": round(end - start, 6),
                "cut_on_silence": bool(chunk["cut_on_silence"]),
            }
        )

    if args.manifest is not None:
        manifest_path = Path(args.manifest)
        try:
            manifest_path.parent.mkdir(parents=True, exist_ok=True)
            manifest_data = {
                "input": str(input_path),
                "duration": round(duration, 6),
                "chunks": manifest_chunks,
            }
            manifest_path.write_text(
                json.dumps(manifest_data, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
        except OSError as exc:
            fail(f"Could not write manifest '{manifest_path}': {exc}")

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
