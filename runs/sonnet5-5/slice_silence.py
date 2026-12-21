#!/usr/bin/env python3
"""Sesi sessizlik noktalarından ~hedef süreli MP3 parçalarına böler.

Kullanım:
  python3 slice_silence.py INPUT --out-dir DIR [--target 12] [--min-sec 8]
      [--max-sec 16] [--noise=-32dB] [--min-silence 0.25] [--manifest PATH]
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys

MIN_TAIL_SEC = 2.5
TAIL_MERGE_SLACK = 3.0


def fail(msg):
    print(f"hata: {msg}", file=sys.stderr)
    sys.exit(1)


def parse_args():
    p = argparse.ArgumentParser(
        description="Sesi sessizlik noktalarından kabaca eşit uzunlukta MP3 parçalarına böler."
    )
    p.add_argument("input", help="Girdi ses/video dosyası")
    p.add_argument("--out-dir", required=True, help="Parçaların yazılacağı klasör")
    p.add_argument("--target", type=float, default=12.0, help="Hedef parça süresi (sn)")
    p.add_argument("--min-sec", type=float, default=8.0, help="Asgari parça süresi (sn)")
    p.add_argument("--max-sec", type=float, default=16.0, help="Azami parça süresi (sn)")
    p.add_argument("--noise", default="-32dB", help="silencedetect gürültü eşiği (örn. --noise=-32dB)")
    p.add_argument("--min-silence", type=float, default=0.25, help="Asgari sessizlik süresi (sn)")
    p.add_argument("--manifest", default=None, help="JSON manifest yolu")
    return p.parse_args()


def validate(args):
    if not os.path.exists(args.input):
        fail(f"girdi dosyası bulunamadı: {args.input}")
    if not os.path.isfile(args.input):
        fail(f"girdi bir dosya değil: {args.input}")
    if not os.access(args.input, os.R_OK):
        fail(f"girdi dosyası okunamıyor: {args.input}")
    for name in ("target", "min_sec", "max_sec", "min_silence"):
        v = getattr(args, name)
        if not math.isfinite(v) or v <= 0:
            fail(f"--{name.replace('_', '-')} sonlu ve sıfırdan büyük olmalı (verilen: {v})")
    if args.min_sec > args.max_sec:
        fail("--min-sec, --max-sec değerinden büyük olamaz")
    if not (args.min_sec <= args.target <= args.max_sec):
        fail("--target, --min-sec ile --max-sec arasında olmalı")
    if not re.fullmatch(r"-?\d+(\.\d+)?(dB)?", args.noise.strip()):
        fail(f"geçersiz --noise değeri: {args.noise!r} (örnek: -32dB)")
    for tool in ("ffmpeg", "ffprobe"):
        if shutil.which(tool) is None:
            fail(f"{tool} bulunamadı; lütfen ffmpeg kurun")
    if args.manifest and os.path.isdir(args.manifest):
        fail(f"--manifest bir klasör olamaz: {args.manifest}")


def probe_duration(path):
    cmd = [
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"ffprobe girdiyi okuyamadı: {r.stderr.strip() or 'bilinmeyen hata'}")
    try:
        d = float(r.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        fail("girdi süresi ffprobe ile belirlenemedi")
    if not math.isfinite(d) or d <= 0:
        fail("girdi süresi geçersiz veya sıfır")
    return d


def detect_silence_midpoints(path, noise, min_silence, duration):
    cmd = [
        "ffmpeg", "-hide_banner", "-nostats", "-i", path, "-vn",
        "-af", f"silencedetect=noise={noise.strip()}:d={min_silence}",
        "-f", "null", "-",
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"silencedetect çalıştırılamadı: {r.stderr.strip().splitlines()[-1] if r.stderr.strip() else 'bilinmeyen hata'}")
    num = r"(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)"
    start_re = re.compile(r"silence_start:\s*" + num)
    end_re = re.compile(r"silence_end:\s*" + num)
    mids = []
    pending = None
    for line in r.stderr.splitlines():
        m = start_re.search(line)
        if m:
            pending = max(0.0, float(m.group(1)))
            continue
        m = end_re.search(line)
        if m and pending is not None:
            end = min(duration, float(m.group(1)))
            mids.append(round((pending + end) / 2.0, 3))
            pending = None
    if pending is not None:  # dosya sonuna kadar süren sessizlik
        mids.append(round((pending + duration) / 2.0, 3))
    return sorted(set(mids))


def plan_chunks(duration, mids, target, min_sec, max_sec):
    duration = round(duration, 3)
    chunks = []
    pos = 0.0
    while True:
        remaining = duration - pos
        if remaining <= max_sec + 1e-9:
            chunks.append({"start": pos, "end": duration, "cut_on_silence": False})
            break
        lo, hi = pos + min_sec, pos + max_sec
        goal = pos + target
        cands = [m for m in mids if lo - 1e-9 <= m <= hi + 1e-9 and m > pos]
        if cands:
            cut = min(cands, key=lambda m: (abs(m - goal), m))  # eşitlikte erken olan
            on_silence = True
        else:
            cut = round(pos + max_sec, 3)
            on_silence = False
        chunks.append({"start": pos, "end": cut, "cut_on_silence": on_silence})
        pos = cut

    # Kısa kuyruğu öncekiyle birleştir
    if len(chunks) >= 2:
        last, prev = chunks[-1], chunks[-2]
        last_dur = last["end"] - last["start"]
        merged_dur = last["end"] - prev["start"]
        if last_dur < MIN_TAIL_SEC and merged_dur <= max_sec + TAIL_MERGE_SLACK + 1e-9:
            prev["end"] = last["end"]
            prev["cut_on_silence"] = False
            chunks.pop()
    return chunks


def export_chunk(src, dst, start, end):
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-i", src, "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
        "-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2", dst,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"{os.path.basename(dst)} üretilemedi: {r.stderr.strip() or 'bilinmeyen hata'}")


def main():
    args = parse_args()
    validate(args)
    duration = probe_duration(args.input)
    mids = detect_silence_midpoints(args.input, args.noise, args.min_silence, duration)
    plan = plan_chunks(duration, mids, args.target, args.min_sec, args.max_sec)

    try:
        os.makedirs(args.out_dir, exist_ok=True)
    except OSError as e:
        fail(f"çıktı klasörü oluşturulamadı: {e}")

    out = []
    for i, c in enumerate(plan):
        name = f"chunk_{i:03d}.mp3"
        export_chunk(args.input, os.path.join(args.out_dir, name), c["start"], c["end"])
        out.append({
            "index": i,
            "file": name,
            "start": round(c["start"], 3),
            "end": round(c["end"], 3),
            "duration": round(c["end"] - c["start"], 3),
            "cut_on_silence": bool(c["cut_on_silence"]),
        })

    if args.manifest:
        try:
            parent = os.path.dirname(os.path.abspath(args.manifest))
            os.makedirs(parent, exist_ok=True)
            with open(args.manifest, "w", encoding="utf-8") as f:
                json.dump(
                    {"input": args.input, "duration": round(duration, 3), "chunks": out},
                    f, ensure_ascii=False, indent=2,
                )
                f.write("\n")
        except OSError as e:
            fail(f"manifest yazılamadı: {e}")

    print(f"{len(out)} parça üretildi: {args.out_dir}")


if __name__ == "__main__":
    main()
