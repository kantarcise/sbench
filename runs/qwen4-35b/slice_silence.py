#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
slice_silence.py — Bir ses kaydını, sessizlik orta noktalarından hedefe en
yakın kesimlerle uygun uzunlukta parçalara böler.

Kullanım:
    python3 slice_silence.py INPUT --out-dir DIR [--target 12]
        [--min-sec 8] [--max-sec 16] [--noise=-32dB]
        [--min-silence 0.25] [--manifest PATH]

Gereksinimler: Python 3 standart kütüphanesi, ffmpeg, ffprobe.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

EPS = 1e-6
LAST_CHUNK_MIN_SEC = 2.5   # son parça bu sürenin altındaysa birleştirilir
MERGE_SLACK_SEC = 3.0      # birleştirmede üst sınırın üzerine izin verilen fazlalık


def fail(message):
    """Açıklayıcı hata ile sıfırdan farklı çıkış koduyla sonlandırır."""
    print("hata: %s" % message, file=sys.stderr)
    sys.exit(1)


def require_tool(name):
    if shutil.which(name) is None:
        fail("'%s' bulunamadı; ffmpeg ve ffprobe kurulu ve PATH içinde olmalı." % name)


def parse_noise(text):
    """'-32dB' veya '-32' biçimini dB değerine çevirir."""
    token = text.strip().lower()
    if token.endswith("db"):
        token = token[:-2]
    try:
        value = float(token)
    except ValueError:
        fail("geçersiz gürültü eşiği: %r (örnek: -32dB)" % text)
    if value >= 0:
        fail("gürültü eşiği negatif bir dB değeri olmalı (örnek: -32dB), alınan: %s" % text)
    return value


def probe_duration(path):
    """Toplam süreyi ffprobe ile saniye cinsinden ölçer."""
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        fail("ffprobe süresi okuyamadı (%s): %s" % (path, proc.stderr.strip()))
    raw = proc.stdout.strip()
    try:
        duration = float(raw)
    except ValueError:
        fail("ffprobe geçerli bir süre döndürmedi (%s): %r" % (path, raw))
    if duration <= 0:
        fail("girdi dosyasının süresi ölçülemedi veya sıfır: %s" % path)
    return duration


def detect_silences(path, noise_db, min_silence, duration):
    """ffmpeg silencedetect ile (başlangıç, bitiş) sessizlik aralıklarını toplar."""
    cmd = [
        "ffmpeg", "-hide_banner", "-nostats",
        "-i", path,
        "-af", "silencedetect=noise=%.6fdB:d=%.6f" % (noise_db, min_silence),
        "-f", "null", "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        fail("ffmpeg silencedetect çalıştırılamadı: %s" % proc.stderr.strip())

    silences = []
    pending_start = None
    for line in proc.stderr.splitlines():
        m = re.search(r"silence_start:\s*(\S+)", line)
        if m:
            pending_start = 0.0 if m.group(1) == "-inf" else float(m.group(1))
            continue
        m = re.search(r"silence_end:\s*(\S+)", line)
        if m and pending_start is not None:
            token = m.group(1)
            end = duration if token in ("inf", "+inf") else float(token)
            end = min(end, duration)
            if end > pending_start:
                silences.append((pending_start, end))
            pending_start = None
    return silences


def plan_chunks(duration, silences, target, min_sec, max_sec):
    """
    Kesim planı üretir: [(başlangıç, bitiş, cut_on_silence), ...]

    - Kalan süre üst sınıra denk/daha küçükse son parçayı bitir.
    - Uygun sessizlik orta noktaları [cur+min, cur+max] aralığında aranır;
      hedefe en yakın seçilir, eşitlikte erken olan korunur.
    - Uygun sessizlik yoksa üst sınırdan kesilir.
    """
    chunks = []
    cur = 0.0
    while duration - cur > EPS:
        remaining = duration - cur
        if remaining <= max_sec + EPS:
            # Kalan süre üst sınır içinde: kaydı bitir.
            chunks.append((cur, duration, False))
            break

        lo = cur + min_sec
        hi = cur + max_sec
        target_point = cur + target
        best_dist = None
        best_mid = None
        for start, end in silences:
            mid = (start + end) / 2.0
            if mid < lo - EPS or mid > hi + EPS:
                continue
            dist = abs(mid - target_point)
            # Kesin eşitlikte (ve sayısal tolerans içinde) erken olan kazanır:
            if best_dist is None or dist < best_dist - EPS:
                best_dist = dist
                best_mid = mid

        if best_mid is not None:
            cut = min(max(best_mid, lo), hi)
            chunks.append((cur, cut, True))
        else:
            chunks.append((cur, cur + max_sec, False))
        cur = chunks[-1][1]

    # Son parça kuralı: çok kısaysa ve birleşik süre üst sınır + 3 sn'yi
    # aşmıyorsa önceki parçayla birleştir.
    if len(chunks) >= 2:
        prev_start, prev_end, _ = chunks[-2]
        last_start, last_end, _ = chunks[-1]
        if (last_end - last_start) < LAST_CHUNK_MIN_SEC - EPS and \
                (last_end - prev_start) <= max_sec + MERGE_SLACK_SEC + EPS:
            chunks[-2:] = [(prev_start, last_end, False)]

    return chunks


def extract_chunk(input_path, output_path, start, end):
    """[start, end) aralığını yeniden kodlayarak mp3 parçası üretir."""
    cmd = [
        "ffmpeg", "-v", "error", "-y",
        "-i", input_path,
        "-ss", "%.6f" % start,
        "-to", "%.6f" % end,
        "-c:a", "libmp3lame", "-q:a", "2",
        output_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not os.path.isfile(output_path):
        fail("parça üretilemedi (%.3f-%.3f sn): %s"
             % (start, end, proc.stderr.strip()))


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="slice_silence.py",
        description="Ses kaydını sessizlik orta noktalarından parçalara böler.",
    )
    parser.add_argument("input", help="girdi ses dosyası")
    parser.add_argument("--out-dir", required=True, help="çıktı dizini")
    parser.add_argument("--target", type=float, default=12.0,
                        help="hedef parça süresi, saniye (varsayılan: 12)")
    parser.add_argument("--min-sec", type=float, default=8.0,
                        help="en kısa parça süresi, saniye (varsayılan: 8)")
    parser.add_argument("--max-sec", type=float, default=16.0,
                        help="en uzun parça süresi, saniye (varsayılan: 16)")
    parser.add_argument("--noise", default="-32dB",
                        help="sessizlik eşiği, ör. -32dB (varsayılan: -32dB)")
    parser.add_argument("--min-silence", type=float, default=0.25,
                        help="en kısa sessizlik süresi, saniye (varsayılan: 0.25)")
    parser.add_argument("--manifest", default=None,
                        help="JSON manifest dosya yolu (isteğe bağlı)")
    args = parser.parse_args(argv)

    if not os.path.isfile(args.input):
        fail("girdi dosyası bulunamadı: %s" % args.input)
    for name, value in (("--target", args.target),
                        ("--min-sec", args.min_sec),
                        ("--max-sec", args.max_sec),
                        ("--min-silence", args.min_silence)):
        if value <= 0:
            fail("%s değeri pozitif olmalı, alınan: %s" % (name, value))
    if args.min_sec > args.max_sec:
        fail("--min-sec (%.3f) değeri --max-sec (%.3f) değerinden büyük olamaz"
             % (args.min_sec, args.max_sec))
    if args.min_silence >= args.max_sec:
        fail("--min-silence (%.3f) değeri --max-sec (%.3f) değerinden küçük olmalı"
             % (args.min_silence, args.max_sec))
    noise_db = parse_noise(args.noise)

    return args, noise_db


def main(argv=None):
    args, noise_db = parse_args(argv)
    require_tool("ffmpeg")
    require_tool("ffprobe")

    duration = probe_duration(args.input)
    silences = detect_silences(args.input, noise_db, args.min_silence, duration)
    chunks = plan_chunks(duration, silences,
                         args.target, args.min_sec, args.max_sec)

    try:
        os.makedirs(args.out_dir, exist_ok=True)
    except OSError as exc:
        fail("çıktı dizini oluşturulamadı (%s): %s" % (args.out_dir, exc))

    manifest_chunks = []
    for index, (start, end, on_silence) in enumerate(chunks):
        file_name = "chunk_%03d.mp3" % index
        output_path = os.path.join(args.out_dir, file_name)
        extract_chunk(args.input, output_path, start, end)
        manifest_chunks.append({
            "index": index,
            "file": file_name,
            "start": round(start, 3),
            "end": round(end, 3),
            "duration": round(end - start, 3),
            "cut_on_silence": on_silence,
        })
        print("üretildi: %s (%.3f - %.3f sn, %s)"
              % (output_path, start, end,
                 "sessizlikte" if on_silence else "üst sınırda/kayıt sonu"))

    if args.manifest:
        manifest = {
            "input": os.path.abspath(args.input),
            "duration": round(duration, 3),
            "chunks": manifest_chunks,
        }
        manifest_dir = os.path.dirname(os.path.abspath(args.manifest))
        try:
            if manifest_dir:
                os.makedirs(manifest_dir, exist_ok=True)
            with open(args.manifest, "w", encoding="utf-8") as handle:
                json.dump(manifest, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
        except OSError as exc:
            fail("manifest yazılamadı (%s): %s" % (args.manifest, exc))
        print("manifest: %s" % args.manifest)

    print("tamamlandı: %d parça, toplam %.3f sn" % (len(chunks), duration))


if __name__ == "__main__":
    main()
