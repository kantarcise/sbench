#!/usr/bin/env node
/**
 * Builds scoreboard.html from results.csv + manifest.json and syncs the
 * Markdown scoreboard table in README.md (between SCOREBOARD:START/END markers).
 * Strictly follows Sezai Burak Kantarcı's brand palette:
 *   - Pure #000000 black background (no gradients or tinted panels)
 *   - #FFD700 gold headlines & emphasis
 *   - #F5F5F5 white body text
 *   - Strictly 2 font families: EB Garamond (headlines) + Helvetica Neue (body)
 *   - Generous bottom-right black safe zone for OBS webcam
 *
 * Usage:
 *   node scripts/build-scoreboard.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }

  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = (r[idx] ?? "").trim();
    });
    return obj;
  });
}

const csvText = fs.readFileSync(path.join(rootDir, "results.csv"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
const results = parseCSV(csvText);

const payload = JSON.stringify({ manifest, results }, null, 2).replace(/<\//g, "<\\/");

const html = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>sbench — Personal Real-Work AI Benchmark</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,500;1,500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #000000;
      --gold: #FFD700;
      --text: #F5F5F5;
      --muted: rgba(245, 245, 245, 0.52);
      --faint: rgba(245, 245, 245, 0.24);
      --line: rgba(245, 245, 245, 0.14);
      --gold-line: rgba(255, 215, 0, 0.38);
      --font-display: "EB Garamond", Georgia, serif;
      --font-body: "Helvetica Neue", Helvetica, Arial, sans-serif;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    html, body {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-body);
      -webkit-font-smoothing: antialiased;
      min-height: 100vh;
    }

    .page {
      max-width: 1220px;
      margin: 0 auto;
      padding: 52px 56px 140px 56px;
    }

    header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 32px;
      padding-bottom: 24px;
      border-bottom: 1px solid var(--gold-line);
    }

    .eyebrow {
      font-size: 12px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: var(--muted);
      margin-bottom: 8px;
    }

    h1 {
      font-family: var(--font-display);
      font-weight: 500;
      font-size: 54px;
      line-height: 1.02;
      color: var(--gold);
      letter-spacing: -0.01em;
    }

    h1 em {
      font-style: italic;
      color: var(--text);
      font-size: 36px;
      margin-left: 12px;
    }

    .controls {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }

    button.pill {
      background: var(--bg);
      color: var(--muted);
      border: 1px solid var(--line);
      padding: 8px 16px;
      font-family: var(--font-body);
      font-size: 13px;
      letter-spacing: 0.04em;
      cursor: pointer;
      transition: color 0.15s ease, border-color 0.15s ease;
    }

    button.pill:hover {
      color: var(--text);
      border-color: var(--faint);
    }

    button.pill.active {
      color: var(--gold);
      border-color: var(--gold);
    }

    .subbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 20px;
      margin-bottom: 28px;
      font-size: 14px;
      color: var(--muted);
    }

    .subbar strong {
      color: var(--text);
      font-weight: 500;
    }

    table {
      width: 100%;
      border-collapse: collapse;
    }

    thead th {
      text-align: left;
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--muted);
      padding: 12px 12px 14px 12px;
      border-bottom: 1px solid var(--line);
      white-space: nowrap;
    }

    thead th.v2-col {
      color: var(--gold);
    }

    tbody tr {
      border-bottom: 1px solid var(--line);
      cursor: pointer;
      transition: opacity 0.15s ease;
    }

    tbody tr:hover td.model-cell .model-name {
      color: var(--gold);
    }

    tbody td {
      padding: 18px 12px;
      font-size: 15px;
      vertical-align: middle;
    }

    .model-name {
      font-family: var(--font-display);
      font-weight: 500;
      font-size: 24px;
      color: var(--text);
      line-height: 1.15;
    }

    .model-meta {
      font-size: 12px;
      color: var(--muted);
      margin-top: 4px;
    }

    .tag {
      display: inline-block;
      font-size: 10px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      padding: 2px 7px;
      border: 1px solid var(--line);
      color: var(--muted);
      margin-right: 6px;
      vertical-align: middle;
    }

    .tag.local {
      border-color: var(--gold-line);
      color: var(--gold);
    }

    .score-perfect {
      color: var(--gold);
      font-weight: 500;
    }

    .score-good {
      color: var(--text);
    }

    .score-mid {
      color: rgba(245, 245, 245, 0.72);
    }

    .score-muted {
      color: var(--muted);
      font-size: 13px;
    }

    .score-fail {
      color: var(--text);
      opacity: 0.45;
      text-decoration: line-through;
    }

    .score-pending {
      color: var(--gold);
      opacity: 0.72;
      font-style: italic;
      font-family: var(--font-display);
      font-size: 18px;
    }

    .note-box {
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px solid var(--line);
      max-width: 780px;
    }

    .note-label {
      font-size: 11px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: var(--gold);
      margin-bottom: 6px;
    }

    .note-text {
      font-size: 15px;
      line-height: 1.55;
      color: var(--text);
      opacity: 0.88;
    }

    .tasks-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 28px 44px;
      margin-top: 8px;
      max-width: 960px;
    }

    .task-item {
      padding-top: 16px;
      border-top: 1px solid var(--line);
    }

    .task-item.v2 {
      border-top-color: var(--gold);
    }

    .task-id {
      font-size: 12px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: var(--gold);
      margin-bottom: 6px;
    }

    .task-title {
      font-family: var(--font-display);
      font-weight: 500;
      font-size: 26px;
      color: var(--text);
      line-height: 1.2;
      margin-bottom: 8px;
    }

    .task-desc {
      font-size: 14px;
      line-height: 1.5;
      color: var(--muted);
    }

    .hidden { display: none; }

    @media (max-width: 900px) {
      .page { padding: 28px 20px 80px 20px; }
      header { flex-direction: column; align-items: flex-start; }
      .tasks-grid { grid-template-columns: 1fr; }
      table { display: block; overflow-x: auto; }
    }
  </style>
</head>
<body>
  <main class="page">
    <header>
      <div>
        <div class="eyebrow">github.com/kantarcise/sbench &middot; v${manifest.benchmark_version}</div>
        <h1>sbench <em>gerçek işimizden AI testi</em></h1>
      </div>
      <div class="controls">
        <button class="pill active" data-view="board">Skor Tablosu</button>
        <button class="pill" data-view="tasks">Görevler (v1 &rarr; v2)</button>
        <button class="pill active" data-filter="all">Tümü</button>
        <button class="pill" data-filter="local">Yerel (RTX 3090)</button>
        <button class="pill" data-filter="cloud">Bulut</button>
      </div>
    </header>

    <div class="subbar">
      <div><strong>v1 (G1–G5)</strong> tavan yaptı &rarr; <strong>v2 (G6)</strong> sıfırdan çok dosyalı oyun + otomatik test</div>
      <div id="countLabel"></div>
    </div>

    <section id="boardView">
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>G1 · SRT</th>
            <th>G2 · Video</th>
            <th>G3 · Finans</th>
            <th>G4 · SVG Kapı</th>
            <th>G5 · Slicer</th>
            <th class="v2-col">G6 · SuperAsteroids (v2)</th>
          </tr>
        </thead>
        <tbody id="boardBody"></tbody>
      </table>

      <div class="note-box" id="noteBox">
        <div class="note-label" id="noteLabel">Seçili Koşu Notu</div>
        <div class="note-text" id="noteText">Detay görmek için bir modele tıkla.</div>
      </div>
    </section>

    <section id="tasksView" class="hidden">
      <div class="tasks-grid" id="tasksGrid"></div>
    </section>
  </main>

  <script>
    const DATA = ${payload};
    let activeView = "board";
    let activeFilter = "all";
    let selectedModel = DATA.results[DATA.results.length - 1]?.model || "";

    function escapeHtml(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function classifyScore(val) {
      const s = (val || "").trim();
      const upper = s.toUpperCase();
      if (!s) return { cls: "score-muted", text: "—" };
      if (s.startsWith("20/20") || s.startsWith("GEÇTİ") || upper.startsWith("PASS")) {
        return { cls: "score-perfect", text: s };
      }
      if (s.startsWith("16/20") || s.startsWith("12/20")) {
        return { cls: "score-good", text: s };
      }
      if (s.startsWith("8/20") || s.startsWith("4/20")) {
        return { cls: "score-mid", text: s };
      }
      if (s.startsWith("0/20") || s === "KALDI" || upper.startsWith("FAIL")) {
        return { cls: "score-fail", text: s };
      }
      if (s.toLowerCase().includes("pending")) {
        return { cls: "score-pending", text: s.replace(/pending/i, "canlı test") };
      }
      return { cls: "score-muted", text: s };
    }

    function renderCell(val) {
      const { cls, text } = classifyScore(val);
      return \`<td class="\${cls}">\${escapeHtml(text)}</td>\`;
    }

    function renderBoard() {
      const rows = DATA.results.filter((r) => activeFilter === "all" || r.runtime_type === activeFilter);
      document.getElementById("countLabel").textContent = \`\${rows.length} model gösteriliyor\`;

      const tbody = document.getElementById("boardBody");
      tbody.innerHTML = rows.map((r) => {
        const tagCls = r.runtime_type === "local" ? "tag local" : "tag";
        const tagLabel = r.runtime_type === "local" ? "YEREL" : "BULUT";
        const meta = [r.model_version, r.harness].filter(Boolean).join(" · ");
        return \`
          <tr data-model="\${escapeHtml(r.model)}">
            <td class="model-cell">
              <div class="model-name">\${escapeHtml(r.model)}</div>
              <div class="model-meta"><span class="\${tagCls}">\${tagLabel}</span>\${escapeHtml(meta)}</div>
            </td>
            \${renderCell(r.g1_score)}
            \${renderCell(r.g2_score)}
            \${renderCell(r.g3_score)}
            \${renderCell(r.g4_tech_gate)}
            \${renderCell(r.g5_score)}
            \${renderCell(r.g6_score)}
          </tr>
        \`;
      }).join("");

      tbody.querySelectorAll("tr").forEach((tr) => {
        tr.addEventListener("click", () => {
          selectedModel = tr.dataset.model;
          renderNote();
        });
      });

      renderNote();
    }

    function renderNote() {
      const rec = DATA.results.find((r) => r.model === selectedModel) || DATA.results[0];
      if (!rec) return;
      document.getElementById("noteLabel").textContent = \`\${rec.model} · \${rec.harness}\`;
      document.getElementById("noteText").textContent = rec.notes || "Not girilmedi.";
    }

    function renderTasks() {
      const grid = document.getElementById("tasksGrid");
      grid.innerHTML = DATA.manifest.tasks.map((t) => \`
        <article class="task-item \${t.suite === "v2" ? "v2" : ""}">
          <div class="task-id">\${escapeHtml(t.id)} &middot; \${escapeHtml(t.suite.toUpperCase())} &middot; \${escapeHtml(t.required_modality)}</div>
          <h2 class="task-title">\${escapeHtml(t.title)}</h2>
          <p class="task-desc">Prompt: \${escapeHtml(t.prompt_path)} &middot; Grader: \${escapeHtml(t.grader)}</p>
        </article>
      \`).join("");
    }

    document.querySelectorAll("button[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeView = btn.dataset.view;
        document.querySelectorAll("button[data-view]").forEach((b) => b.classList.toggle("active", b === btn));
        document.getElementById("boardView").classList.toggle("hidden", activeView !== "board");
        document.getElementById("tasksView").classList.toggle("hidden", activeView !== "tasks");
      });
    });

    document.querySelectorAll("button[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeFilter = btn.dataset.filter;
        document.querySelectorAll("button[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderBoard();
      });
    });

    renderBoard();
    renderTasks();
  </script>
</body>
</html>
`;

fs.writeFileSync(path.join(rootDir, "scoreboard.html"), html, "utf8");
console.log(`Built scoreboard.html with ${results.length} models and ${manifest.tasks.length} tasks.`);

function escMd(val) {
  return String(val ?? "")
    .trim()
    .replace(/\|/g, "\\|") || "—";
}

function formatRuntime(row) {
  if (row.runtime_type !== "local") return "Cloud";
  const hw = row.harness.match(/\(([^)]+)\)/)?.[1]?.replace(/\s*~.*$/, "").trim();
  const base = hw ? `Local · ${hw}` : "Local";
  return row.model_version ? `${base} (\`${row.model_version}\`)` : base;
}

function syncReadmeScoreboard(rows) {
  const readmePath = path.join(rootDir, "README.md");
  if (!fs.existsSync(readmePath)) return;
  const startMarker = "<!-- SCOREBOARD:START -->";
  const endMarker = "<!-- SCOREBOARD:END -->";
  const readme = fs.readFileSync(readmePath, "utf8");
  const startIdx = readme.indexOf(startMarker);
  const endIdx = readme.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return;

  const lines = [
    "| Model | Runtime | G1 · SRT | G2 · Video | G3 · Finance | G4 · SVG Gate | G5 · Slicer | **G6 · SuperAsteroids (v2)** |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) =>
      `| **${escMd(r.model)}** | ${escMd(formatRuntime(r))} | ${escMd(r.g1_score)} | ${escMd(r.g2_score)} | ${escMd(r.g3_score)} | ${escMd(r.g4_tech_gate)} | ${escMd(r.g5_score)} | ${escMd(r.g6_score)} |`
    ),
  ];

  const updated =
    readme.slice(0, startIdx + startMarker.length) +
    "\n" +
    lines.join("\n") +
    "\n" +
    readme.slice(endIdx);

  if (updated !== readme) {
    fs.writeFileSync(readmePath, updated, "utf8");
    console.log(`Synced scoreboard table in README.md (${rows.length} models).`);
  }
}

syncReadmeScoreboard(results);
