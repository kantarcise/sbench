import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outPath = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1] : "kor-galeri.html";
const files = args.filter((a, i) => a !== "--out" && i !== outIdx + 1);

if (!files.length) {
  console.error("Kullanım: node graders/galeri-svg.mjs <a.svg> <b.svg> ... [--out kor-galeri.html]");
  process.exit(2);
}

const items = files.map((f) => {
  const raw = fs.readFileSync(f, "utf8");
  const fence = raw.match(/```(?:svg|xml)?\s*\n([\s\S]*?)```/i);
  const svg = (fence ? fence[1] : raw).trim();
  return { file: path.basename(f), fullPath: path.resolve(f), b64: Buffer.from(svg, "utf8").toString("base64") };
});

// Cryptographic Fisher-Yates shuffle for true blind review
for (let i = items.length - 1; i > 0; i--) {
  const j = crypto.randomInt(0, i + 1);
  [items[i], items[j]] = [items[j], items[i]];
}

const labels = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const mapping = items.map((it, idx) => ({ label: labels[idx] || `#${idx + 1}`, file: it.file, fullPath: it.fullPath }));
const keyPath = `${outPath}.anahtar.json`;
fs.writeFileSync(keyPath, JSON.stringify(mapping, null, 2), "utf8");

const cardsHtml = items
  .map((it, idx) => {
    const label = labels[idx] || `#${idx + 1}`;
    return `
    <div class="card">
      <div class="head">
        <span>Aday ${label}</span>
        <span class="reveal" data-name="${it.file}">[Gizli]</span>
      </div>
      <div class="stage">
        <img src="data:image/svg+xml;base64,${it.b64}" alt="Aday ${label}">
        <div class="webcam-box">Webcam (x&gt;880, y&gt;440)</div>
      </div>
    </div>`;
  })
  .join("\n");

const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<title>Sezai Bench G4 — Kör SVG Galerisi</title>
<style>
  body { background:#000; color:#F5F5F5; font-family:"Helvetica Neue",sans-serif; margin:0; padding:24px; }
  h1 { color:#FFD700; font-family:"EB Garamond",Georgia,serif; font-weight:500; margin:0 0 12px; }
  .bar { display:flex; gap:12px; margin-bottom:20px; }
  button { background:#111; color:#FFD700; border:1px solid #FFD700; padding:8px 14px; cursor:pointer; font-size:14px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(560px, 1fr)); gap:24px; }
  .card { border:1px solid #2A2A2A; padding:12px; background:#050505; }
  .head { display:flex; justify-content:space-between; margin-bottom:8px; font-size:15px; color:#FFD700; }
  .stage { position:relative; width:100%; aspect-ratio:16/9; background:#000; border:1px solid #222; overflow:hidden; }
  .stage img { width:100%; height:100%; display:block; }
  .webcam-box { display:none; position:absolute; left:68.75%; top:61.11%; right:0; bottom:0; border:2px dashed #ff4444; background:rgba(255,68,68,0.12); color:#ff8888; font-size:12px; padding:6px; pointer-events:none; }
  body.show-safe .webcam-box { display:block; }
</style>
</head>
<body>
  <h1>G4 Kör SVG Değerlendirme Galerisi</h1>
  <div class="bar">
    <button onclick="document.body.classList.toggle('show-safe')">Webcam Güvenlik Bölgesini Göster / Gizle</button>
    <button onclick="document.querySelectorAll('.reveal').forEach(el => el.textContent = el.dataset.name)">Model Adlarını Aç (Puanlama Bittikten Sonra!)</button>
  </div>
  <div class="grid">${cardsHtml}</div>
</body>
</html>`;

fs.writeFileSync(outPath, html, "utf8");
console.log(`Kör galeri oluşturuldu : ${outPath}`);
console.log(`Gizli eşleme anahtarı  : ${keyPath}`);
