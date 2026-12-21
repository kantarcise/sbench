```python
#!/usr/bin/env python3
import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path


def eprint(*args):
    print(*args, file=sys.stderr)


def fail(message, code=1):
    eprint(f"Hata: {message}")
    raise SystemExit(code)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Sessizliklere göre ses dosyasını parçalara ayırır."
    )
    parser.add_argument("input", help="Girdi ses dosyası")
    parser.add_argument("--out-dir", required=True, help="Çıktı dizini")
    parser.add_argument("--target", type=float, default=12.0,
                        help="Hedef parça süresi (saniye) [varsayılan: 12]")
    parser.add_argument("--min-sec", type=float, default=8.0, dest="min_sec",
                        help="Minimum parça süresi (saniye) [varsayılan: 8]")
    parser.add_argument("--max-sec", type=float, default=16.0, dest="max_sec",
                        help="Maksimum parça süresi (saniye) [varsayılan: 16]")
    parser.add_argument("--noise", default="-32dB",
                        help="Sessizlik eşiği, örn. -32dB [varsayılan: -32dB]")
    parser.add_argument("--min-silence", type=float, default=0.25, dest="min_silence",
                        help="Minimum sessizlik süresi (saniye) [varsayılan: 0.25]")
    parser.add_argument("--manifest", default=None,
                        help="JSON manifest dosyası yolu")
    return parser.parse_args(argv)


def validate_args(args):
    if not Path(args.input).is_file():
        fail(f"Girdi dosyası bulunamadı veya dosya değil: {args.input}", 2)
    if not args.out_dir:
        fail("--out-dir boş olamaz.", 2)
    if not args.target > 0:
        fail("--target pozitif bir sayı olmalı.", 2)
    if not args.min_sec > 0:
        fail("--min-sec pozitif bir sayı olmalı.", 2)
    if not args.max_sec > 0:
        fail("--max-sec pozitif bir sayı olmalı.", 2)
    if not args.min_sec <= args.target <= args.max_sec:
        fail("--target, --min-sec ile --max-sec arasında olmalı.", 2)
    if not args.min_sec < args.max_sec:
        fail("--min-sec, --max-sec değerinden küçük olmalı.", 2)
    if not args.min_silence > 0:
        fail("--min-silence pozitif bir sayı olmalı.", 2)
    if not re.fullmatch(r"-?\d+(?:\.\d+)?dB", args.noise or ""):
        fail("--noise '-32dB' biçiminde olmalı.", 2)
    if not shutil.which("ffprobe"):
        fail("ffprobe bulunamadı. FFmpeg kurulu olduğundan emin olun.", 1)
    if not shutil.which("ffmpeg"):
        fail("ffmpeg bulunamadı. FFmpeg kurulu olduğundan emin olun.", 1)


def get_duration(input_path):
    try:
        result = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(input_path),
            ],
            capture_output=True, text=True, timeout=120,
        )
    except FileNotFoundError:
        fail("ffprobe bulunamadı.")
    except subprocess.TimeoutExpired:
        fail("ffprobe zaman aşımına uğradı.")
    if result.returncode != 0:
        fail(f"ffprobe ile süre alınamadı: {(result.stderr or '').strip()}")
    try:
        duration = float((result.stdout or "").strip().splitlines()[-1])
    except Exception:
        fail(f"ffprobe geçersiz süre döndürdü: {result.stdout!r}")
    if not duration > 0:
        fail("Girdi dosyasının süresi geçersiz (sıfır veya negatif).")
    return duration


def detect_silences(input_path, noise, min_silence, duration):
    filter_spec = f"silencedetect=noise={noise}:d={min_silence}"
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-nostdin", "-i", str(input_path),
                "-af", filter_spec, "-f", "null", "-",
            ],
            capture_output=True, text=True, timeout=3600,
        )
    except FileNotFoundError:
        fail("ffmpeg bulunamadı.")
    except subprocess.TimeoutExpired:
        fail("ffmpeg silencedetect zaman aşımına uğradı.")
    # ffmpeg -f null - genellikle 0 döndürür; çıktıyı yine de ayrıştır.
    silences = []
    pending_start = None
    start_re = re.compile(r"silence_start:\s*(-?\d+(?:\.\d+)?)")
    end_re = re.compile(r"silence_end:\s*(-?\d+(?:\.\d+)?)")
    for line in (result.stderr or "").splitlines():
        m_start = start_re.search(line)
        if m_start:
            pending_start = float(m_start.group(1))
            continue
        m_end = end_re.search(line)
        if m_end and pending_start is not None:
            silences.append((pending_start, float(m_end.group(1))))
            pending_start = None
    if pending_start is not None:
        silences.append((pending_start, duration))
    # Geçersiz aralığı temizle.
    cleaned = []
    for start, end in silences:
        if end > start and end > 0 and start < duration:
            cleaned.append((max(0.0, start), min(duration, end)))
    return cleaned


def plan_chunks(duration, silences, target, min_sec, max_sec):
    cuts = []
    cut_on_silence_flags = []  # cuts ile aynı uzunlukta
    current_start = 0.0
    eps = 1e-9
    while True:
        remaining = duration - current_start
        if remaining <= max_sec + eps:
            break
        ideal = current_start + target
        lo = current_start + min_sec
        hi = current_start + max_sec
        candidates = []
        for s_start, s_end in silences:
            mid = (s_start + s_end) / 2.0
            if lo - eps <= mid <= hi + eps and mid > current_start + eps and mid < duration - eps:
                candidates.append(mid)
        if candidates:
            # Hedefe en yakın; eşitlikte erken olanı.
            cut = min(candidates, key=lambda m: (abs(m - ideal), m))
            is_silence = True
        else:
            cut = hi
            is_silence = False
        if cut <= current_start + eps or cut >= duration - eps:
            # İlerlemeyi garanti et.
            cut = hi
            is_silence = False
            if cut <= current_start + eps:
                fail("Parça planlanamadı: ilerleme sağlanamadı.")
        cuts.append(cut)
        cut_on_silence_flags.append(is_silence)
        current_start = cut

    bounds = [0.0] + cuts + [duration]

    # Son parça 2.5 saniyeden kısaysa ve birleşince üst sınır + 3 saniyeyi
    # aşmıyorsa öncekiyle birleştir.
    if len(bounds) >= 3:  # en az iki parça
        last_duration = bounds[-1] - bounds[-2]
        if last_duration < 2.5 - eps:
            combined = bounds[-1] - bounds[-3]
            if combined <= max_sec + 3.0 + eps:
                # Son kesimi kaldır.
                bounds.pop(-2)
                cut_on_silence_flags.pop()
    # Birleştirme sonrası kesim bayrakları bounds kesimlerine denk gelir.
    return bounds, cut_on_silence_flags


def extract_chunk(input_path, output_path, start, end):
    chunk_duration = end - start
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-nostdin",
                "-ss", f"{start:.6f}",
                "-t", f"{chunk_duration:.6f}",
                "-i", str(input_path),
                "-vn", "-c:a", "libmp3lame", "-q:a", "2",
                str(output_path),
            ],
            capture_output=True, text=True, timeout=3600,
        )
    except FileNotFoundError:
        fail("ffmpeg bulunamadı.")
    except subprocess.TimeoutExpired:
        fail(f"ffmpeg zaman aşımına uğradı: {output_path}")
    if result.returncode != 0:
        fail(f"ffmpeg parça oluşturamadı ({output_path}): {(result.stderr or '').strip()}")
    if not Path(output_path).is_file() or Path(output_path).stat().st_size == 0:
        fail(f"Oluşturulan parça boş veya eksik: {output_path}")


def main(argv=None):
    args = parse_args(argv)
    validate_args(args)

    input_path = Path(args.input)
    out_dir = Path(args.out_dir)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        fail(f"Çıktı dizini oluşturulamadı: {exc}")

    duration = get_duration(input_path)
    silences = detect_silences(input_path, args.noise, args.min_silence, duration)
    bounds, cut_flags = plan_chunks(
        duration, silences, args.target, args.min_sec, args.max_sec
    )

    chunks = []
    for index in range(len(bounds) - 1):
        start = bounds[index]
        end = bounds[index + 1]
        chunk_duration = end - start
        file_name = f"chunk_{index:03d}.mp3"
        output_path = out_dir / file_name
        extract_chunk(input_path, output_path, start, end)
        # Son parçanın sonu kayıt sonudur; kesim sessizliğe denk sayılmaz.
        is_last = index == len(bounds) - 2
        chunks.append({
            "index": index,
            "file": file_name,
            "start": round(start, 3),
            "end": round(end, 3),
            "duration": round(chunk_duration, 3),
            "cut_on_silence": False if is_last else bool(cut_flags[index]),
        })

    if args.manifest:
        manifest_path = Path(args.manifest)
        try:
            if manifest_path.parent and str(manifest_path.parent) not in ("", "."):
                manifest_path.parent.mkdir(parents=True, exist_ok=True)
            with open(manifest_path, "w", encoding="utf-8") as fh:
                json.dump(
                    {"input": args.input, "duration": round(duration, 3), "chunks": chunks},
                    fh, ensure_ascii=False, indent=2,
                )
                fh.write("\n")
        except OSError as exc:
            fail(f"Manifest yazılamadı: {exc}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```
