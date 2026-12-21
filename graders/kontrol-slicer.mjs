import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const inputArg = process.argv[2];
if (!inputArg) {
  console.error("Kullanım: node graders/kontrol-slicer.mjs <slice_silence.py yolu>");
  process.exit(2);
}

const rawCode = fs.readFileSync(inputArg, "utf8");
const fence = rawCode.match(/```(?:python|py)?\s*\n([\s\S]*?)```/i);
const pyCode = (fence ? fence[1] : rawCode).replace(/^\uFEFF/, "");

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "sezai-slicer-eval-"));
const sandboxDir = path.join(rootTmp, "sandbox");
fs.mkdirSync(sandboxDir);
const scriptCopy = path.join(sandboxDir, "slice_silence.py");
fs.writeFileSync(scriptCopy, pyCode, "utf8");

const synthMp3 = (outFile, segments) => {
  const parts = [];
  const labels = [];
  segments.forEach((seg, idx) => {
    const lbl = `[s${idx}]`;
    labels.push(lbl);
    if (seg.type === "tone") {
      parts.push(`sine=f=${seg.freq}:d=${seg.dur}${lbl}`);
    } else {
      parts.push(`anullsrc=r=44100:cl=mono,atrim=duration=${seg.dur}${lbl}`);
    }
  });
  const filter = `${parts.join(";")};${labels.join("")}concat=n=${segments.length}:v=0:a=1[out]`;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  execFileSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-filter_complex", filter, "-map", "[out]", "-c:a", "libmp3lame", "-b:a", "128k", outFile],
    { stdio: "pipe" }
  );
};

const probeDur = (f) =>
  parseFloat(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", f],
      { encoding: "utf8" }
    ).trim()
  );

const probeMeanVolume = (f) => {
  const out = execFileSync("ffmpeg", ["-hide_banner", "-i", f, "-af", "volumedetect", "-f", "null", "-"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // volumedetect writes to stderr; capture via python or redirect:
  return out;
};

const meanDb = (f) => {
  const res = execFileSync(
    "python3",
    [
      "-c",
      "import subprocess,re,sys; p=subprocess.run(['ffmpeg','-hide_banner','-i',sys.argv[1],'-af','volumedetect','-f','null','-'],capture_output=True,text=True); m=re.search(r'mean_volume:\\s*(-?[\\d.]+)\\s*dB',p.stderr); print(m.group(1) if m else '-91.0')",
      f,
    ],
    { encoding: "utf8" }
  ).trim();
  return parseFloat(res);
};

const runSlicer = (cliArgs) => {
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin",
    HOME: sandboxDir,
    TMPDIR: sandboxDir,
    LC_ALL: "C.UTF-8",
  };
  return execFileSync("python3", [scriptCopy, ...cliArgs], {
    cwd: sandboxDir,
    env,
    encoding: "utf8",
    timeout: 25000,
    stdio: ["ignore", "pipe", "pipe"],
  });
};

const validateManifestCommon = (manifest, totalDur, outDir, { maxAllowed, checkAudio = true }) => {
  if (typeof manifest !== "object" || !manifest) throw new Error("Manifest JSON nesnesi değil");
  if (typeof manifest.input !== "string" || typeof manifest.duration !== "number" || !Array.isArray(manifest.chunks)) {
    throw new Error("Manifest üst alanları eksik (input/duration/chunks)");
  }
  const chunks = manifest.chunks;
  if (chunks.length === 0) throw new Error("chunks boş");
  if (Math.abs(chunks[0].start) > 0.001) throw new Error(`İlk parça 0'dan başlamıyor: ${chunks[0].start}`);
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    for (const k of ["index", "file", "start", "end", "duration", "cut_on_silence"]) {
      if (!(k in c)) throw new Error(`Parça #${i} eksik alan: ${k}`);
    }
    if (c.index !== i) throw new Error(`Parça #${i} index hatalı: ${c.index}`);
    if (typeof c.cut_on_silence !== "boolean") throw new Error(`Parça #${i} cut_on_silence boolean değil`);
    if (Math.abs(c.end - c.start - c.duration) > 0.01) throw new Error(`Parça #${i} duration != end - start`);
    if (c.duration <= 0) throw new Error(`Parça #${i} süresi <= 0`);
    if (i > 0 && Math.abs(c.start - chunks[i - 1].end) > 0.001) {
      throw new Error(`Aralık sürekliliği bozuk: chunk ${i - 1}.end=${chunks[i - 1].end} != chunk ${i}.start=${c.start}`);
    }
    if (maxAllowed !== null && c.duration > maxAllowed + 0.05) {
      throw new Error(`Parça #${i} üst sınırı aştı: ${c.duration.toFixed(2)}s > ${maxAllowed}s`);
    }
    const fpath = path.join(outDir, path.basename(c.file));
    if (!fs.existsSync(fpath)) throw new Error(`Çıktı dosyası yok: ${fpath}`);
    const actual = probeDur(fpath);
    if (Math.abs(actual - c.duration) > 0.35) {
      throw new Error(`MP3 süresi manifest ile uyuşmuyor (${c.file}: ffprobe=${actual.toFixed(2)}s vs manifest=${c.duration.toFixed(2)}s)`);
    }
    if (checkAudio) {
      const db = meanDb(fpath);
      if (db < -45) throw new Error(`Çıktı MP3 sessiz/boş görünüyor (${c.file}: ${db} dB)`);
    }
  }
  if (Math.abs(chunks[chunks.length - 1].end - totalDur) > 0.15) {
    throw new Error(`Son parça toplam süreye ulaşmıyor: ${chunks[chunks.length - 1].end} vs ${totalDur}`);
  }
};

let passed = 0;
const totalCases = 6;
const testCase = (name, fn) => {
  try {
    const detail = fn();
    passed++;
    console.log(`GEÇTİ  — ${name}${detail ? ` (${detail})` : ""}`);
  } catch (err) {
    console.log(`KALDI  — ${name}\n         ${err.message.replace(/\n/g, " ")}`);
  }
};

try {
  // CASE 1: Competing pauses + exact tie-breaking (earlier wins!) + closer-to-target
  testCase("1. Çekişen sessizlikler & eşitlikte erken seçim", () => {
    const mp3 = path.join(rootTmp, "c1.mp3");
    const out = path.join(rootTmp, "out1");
    const man = path.join(rootTmp, "m1.json");
    // Pauses centered at 10.5s (|10.5-12|=1.5) and 13.5s (|13.5-12|=1.5) -> tie -> MUST pick 10.5s!
    // Next window from 10.5s: target=22.5s; pauses at 19.5s (dist 3.0) and 22.3s (dist 0.2) -> MUST pick 22.3s!
    synthMp3(mp3, [
      { type: "tone", freq: 440, dur: 10.1 },
      { type: "silence", dur: 0.8 }, // 10.1..10.9 (mid 10.5)
      { type: "tone", freq: 480, dur: 2.2 },
      { type: "silence", dur: 0.8 }, // 13.1..13.9 (mid 13.5)
      { type: "tone", freq: 520, dur: 5.2 },
      { type: "silence", dur: 0.8 }, // 19.1..19.9 (mid 19.5)
      { type: "tone", freq: 460, dur: 2.0 },
      { type: "silence", dur: 0.8 }, // 21.9..22.7 (mid 22.3)
      { type: "tone", freq: 420, dur: 7.3 }, // ends ~30.0s
    ]);
    const dur = probeDur(mp3);
    runSlicer([mp3, "--out-dir", out, "--target", "12", "--min-sec", "8", "--max-sec", "16", "--noise=-32dB", "--min-silence", "0.25", "--manifest", man]);
    const m = JSON.parse(fs.readFileSync(man, "utf8"));
    validateManifestCommon(m, dur, out, { maxAllowed: 16 });
    const c0 = m.chunks[0], c1 = m.chunks[1];
    if (!(c0.end >= 10.05 && c0.end <= 10.95 && c0.cut_on_silence === true)) {
      throw new Error(`Eşitlikte erken sessizlik (10.5s) seçilmedi: c0.end=${c0.end}, sil=${c0.cut_on_silence}`);
    }
    if (!(c1.end >= 21.85 && c1.end <= 22.75 && c1.cut_on_silence === true)) {
      throw new Error(`Hedefe en yakın sessizlik (22.3s) seçilmedi: c1.end=${c1.end}, sil=${c1.cut_on_silence}`);
    }
    return `kesim1=${c0.end.toFixed(2)}s, kesim2=${c1.end.toFixed(2)}s`;
  });

  // CASE 2: Uninterrupted speech (no silence) -> strict cut at --max-sec with cut_on_silence=false
  testCase("2. Kesintisiz konuşma -> üst sınırda (16s) kesim & cut_on_silence=false", () => {
    const mp3 = path.join(rootTmp, "c2.mp3");
    const out = path.join(rootTmp, "out2");
    const man = path.join(rootTmp, "m2.json");
    synthMp3(mp3, [{ type: "tone", freq: 410, dur: 22.0 }]);
    const dur = probeDur(mp3);
    runSlicer([mp3, "--out-dir", out, "--target", "12", "--min-sec", "8", "--max-sec", "16", "--noise=-32dB", "--min-silence", "0.25", "--manifest", man]);
    const m = JSON.parse(fs.readFileSync(man, "utf8"));
    validateManifestCommon(m, dur, out, { maxAllowed: 16 });
    if (m.chunks.length !== 2) throw new Error(`2 parça bekleniyordu, ${m.chunks.length} çıktı`);
    if (Math.abs(m.chunks[0].end - 16.0) > 0.15 || m.chunks[0].cut_on_silence !== false) {
      throw new Error(`İlk kesim 16.0s ve cut_on_silence=false olmalı: end=${m.chunks[0].end}, sil=${m.chunks[0].cut_on_silence}`);
    }
    return `c0=0..${m.chunks[0].end.toFixed(2)}s (sil=false), c1=${m.chunks[1].start.toFixed(2)}..${m.chunks[1].end.toFixed(2)}s`;
  });

  // CASE 3: Mergeable short tail (< 2.5s, combined <= max + 3 = 19s) — tested separately from normal max-sec!
  testCase("3. Kısa kuyruk birleştirme istisnası (<2.5s & birleşik <= max+3)", () => {
    const mp3 = path.join(rootTmp, "c3.mp3");
    const out = path.join(rootTmp, "out3");
    const man = path.join(rootTmp, "m3.json");
    // Silence at 14.5s, then 1.8s tail -> total 16.7s (> 16 max, <= 19 max+3) -> must merge into 1 chunk!
    synthMp3(mp3, [
      { type: "tone", freq: 440, dur: 14.2 },
      { type: "silence", dur: 0.6 }, // 14.2..14.8 (mid 14.5)
      { type: "tone", freq: 500, dur: 1.9 }, // total ~16.7s (tail after 14.5 is 2.2s < 2.5s)
    ]);
    const dur = probeDur(mp3);
    runSlicer([mp3, "--out-dir", out, "--target", "12", "--min-sec", "8", "--max-sec", "16", "--noise=-32dB", "--min-silence", "0.25", "--manifest", man]);
    const m = JSON.parse(fs.readFileSync(man, "utf8"));
    validateManifestCommon(m, dur, out, { maxAllowed: 19 });
    if (m.chunks.length !== 1) {
      throw new Error(`Kısa kuyruk birleştirilip 1 parça olmalıydı, ${m.chunks.length} parça çıktı: ${JSON.stringify(m.chunks)}`);
    }
    return `1 birleşik parça (${m.chunks[0].duration.toFixed(2)}s <= 19s)`;
  });

  // CASE 4: Short input (< min-sec) -> single chunk cleanly
  testCase("4. Kısa girdi (< min-sec) tek parçada hatasız", () => {
    const mp3 = path.join(rootTmp, "c4.mp3");
    const out = path.join(rootTmp, "out4");
    const man = path.join(rootTmp, "m4.json");
    synthMp3(mp3, [{ type: "tone", freq: 440, dur: 5.0 }]);
    const dur = probeDur(mp3);
    runSlicer([mp3, "--out-dir", out, "--target", "12", "--min-sec", "8", "--max-sec", "16", "--noise=-32dB", "--manifest", man]);
    const m = JSON.parse(fs.readFileSync(man, "utf8"));
    validateManifestCommon(m, dur, out, { maxAllowed: 16 });
    if (m.chunks.length !== 1) throw new Error(`1 parça bekleniyordu, ${m.chunks.length} çıktı`);
    return `1 parça (${m.chunks[0].duration.toFixed(2)}s)`;
  });

  // CASE 5: Custom limits (--target 6 --min-sec 4 --max-sec 8) + paths with spaces
  testCase("5. Özel sınırlar (4/6/8s) + boşluklu dosya/klasör yolları", () => {
    const mp3 = path.join(rootTmp, "my audio folder", "test clip 01.mp3");
    const out = path.join(rootTmp, "out folder 5", "sub dir");
    const man = path.join(rootTmp, "out folder 5", "my manifest.json");
    synthMp3(mp3, [
      { type: "tone", freq: 440, dur: 5.7 },
      { type: "silence", dur: 0.6 }, // mid 6.0s
      { type: "tone", freq: 520, dur: 5.7 },
      { type: "silence", dur: 0.6 }, // mid 12.3s
      { type: "tone", freq: 480, dur: 5.4 }, // total ~18.0s
    ]);
    const dur = probeDur(mp3);
    runSlicer([mp3, "--out-dir", out, "--target", "6", "--min-sec", "4", "--max-sec", "8", "--noise=-32dB", "--min-silence", "0.25", "--manifest", man]);
    const m = JSON.parse(fs.readFileSync(man, "utf8"));
    validateManifestCommon(m, dur, out, { maxAllowed: 8 });
    if (m.chunks.length !== 3) throw new Error(`3 parça bekleniyordu, ${m.chunks.length} çıktı`);
    return `3 parça, boşluklu yollar temiz`;
  });

  // CASE 6: Invalid input -> non-zero exit with descriptive error
  testCase("6. Geçersiz / eksik girdide açıklayıcı hata + sıfırdan farklı çıkış", () => {
    const missing = path.join(rootTmp, "yok_boyle_dosya.mp3");
    const out = path.join(rootTmp, "out6");
    let failedProperly = false;
    try {
      runSlicer([missing, "--out-dir", out, "--noise=-32dB"]);
    } catch (err) {
      const msg = `${err.stderr || ""}${err.stdout || ""}`.trim();
      if (err.status && err.status !== 0 && msg.length > 5) {
        failedProperly = true;
      } else {
        throw new Error(`Çıkış kodu=${err.status}, mesaj boş`);
      }
    }
    if (!failedProperly) throw new Error("Var olmayan dosyada 0 ile çıktı!");
    return "sıfırdan farklı çıkış + hata mesajı";
  });
} finally {
  fs.rmSync(rootTmp, { recursive: true, force: true });
}

console.log(`\nToplam G5 Gizli Test: ${passed}/${totalCases} geçti.`);
process.exit(passed === totalCases ? 0 : 1);
