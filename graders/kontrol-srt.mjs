import { execFileSync } from "node:child_process";
import fs from "node:fs";

const args = process.argv.slice(2);
if (!args.length || args[0].startsWith("-")) {
  console.error(
    "Kullanım: node graders/kontrol-srt.mjs <model.srt> [--media dosya.mp3 | --media-duration sn] [--last-speech sn] [--ref referans.srt] [--entities a,b,c]"
  );
  process.exit(2);
}

const srtPath = args[0];
const getFlag = (name) => {
  for (let i = 1; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return null;
};

const mediaPath = getFlag("--media");
const mediaDurArg = getFlag("--media-duration");
const lastSpeechArg = getFlag("--last-speech");
const refPath = getFlag("--ref");
const entitiesArg = getFlag("--entities");

let mediaDuration = mediaDurArg !== null ? Number(mediaDurArg) : null;
if (mediaPath) {
  mediaDuration = parseFloat(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", mediaPath],
      { encoding: "utf8" }
    ).trim()
  );
}
const lastSpeech = lastSpeechArg !== null ? Number(lastSpeechArg) : null;

const MAX_LINE_CHARS = 42;

const tsToSec = (ts) => {
  const m = ts.match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const ms = Number(m[4]);
  if (mm >= 60 || ss >= 60) return null;
  return hh * 3600 + mm * 60 + ss + ms / 1000;
};

const extractSrt = (raw) => {
  const fence = raw.match(/```(?:srt)?\s*\n([\s\S]*?)```/i);
  return (fence ? fence[1] : raw).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
};

const parseSrt = (raw) => {
  const cleaned = extractSrt(raw);
  if (!cleaned) return { cues: [], errors: ["Dosya boş"] };
  const blocks = cleaned.split(/\n\s*\n/);
  const cues = [];
  const errors = [];
  blocks.forEach((block, idx) => {
    const lines = block.split("\n");
    if (lines.length < 3) {
      errors.push(`Blok #${idx + 1}: eksik satır (en az 3 satır olmalı)`);
      return;
    }
    const seqStr = lines[0].trim();
    if (!/^\d+$/.test(seqStr) || Number(seqStr) !== idx + 1) {
      errors.push(`Blok #${idx + 1}: sıra numarası "${seqStr}" (beklenen ${idx + 1})`);
    }
    const tm = lines[1].trim().match(/^(\S+)\s+-->\s+(\S+)$/);
    if (!tm) {
      errors.push(`Blok #${idx + 1}: geçersiz zaman satırı: "${lines[1]}"`);
      return;
    }
    const start = tsToSec(tm[1]);
    const end = tsToSec(tm[2]);
    if (start === null || end === null) {
      errors.push(`Blok #${idx + 1}: geçersiz zaman damgası (HH:MM:SS,mmm, dk/sn < 60): "${lines[1]}"`);
      return;
    }
    if (end <= start) {
      errors.push(`Blok #${idx + 1}: bitiş <= başlangıç (${tm[1]} --> ${tm[2]})`);
    }
    const textLines = lines.slice(2).map((l) => l.trimEnd());
    if (textLines.some((l) => l.trim().length === 0)) {
      errors.push(`Blok #${idx + 1}: boş metin satırı içeriyor`);
    }
    cues.push({ seq: idx + 1, start, end, textLines });
  });
  return { cues, errors };
};

const normWords = (text) =>
  text
    .toLocaleLowerCase("tr-TR")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

// Ordered Word Error Rate (Levenshtein distance on word sequence)
const computeWer = (refWords, hypWords) => {
  const n = refWords.length;
  const m = hypWords.length;
  if (n === 0) return m === 0 ? 0 : 1;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  let curr = new Array(m + 1);
  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = refWords[i - 1] === hypWords[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[m] / n;
};

const raw = fs.readFileSync(srtPath, "utf8");
const { cues, errors } = parseSrt(raw);

let overlaps = 0;
let nonMonotonic = 0;
let tooManyLines = 0;
let longLines = 0;
let maxLineLen = 0;
let exceedsMedia = 0;
let afterLastSpeech = 0;

for (let i = 0; i < cues.length; i++) {
  const c = cues[i];
  if (i > 0) {
    if (c.start < cues[i - 1].start) nonMonotonic++;
    if (c.start < cues[i - 1].end - 0.001) overlaps++;
  }
  if (c.textLines.length > 2) tooManyLines++;
  for (const l of c.textLines) {
    const len = [...l.trim()].length;
    if (len > maxLineLen) maxLineLen = len;
    if (len > MAX_LINE_CHARS) longLines++;
  }
  if (mediaDuration !== null && c.end > mediaDuration + 0.05) exceedsMedia++;
  if (lastSpeech !== null && c.end > lastSpeech + 0.5) afterLastSpeech++;
}

const fullText = cues.flatMap((c) => c.textLines).join(" ");
const lastCueEnd = cues.length ? cues[cues.length - 1].end : 0;

console.log(`SRT Dosyası          : ${srtPath}`);
console.log(`Toplam Blok          : ${cues.length} (son bitiş: ${lastCueEnd.toFixed(3)} sn)`);
console.log(`Biçim Hataları       : ${errors.length}`);
console.log(`Çakışan / Sıra Bozuk : ${overlaps} / ${nonMonotonic}`);
console.log(`>2 Satır / >42 Kar.  : ${tooManyLines} / ${longLines} (en uzun satır: ${maxLineLen})`);
if (mediaDuration !== null) {
  console.log(`Medya Süresi Kontrol : ${exceedsMedia === 0 ? "GEÇTİ" : "KALDI"} (kayıt: ${mediaDuration.toFixed(2)} sn, aşan blok: ${exceedsMedia})`);
} else {
  console.log(`Medya Süresi Kontrol : ATLANDI (--media veya --media-duration verilmedi)`);
}
if (lastSpeech !== null) {
  console.log(`Son Konuşma Kontrol  : ${afterLastSpeech === 0 ? "GEÇTİ" : "KALDI"} (son konuşma: ${lastSpeech.toFixed(2)} sn, sessizliğe taşan: ${afterLastSpeech})`);
}

if (errors.length) {
  console.log("\nBiçim Hataları:");
  for (const e of errors.slice(0, 10)) console.log(` - ${e}`);
}

let refCheckOk = true;
if (refPath) {
  const ref = parseSrt(fs.readFileSync(refPath, "utf8"));
  const refFull = ref.cues.flatMap((c) => c.textLines).join(" ");
  const refWords = normWords(refFull);
  const hypWords = normWords(fullText);
  const wer = computeWer(refWords, hypWords);

  // Extract numbers and proper/technical tokens from reference + optional explicit --entities
  const refNums = [...new Set(refFull.match(/\b\d+(?:[.,]\d+)?\b/g) || [])];
  const hypLower = fullText.toLocaleLowerCase("tr-TR");
  const missingNums = refNums.filter((n) => !hypLower.includes(n.toLowerCase()));

  const explicitEntities = entitiesArg ? entitiesArg.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const missingEntities = explicitEntities.filter((e) => !hypLower.includes(e.toLocaleLowerCase("tr-TR")));

  // Anchor timing alignment: for each reference cue, find nearest candidate cue by normalized word overlap
  const drifts = [];
  for (const rc of ref.cues) {
    const rw = new Set(normWords(rc.textLines.join(" ")));
    let bestCue = null;
    let bestScore = 0;
    for (const hc of cues) {
      const hw = normWords(hc.textLines.join(" "));
      const hit = hw.filter((w) => rw.has(w)).length;
      const score = rw.size ? hit / rw.size : 0;
      if (score > bestScore) {
        bestScore = score;
        bestCue = hc;
      }
    }
    if (bestCue && bestScore >= 0.35) {
      drifts.push(Math.abs(bestCue.start - rc.start));
      drifts.push(Math.abs(bestCue.end - rc.end));
    }
  }
  const meanDrift = drifts.length ? drifts.reduce((a, b) => a + b, 0) / drifts.length : null;
  const maxDrift = drifts.length ? Math.max(...drifts) : null;

  const refEnd = ref.cues.length ? ref.cues[ref.cues.length - 1].end : 0;
  console.log(`\nReferans Değerlendirme (${refPath}):`);
  console.log(`Sıralı WER           : %${(wer * 100).toFixed(1)} (kelime: model ${hypWords.length} vs ref ${refWords.length})`);
  console.log(`Sayı Koruması        : ${refNums.length - missingNums.length}/${refNums.length}${missingNums.length ? ` (eksik: ${missingNums.join(", ")})` : ""}`);
  if (explicitEntities.length) {
    console.log(`Özel Ad Koruması     : ${explicitEntities.length - missingEntities.length}/${explicitEntities.length}${missingEntities.length ? ` (eksik: ${missingEntities.join(", ")})` : ""}`);
  }
  console.log(
    `Çapa Zaman Sapması   : ${meanDrift !== null ? `ort. ${meanDrift.toFixed(2)} sn, maks. ${maxDrift.toFixed(2)} sn` : "eşleşemedi"} (ref bitiş: ${refEnd.toFixed(2)} sn)`
  );
  if (wer > 0.25) refCheckOk = false;
}

const techPass =
  errors.length === 0 &&
  overlaps === 0 &&
  nonMonotonic === 0 &&
  tooManyLines === 0 &&
  longLines === 0 &&
  exceedsMedia === 0 &&
  afterLastSpeech === 0 &&
  cues.length > 0;

console.log(`\nTeknik Kapı          : ${techPass ? "GEÇTİ" : "KALDI"}${refPath ? ` | Referans Kalitesi: ${refCheckOk ? "UYGUN" : "DÜŞÜK"}` : ""}`);
process.exit(techPass && refCheckOk ? 0 : 1);
