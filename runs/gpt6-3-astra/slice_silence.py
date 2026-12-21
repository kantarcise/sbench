#!/usr/bin/env python3

import argparse
import json
import re
import shutil
import subprocess
import sys
from bisect import bisect_left, bisect_right
from decimal import Decimal, InvalidOperation
from pathlib import Path


ZERO = Decimal("0")
SHORT_TAIL = Decimal("2.5")
MERGE_ALLOWANCE = Decimal("3")

NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?"
SILENCE_EVENT = re.compile(
    rf"\bsilence_(start|end):\s*({NUMBER})"
)
NOISE_PATTERN = re.compile(rf"({NUMBER})(dB)?")


class SliceError(Exception):
    pass


def positive_decimal(value):
    try:
        number = Decimal(value)
    except (InvalidOperation, ValueError):
        raise argparse.ArgumentTypeError(
            f"Geçersiz sayı: {value}"
        ) from None

    if not number.is_finite() or number <= ZERO:
        raise argparse.ArgumentTypeError(
            f"Sonlu ve pozitif bir sayı gerekli: {value}"
        )

    return number


def noise_threshold(value):
    match = NOISE_PATTERN.fullmatch(value)

    if not match:
        raise argparse.ArgumentTypeError(
            "Geçersiz gürültü eşiği. Örnek: -32dB veya 0.025"
        )

    number = Decimal(match.group(1))
    unit = match.group(2)

    if not number.is_finite():
        raise argparse.ArgumentTypeError(
            "Gürültü eşiği sonlu olmalıdır."
        )

    if unit == "dB":
        if number > ZERO:
            raise argparse.ArgumentTypeError(
                "dB cinsinden gürültü eşiği 0'dan büyük olamaz."
            )
    elif not ZERO <= number <= 1:
        raise argparse.ArgumentTypeError(
            "Doğrusal gürültü eşiği 0 ile 1 arasında olmalıdır."
        )

    return value


def parse_args():
    parser = argparse.ArgumentParser(
        description="Ses kaydını sessizlik noktalarından MP3 parçalarına ayırır."
    )

    parser.add_argument("input", metavar="INPUT", type=Path)
    parser.add_argument(
        "--out-dir", required=True, metavar="DIR", type=Path
    )
    parser.add_argument(
        "--target", type=positive_decimal, default=Decimal("12")
    )
    parser.add_argument(
        "--min-sec", type=positive_decimal, default=Decimal("8")
    )
    parser.add_argument(
        "--max-sec", type=positive_decimal, default=Decimal("16")
    )
    parser.add_argument(
        "--noise", type=noise_threshold, default="-32dB"
    )
    parser.add_argument(
        "--min-silence",
        type=positive_decimal,
        default=Decimal("0.25"),
    )
    parser.add_argument("--manifest", metavar="PATH", type=Path)

    args = parser.parse_args()

    if not args.min_sec <= args.target <= args.max_sec:
        parser.error("--min-sec <= --target <= --max-sec olmalıdır.")

    return args


def seconds(value):
    return format(value, "f")


def run_command(command):
    try:
        result = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        raise SliceError(
            f"{command[0]} çalıştırılamadı: {exc}"
        ) from exc

    if result.returncode != 0:
        detail = result.stderr.strip() or "Bilinmeyen hata"
        raise SliceError(f"{command[0]} başarısız oldu: {detail}")

    return result


def probe_duration(input_path):
    result = run_command([
        "ffprobe",
        "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=duration:format=duration",
        "-of", "json",
        str(input_path),
    ])

    try:
        metadata = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise SliceError("ffprobe çıktısı okunamadı.") from exc

    streams = metadata.get("streams", [])

    if not streams:
        raise SliceError("Girdi dosyasında ses akışı bulunamadı.")

    for value in (
        streams[0].get("duration"),
        metadata.get("format", {}).get("duration"),
    ):
        try:
            duration = Decimal(str(value))
        except (InvalidOperation, ValueError):
            continue

        if duration.is_finite() and duration > ZERO:
            return duration

    raise SliceError("Ses kaydının süresi ölçülemedi.")


def detect_silences(input_path, duration, noise, min_silence):
    audio_filter = (
        "asetpts=PTS-STARTPTS,"
        f"silencedetect=noise={noise}:d={seconds(min_silence)}"
    )

    result = run_command([
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-loglevel", "info",
        "-i", str(input_path),
        "-map", "0:a:0",
        "-af", audio_filter,
        "-f", "null",
        "-",
    ])

    midpoints = []
    silence_start = None

    for match in SILENCE_EVENT.finditer(result.stderr):
        event = match.group(1)
        timestamp = Decimal(match.group(2))
        timestamp = max(ZERO, min(timestamp, duration))

        if event == "start":
            silence_start = timestamp
        elif silence_start is not None:
            if timestamp > silence_start:
                midpoints.append((silence_start + timestamp) / 2)
            silence_start = None

    if silence_start is not None and duration > silence_start:
        midpoints.append((silence_start + duration) / 2)

    return sorted(set(midpoints))


def choose_cut(midpoints, lower, upper, target):
    left = bisect_left(midpoints, lower)
    right = bisect_right(midpoints, upper)

    if left == right:
        return upper, False

    position = bisect_left(midpoints, target, left, right)
    candidates = []

    if position > left:
        candidates.append(midpoints[position - 1])

    if position < right:
        candidates.append(midpoints[position])

    cut = min(candidates, key=lambda point: (abs(point - target), point))
    return cut, True


def plan_chunks(duration, midpoints, target, min_sec, max_sec):
    chunks = []
    start = ZERO

    while duration - start > max_sec:
        end, cut_on_silence = choose_cut(
            midpoints,
            start + min_sec,
            start + max_sec,
            start + target,
        )

        if end <= start:
            raise SliceError("Kesim noktası ilerlemiyor.")

        chunks.append((start, end, cut_on_silence))
        start = end

    if (
        chunks
        and duration - start < SHORT_TAIL
        and duration - chunks[-1][0] <= max_sec + MERGE_ALLOWANCE
    ):
        previous_start, _, _ = chunks.pop()
        chunks.append((previous_start, duration, False))
    else:
        chunks.append((start, duration, False))

    return chunks


def export_chunk(input_path, output_path, start, end):
    audio_filter = (
        "asetpts=PTS-STARTPTS,"
        f"atrim=start={seconds(start)}:end={seconds(end)},"
        "asetpts=PTS-STARTPTS"
    )

    run_command([
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        "-i", str(input_path),
        "-map", "0:a:0",
        "-af", audio_filter,
        "-map_metadata", "-1",
        "-c:a", "libmp3lame",
        "-q:a", "2",
        str(output_path),
    ])

    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise SliceError(f"MP3 parçası oluşturulamadı: {output_path}")


def main():
    args = parse_args()

    for executable in ("ffmpeg", "ffprobe"):
        if shutil.which(executable) is None:
            raise SliceError(
                f"{executable} bulunamadı. FFmpeg kurulumunu ve PATH'i kontrol edin."
            )

    input_path = args.input.expanduser().resolve()
    out_dir = args.out_dir.expanduser().resolve()
    manifest_path = (
        args.manifest.expanduser().resolve()
        if args.manifest is not None
        else None
    )

    if not input_path.is_file():
        raise SliceError(f"Geçerli bir girdi dosyası bulunamadı: {input_path}")

    if out_dir.exists() and not out_dir.is_dir():
        raise SliceError(f"Çıktı yolu bir dizin değil: {out_dir}")

    if manifest_path is not None:
        if manifest_path == input_path:
            raise SliceError("Manifest girdi dosyasının üzerine yazılamaz.")

        if manifest_path.is_dir() or manifest_path == out_dir:
            raise SliceError("Manifest yolu bir dosya belirtmelidir.")

    duration = probe_duration(input_path)

    midpoints = detect_silences(
        input_path,
        duration,
        args.noise,
        args.min_silence,
    )

    chunks = plan_chunks(
        duration,
        midpoints,
        args.target,
        args.min_sec,
        args.max_sec,
    )

    output_paths = [
        out_dir / f"chunk_{index:03d}.mp3"
        for index in range(len(chunks))
    ]

    for output_path in output_paths:
        resolved = output_path.resolve()

        if resolved == input_path:
            raise SliceError("Bir çıktı dosyası girdi dosyasıyla çakışıyor.")

        if resolved == manifest_path:
            raise SliceError("Manifest yolu bir MP3 çıktısıyla çakışıyor.")

        if output_path.is_dir():
            raise SliceError(f"Çıktı yolu bir dizin: {output_path}")

    out_dir.mkdir(parents=True, exist_ok=True)

    if manifest_path is not None:
        manifest_path.parent.mkdir(parents=True, exist_ok=True)

    manifest = {
        "input": str(args.input),
        "duration": float(duration),
        "chunks": [],
    }

    for index, (start, end, cut_on_silence) in enumerate(chunks):
        output_path = output_paths[index]

        export_chunk(input_path, output_path, start, end)

        manifest["chunks"].append({
            "index": index,
            "file": output_path.name,
            "start": float(start),
            "end": float(end),
            "duration": float(end - start),
            "cut_on_silence": cut_on_silence,
        })

    if manifest_path is not None:
        with manifest_path.open("w", encoding="utf-8") as handle:
            json.dump(
                manifest,
                handle,
                ensure_ascii=False,
                indent=2,
                allow_nan=False,
            )
            handle.write("\n")


if __name__ == "__main__":
    try:
        main()
    except (SliceError, OSError, ArithmeticError, ValueError) as exc:
        print(f"Hata: {exc}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("İşlem iptal edildi.", file=sys.stderr)
        sys.exit(130)
