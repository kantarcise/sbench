#!/usr/bin/env python3
"""Bir ses/medya dosyasını sessizlik noktalarına göre MP3 parçalarına böler."""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Optional

EPS = 1e-9
SHORT_TAIL_SEC = 2.5
MERGE_ALLOWANCE_SEC = 3.0

_FLOAT_PATTERN = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?"
_SILENCE_START_RE = re.compile(rf"silence_start:\s*({_FLOAT_PATTERN})")
_SILENCE_END_RE = re.compile(
    rf"silence_end:\s*({_FLOAT_PATTERN})(?:\s*\|\s*silence_duration:\s*({_FLOAT_PATTERN}))?"
)
_NOISE_DB_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[dD][bB]$")
_NOISE_LINEAR_RE = re.compile(rf"^{_FLOAT_PATTERN}$")


class CliError(Exception):
    """Kullanıcıya açıklayıcı hata mesajıyla çıkılacak durumlar."""


def normalize_argv(argv: list[str]) -> list[str]:
    """'--noise -32dB' biçimini argparse ile uyumlu '--noise=-32dB' biçimine çevirir."""
    normalized: list[str] = []
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == "--":
            normalized.extend(argv[i:])
            break
        if token == "--noise" and i + 1 < len(argv):
            normalized.append(f"--noise={argv[i + 1]}")
            i += 2
            continue
        normalized.append(token)
        i += 1
    return normalized


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="slice_silence.py",
        description=(
            "Girdi dosyasını ffprobe ile ölçüp ffmpeg silencedetect ile uygun "
            "sessizlik orta noktalarından MP3 parçalarına böler."
        ),
    )
    parser.add_argument("input", metavar="INPUT", help="Girdi ses veya medya dosyası.")
    parser.add_argument(
        "--out-dir",
        required=True,
        metavar="DIR",
        help="Çıktı MP3 parçalarının yazılacağı dizin.",
    )
    parser.add_argument(
        "--target",
        type=float,
        default=12.0,
        help="Hedef parça süresi (saniye, varsayılan: 12).",
    )
    parser.add_argument(
        "--min-sec",
        type=float,
        default=8.0,
        help="Minimum parça süresi (saniye, varsayılan: 8).",
    )
    parser.add_argument(
        "--max-sec",
        type=float,
        default=16.0,
        help="Maksimum parça süresi (saniye, varsayılan: 16).",
    )
    parser.add_argument(
        "--noise",
        default="-32dB",
        help="silencedetect gürültü eşiği (ör. -32dB veya 0.001, varsayılan: -32dB).",
    )
    parser.add_argument(
        "--min-silence",
        type=float,
        default=0.25,
        help="Minimum sessizlik süresi (saniye, varsayılan: 0.25).",
    )
    parser.add_argument(
        "--manifest",
        default=None,
        metavar="PATH",
        help="İsteğe bağlı JSON manifest çıktı yolu.",
    )
    return parser


def validate_noise(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise CliError("--noise değeri boş olamaz.")
    if _NOISE_DB_RE.match(cleaned):
        level = float(cleaned[:-2])
        if not math.isfinite(level) or level > 0.0:
            raise CliError(
                f"Geçersiz --noise değeri ({value!r}): dB eşiği sonlu ve 0dB veya altında olmalıdır."
            )
        return cleaned
    if _NOISE_LINEAR_RE.match(cleaned):
        ratio = float(cleaned)
        if not math.isfinite(ratio) or ratio <= 0.0 or ratio > 1.0:
            raise CliError(
                f"Geçersiz --noise değeri ({value!r}): doğrusal genlik 0 ile 1 arasında olmalıdır."
            )
        return cleaned
    raise CliError(
        f"Geçersiz --noise değeri ({value!r}): '-32dB' gibi dB veya '0.001' gibi doğrusal oran kullanın."
    )


def validate_positive_finite(name: str, value: float) -> None:
    if not math.isfinite(value) or value <= 0.0:
        raise CliError(f"{name} sonlu ve 0'dan büyük bir sayı olmalıdır (verilen: {value!r}).")


def validate_args(args: argparse.Namespace) -> tuple[Path, Path, Optional[Path], str]:
    validate_positive_finite("--min-sec", args.min_sec)
    validate_positive_finite("--target", args.target)
    validate_positive_finite("--max-sec", args.max_sec)
    validate_positive_finite("--min-silence", args.min_silence)

    if args.min_sec > args.max_sec:
        raise CliError(
            f"--min-sec ({args.min_sec}) değeri --max-sec ({args.max_sec}) değerinden büyük olamaz."
        )
    if args.target < args.min_sec or args.target > args.max_sec:
        raise CliError(
            f"--target ({args.target}) değeri --min-sec ({args.min_sec}) ile "
            f"--max-sec ({args.max_sec}) arasında olmalıdır."
        )

    noise = validate_noise(args.noise)

    if not args.input or not args.input.strip():
        raise CliError("INPUT yolu boş olamaz.")
    input_path = Path(args.input).expanduser()
    if not input_path.exists():
        raise CliError(f"Girdi dosyası bulunamadı: {input_path}")
    if not input_path.is_file():
        raise CliError(f"Girdi yolu bir dosya değil: {input_path}")
    if not os.access(input_path, os.R_OK):
        raise CliError(f"Girdi dosyası okunamıyor: {input_path}")

    if not args.out_dir or not args.out_dir.strip():
        raise CliError("--out-dir yolu boş olamaz.")
    out_dir = Path(args.out_dir).expanduser()
    if out_dir.exists() and not out_dir.is_dir():
        raise CliError(f"--out-dir mevcut ancak bir dizin değil: {out_dir}")

    manifest_path: Optional[Path] = None
    if args.manifest is not None:
        if not args.manifest.strip():
            raise CliError("--manifest yolu boş olamaz.")
        manifest_path = Path(args.manifest).expanduser()
        if manifest_path.exists() and manifest_path.is_dir():
            raise CliError(f"--manifest yolu bir dizin olamaz: {manifest_path}")

    return input_path, out_dir, manifest_path, noise


def require_binary(name: str) -> str:
    resolved = shutil.which(name)
    if not resolved:
        raise CliError(
            f"Gerekli '{name}' komutu PATH üzerinde bulunamadı. "
            "Lütfen ffmpeg paketini (ffmpeg ve ffprobe) kurun."
        )
    return resolved


def run_command(cmd: list[str], context: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        raise CliError(f"{context} çalıştırılamadı: {exc}") from exc


def format_ffmpeg_float(value: float) -> str:
    if value >= 1e-6:
        text = f"{value:.6f}".rstrip("0").rstrip(".")
        return text or "0"
    return f"{value:.12g}"


def probe_duration(ffprobe_bin: str, input_path: Path) -> float:
    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(input_path),
    ]
    proc = run_command(cmd, "ffprobe")
    if proc.returncode != 0:
        detail = proc.stderr.strip() or proc.stdout.strip() or "bilinmeyen hata"
        raise CliError(f"ffprobe girdi dosyasını okuyamadı: {detail}")

    try:
        info = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise CliError(f"ffprobe çıktısı JSON olarak ayrıştırılamadı: {exc}") from exc

    streams = info.get("streams") or []
    audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
    if not audio_streams:
        raise CliError(f"Girdi dosyasında ses akışı bulunamadı: {input_path}")

    raw_candidates = [
        (info.get("format") or {}).get("duration"),
        audio_streams[0].get("duration"),
    ]
    duration: Optional[float] = None
    for raw in raw_candidates:
        if raw is None or str(raw).strip().upper() == "N/A":
            continue
        try:
            parsed = float(raw)
        except (TypeError, ValueError):
            continue
        if math.isfinite(parsed) and parsed > 0.0:
            duration = parsed
            break

    if duration is None:
        raise CliError(f"Girdi dosyasının geçerli süresi ffprobe ile ölçülemedi: {input_path}")

    return duration


def detect_silence_midpoints(
    ffmpeg_bin: str,
    input_path: Path,
    duration: float,
    noise: str,
    min_silence: float,
) -> list[float]:
    min_silence_str = format_ffmpeg_float(min_silence)
    audio_filter = f"asetpts=PTS-STARTPTS,silencedetect=noise={noise}:d={min_silence_str}"
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-nostdin",
        "-i",
        str(input_path),
        "-vn",
        "-sn",
        "-dn",
        "-map",
        "0:a:0",
        "-af",
        audio_filter,
        "-f",
        "null",
        "-",
    ]
    proc = run_command(cmd, "ffmpeg silencedetect")
    if proc.returncode != 0:
        detail = proc.stderr.strip() or "bilinmeyen hata"
        raise CliError(f"ffmpeg silencedetect başarısız oldu: {detail}")

    midpoints: list[float] = []
    open_start: Optional[float] = None

    def record_interval(raw_start: float, raw_end: float) -> None:
        if not (math.isfinite(raw_start) and math.isfinite(raw_end)):
            return
        start = max(0.0, raw_start)
        end = min(duration, raw_end)
        if end - start >= min_silence - EPS:
            mid = (start + end) / 2.0
            if EPS < mid < duration - EPS:
                midpoints.append(mid)

    for line in proc.stderr.splitlines():
        end_match = _SILENCE_END_RE.search(line)
        if end_match:
            end_val = float(end_match.group(1))
            if open_start is not None:
                start_val = open_start
                open_start = None
            elif end_match.group(2) is not None:
                dur_val = float(end_match.group(2))
                start_val = end_val - dur_val
            else:
                start_val = 0.0
            record_interval(start_val, end_val)
            continue

        start_match = _SILENCE_START_RE.search(line)
        if start_match:
            open_start = float(start_match.group(1))

    if open_start is not None:
        record_interval(open_start, duration)

    deduped: list[float] = []
    for mid in sorted(midpoints):
        if not deduped or mid - deduped[-1] > EPS:
            deduped.append(mid)
    return deduped


def plan_chunks(
    duration: float,
    midpoints: list[float],
    target: float,
    min_sec: float,
    max_sec: float,
) -> list[dict[str, Any]]:
    mids = sorted(m for m in midpoints if EPS < m < duration - EPS)
    raw_chunks: list[dict[str, Any]] = []
    pos = 0.0

    while pos < duration - EPS:
        remaining = duration - pos
        if remaining <= max_sec + EPS:
            raw_chunks.append({"start": pos, "end": duration, "cut_on_silence": False})
            break

        win_min = pos + min_sec
        win_max = pos + max_sec
        target_pos = pos + target
        candidates = [m for m in mids if win_min - EPS <= m <= win_max + EPS]

        if candidates:
            chosen = candidates[0]
            best_dist = abs(chosen - target_pos)
            for mid in candidates[1:]:
                dist = abs(mid - target_pos)
                if dist < best_dist - EPS:
                    chosen = mid
                    best_dist = dist
            cut_on_silence = True
        else:
            chosen = win_max
            cut_on_silence = False

        raw_chunks.append({"start": pos, "end": chosen, "cut_on_silence": cut_on_silence})
        pos = chosen

    if not raw_chunks:
        raw_chunks.append({"start": 0.0, "end": duration, "cut_on_silence": False})

    if len(raw_chunks) >= 2:
        prev_chunk = raw_chunks[-2]
        last_chunk = raw_chunks[-1]
        last_dur = last_chunk["end"] - last_chunk["start"]
        combined_dur = last_chunk["end"] - prev_chunk["start"]
        if last_dur < SHORT_TAIL_SEC - EPS and combined_dur <= max_sec + MERGE_ALLOWANCE_SEC + EPS:
            raw_chunks[-2] = {
                "start": prev_chunk["start"],
                "end": last_chunk["end"],
                "cut_on_silence": last_chunk["cut_on_silence"],
            }
            raw_chunks.pop()

    chunks: list[dict[str, Any]] = []
    for index, chunk in enumerate(raw_chunks):
        start = chunk["start"]
        end = chunk["end"]
        chunks.append(
            {
                "index": index,
                "file": f"chunk_{index:03d}.mp3",
                "start": start,
                "end": end,
                "duration": end - start,
                "cut_on_silence": bool(chunk["cut_on_silence"]),
            }
        )
    return chunks


def export_chunks(
    ffmpeg_bin: str,
    input_path: Path,
    out_dir: Path,
    chunks: list[dict[str, Any]],
) -> None:
    last_index = len(chunks) - 1
    for chunk in chunks:
        output_path = out_dir / chunk["file"]
        start = chunk["start"]
        chunk_dur = chunk["duration"]
        is_last = chunk["index"] == last_index

        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
        ]
        if start > 0.0:
            cmd.extend(["-ss", f"{start:.6f}"])
        cmd.extend(["-i", str(input_path)])
        if not is_last:
            cmd.extend(["-t", f"{chunk_dur:.6f}"])
        cmd.extend(
            [
                "-vn",
                "-sn",
                "-dn",
                "-map",
                "0:a:0",
                "-c:a",
                "libmp3lame",
                "-q:a",
                "2",
                "-f",
                "mp3",
                str(output_path),
            ]
        )

        proc = run_command(cmd, f"ffmpeg ({chunk['file']})")
        if proc.returncode != 0:
            try:
                if output_path.exists():
                    output_path.unlink()
            except OSError:
                pass
            detail = proc.stderr.strip() or "bilinmeyen hata"
            raise CliError(f"Parça oluşturulamadı ({chunk['file']}): {detail}")


def write_manifest(
    manifest_path: Path,
    input_path: Path,
    duration: float,
    chunks: list[dict[str, Any]],
) -> None:
    payload = {
        "input": str(input_path.resolve()),
        "duration": duration,
        "chunks": chunks,
    }
    try:
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        with manifest_path.open("w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
    except OSError as exc:
        raise CliError(f"Manifest dosyası yazılamadı ({manifest_path}): {exc}") from exc


def main(argv: Optional[list[str]] = None) -> int:
    try:
        parser = build_parser()
        raw_argv = sys.argv[1:] if argv is None else argv
        args = parser.parse_args(normalize_argv(raw_argv))
        input_path, out_dir, manifest_path, noise = validate_args(args)

        ffmpeg_bin = require_binary("ffmpeg")
        ffprobe_bin = require_binary("ffprobe")

        try:
            out_dir.mkdir(parents=True, exist_ok=True)
            if manifest_path is not None:
                manifest_path.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise CliError(f"Çıktı dizini oluşturulamadı: {exc}") from exc

        duration = probe_duration(ffprobe_bin, input_path)
        midpoints = detect_silence_midpoints(
            ffmpeg_bin=ffmpeg_bin,
            input_path=input_path,
            duration=duration,
            noise=noise,
            min_silence=args.min_silence,
        )
        chunks = plan_chunks(
            duration=duration,
            midpoints=midpoints,
            target=args.target,
            min_sec=args.min_sec,
            max_sec=args.max_sec,
        )
        export_chunks(
            ffmpeg_bin=ffmpeg_bin,
            input_path=input_path,
            out_dir=out_dir,
            chunks=chunks,
        )
        if manifest_path is not None:
            write_manifest(
                manifest_path=manifest_path,
                input_path=input_path,
                duration=duration,
                chunks=chunks,
            )
        return 0
    except CliError as exc:
        print(f"Hata: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("İşlem kullanıcı tarafından iptal edildi.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
