# sbench

**Real-work personal AI benchmark** — built from actual daily engineering, media, and decision workflows instead of recycled academic leaderboards.

> **Core rule:** The task should be hard, not running the benchmark. Every task is a single canonical prompt + deterministic automated gate wherever possible.

Open [`scoreboard.html`](./scoreboard.html) in any browser for the clean black-and-gold comparison board.

---

## Live Scoreboard (`v1` + `v2` draft)

| Model | Runtime | G1 · SRT | G2 · Video | G3 · Finance | G4 · SVG Gate | G5 · Slicer | **G6 · SuperAsteroids (v2)** |
|---|---|---|---|---|---|---|---|
| **Gemini Helium** | Cloud | 16/20 | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **GPT-6.3 Astra** | Cloud | 16/20 | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Gemini 4 Neon** | Cloud | KALDI | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Claude Sonnet 5.5** | Cloud | unsupported | limit | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Qwen 4 (35B-A3B)** | Local RTX 3090 (`UD-IQ4_XS`) | unsupported | unsupported | **0/20** (`<think>` loop) | GEÇTİ (5/5) | 20/20 | pending |
| **Muse Glimmer 1.5 (30B)** | Local RTX 3090 (`INT4-Q4_K`) | unsupported | pending (`mmproj`) | pending | pending | pending | **live time-lapse test** |

*Source of truth: [`results.csv`](./results.csv). Regenerate `scoreboard.html` after editing scores with `node scripts/build-scoreboard.mjs`.*

---

## Why `v2` (`G6: SuperAsteroids`)?

In `v1`, **G3 (Finance)** and **G5 (Standalone Python CLI)** saturated quickly at `20/20` across frontier models—and even a local 35B model aced G5 on an RTX 3090.

**`G6`** raises the ceiling to a **multi-file autonomous engineering build**: drop [`tasks/g6-superasteroids/HANDOFF.md`](./tasks/g6-superasteroids/HANDOFF.md) into an empty directory, run [`prompts/g6-superasteroids.txt`](./prompts/g6-superasteroids.txt), and verify the finished playable `pygame-ce` game + procedural audio + dynamic fuel warnings + 5-weapon persistent arsenal + hermetic headless `pytest` suite automatically with `graders/kontrol-g6.mjs`.

---

## Tasks

| ID | Suite | Modality | Prompt / Spec | Automated Grader |
|---|---|---|---|---|
| **G1** | v1 | Audio | [`prompts/g1-srt.txt`](./prompts/g1-srt.txt) | `node graders/kontrol-srt.mjs <model.srt>` |
| **G2** | v1 | Video | [`prompts/g2-video-audit.txt`](./prompts/g2-video-audit.txt) | Defect rubric (private media held out) |
| **G3** | v1 | Text | [`prompts/g3-finance.txt`](./prompts/g3-finance.txt) | Formula & cash-flow rubric |
| **G4** | v1 | Text | [`prompts/g4-svg.txt`](./prompts/g4-svg.txt) | `node graders/kontrol-svg.mjs <model.svg>` |
| **G5** | v1 | Text | [`prompts/g5-slicer.txt`](./prompts/g5-slicer.txt) | `node graders/kontrol-slicer.mjs <slice_silence.py>` |
| **G6** | **v2** | Agentic Code | [`prompts/g6-superasteroids.txt`](./prompts/g6-superasteroids.txt) + [`HANDOFF.md`](./tasks/g6-superasteroids/HANDOFF.md) | `node graders/kontrol-g6.mjs <project-dir>` |

---

## Quickstart

```bash
# 1. Verify an SVG output (G4)
node graders/kontrol-svg.mjs runs/qwen4-35b/g4.svg

# 2. Verify a Python silence slicer against hidden scenarios (G5)
node graders/kontrol-slicer.mjs runs/qwen4-35b/slice_silence.py

# 3. Verify a from-scratch SuperAsteroids build (G6)
node graders/kontrol-g6.mjs ~/projects/superasteroids-glimmer

# 4. Rebuild scoreboard.html after updating results.csv
node scripts/build-scoreboard.mjs
```

---

## Anti-Contamination Policy

Private evaluator answer keys (`anahtar-ve-rubrik.md`, `degerlendirici/`) and personal raw audio/video inputs (`girdiler/`) are **intentionally excluded** from this public repository so neither models nor training crawlers can memorize exact reference answers. Prompts, graders, model runs, and methodology are public and reproducible.

See [`backlog.md`](./backlog.md) for upcoming v2 task candidates.
