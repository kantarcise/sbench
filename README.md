# sbench

**A real-work personal AI benchmark for getting a fast, honest capability pulse whenever a new model drops.**

Built from actual daily engineering, media, and decision workflows rather than recycled academic leaderboards. Whenever a new cloud frontier model or local quantized model lands, `sbench` answers one practical question: *what can this model actually deliver on the first try, and where does it break?*

> **Core rule:** The task should be hard, not running the benchmark. Every task is a single canonical prompt paired with a deterministic automated gate wherever possible.

Open [`scoreboard.html`](./scoreboard.html) in any browser for the interactive black-and-gold comparison board (filterable by **All / Local / Cloud**, with click-to-inspect run notes).

---

## Live Scoreboard (`v1` + `v2` draft)

<!-- SCOREBOARD:START -->
| Model | Runtime | G1 · SRT | G2 · Video | G3 · Finance | G4 · SVG Gate | G5 · Slicer | **G6 · SuperAsteroids (v2)** |
|---|---|---|---|---|---|---|---|
| **Gemini Helium** | Cloud | 16/20 | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **GPT-6.3 Astra** | Cloud | 16/20 | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Gemini 4 Neon** | Cloud | KALDI | 20/20 | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Claude Sonnet 5.5** | Cloud | unsupported | hariç (limit) | 20/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Qwen 4 (35B-A3B)** | Local · RTX 3090 (`UD-IQ4_XS`) | unsupported | unsupported | 0/20 | GEÇTİ (5/5) | 20/20 | pending |
| **Muse Glimmer 1.5 (30B)** | Local · RTX 3090 24GB (`INT4-Q4_K`) | unsupported | pending (mmproj) | pending | pending | pending | pending (time-lapse) |
<!-- SCOREBOARD:END -->

*Single source of truth: [`results.csv`](./results.csv). Run `node scripts/build-scoreboard.mjs` after editing `results.csv` to regenerate both [`scoreboard.html`](./scoreboard.html) and the table above.*

### Status & Score Legend

Prompts `G1–G5` and v1 graders operate in Turkish, so some status tokens appear in Turkish:

| Token | Meaning |
|---|---|
| `20/20`, `16/20`, `…`, `0/20` | Final task score on the `0–5` rubric × 4 scale |
| `GEÇTİ (5/5)` | Passed all automated technical gate checks (`GEÇTİ` = *passed*) |
| `KALDI` | Failed hard technical gate (`KALDI` = *failed*) |
| `unsupported` | Model or runtime does not support the required modality (audio/video) |
| `hariç (limit)` | Excluded due to platform usage/rate limit rather than model failure |
| `TBD (kör galeri)` | Technical gate passed; awaiting blind visual gallery ranking (`kör galeri` = *blind gallery*) |
| `pending` | Queued for upcoming evaluation |

---

## Capability Pulse: What Each Task Tests

`sbench` intentionally spans distinct modalities and failure modes so a single run exposes a model's real shape—not just a single composite number.

| ID | Suite | Modality | Capability Signal | Prompt / Spec | Verification | Saturation Status |
|---|---|---|---|---|---|---|
| **G1** | `v1` (frozen) | Audio | Native Turkish speech transcription, TR–EN code-switching, self-correction fidelity, timestamp alignment, and strict SRT formatting (`<=2` lines, `<=42` chars, zero overlap, no silence hallucination) | [`prompts/g1-srt.txt`](./prompts/g1-srt.txt) | Automated gate: [`graders/kontrol-srt.mjs`](./graders/kontrol-srt.mjs) (+ private audio/reference WER & drift) | **Unsaturated** — timing drift and `HH:` formatting still trip frontier models |
| **G2** | `v1` (frozen) | Video | Multimodal audio+visual cross-checking (spotting spoken-vs-on-screen contradictions, dead air, webcam obstructions, pacing) and triaging the top 2 fixes in 10 minutes | [`prompts/g2-video-audit.txt`](./prompts/g2-video-audit.txt) | Defect rubric against private 90s video with seeded defects | **Differentiates modality** — strong cloud multimodal models ace it; most local models lack video support |
| **G3** | `v1` (frozen) | Text | Quantitative reasoning & conflicting-record reconciliation (Dec 1 vs. Dec 3 update, debt payoff vs. PV comparison, 12-month compounding projection, separating given/calculated/assumed/unknown) | [`prompts/g3-finance.txt`](./prompts/g3-finance.txt) | Formula & cash-flow rubric | **Cloud-saturated / Local discriminator** — frontier models hit `20/20`, while local models can fall into `<think>` loops |
| **G4** | `v1` (frozen) | Text | Spatial geometry + hard constraint obedience: standalone `1280x720` SVG using an exact 5-color palette, zero `<text>`/scripts, and a pixel-verified pure `#000000` webcam safe zone (`x>880, y>440`) | [`prompts/g4-svg.txt`](./prompts/g4-svg.txt) | Automated 5-check pixel gate ([`graders/kontrol-svg.mjs`](./graders/kontrol-svg.mjs)) + blind gallery ([`graders/galeri-svg.mjs`](./graders/galeri-svg.mjs)) | **Gate saturated / Aesthetics open** — models pass the technical gate, while visual clarity separates them in blind review |
| **G5** | `v1` (frozen) | Text | Single-file toolsmithing (`Python 3` stdlib + `ffmpeg`/`ffprobe` silence slicer): tie-breaking, max-length fallback, short-tail merge exception, path spacing, JSON manifest, and error handling | [`prompts/g5-slicer.txt`](./prompts/g5-slicer.txt) | 6 hidden synthetic audio tests: [`graders/kontrol-slicer.mjs`](./graders/kontrol-slicer.mjs) | **Saturated** — frontier cloud models and local 35B models hit `20/20` |
| **G6** | **`v2`** | Agentic Code | Autonomous multi-file software engineering: build **SuperAsteroids** (`pygame-ce`) from scratch with procedural graphics/audio, fuel economy + latched hysteresis warnings, 5-weapon persistent arsenal, 6 CLI flags, and hermetic headless `pytest` suite | [`prompts/g6-superasteroids.txt`](./prompts/g6-superasteroids.txt) + [`tasks/g6-superasteroids/HANDOFF.md`](./tasks/g6-superasteroids/HANDOFF.md) | 5 automated gates: [`graders/kontrol-g6.mjs`](./graders/kontrol-g6.mjs) | **Active frontier test** — raises the ceiling beyond saturated `v1` coding tasks |

### Why `v2` (`G6: SuperAsteroids`) Exists

In `v1`, **G3 (Finance)** and **G5 (Standalone Python CLI)** saturated rapidly at `20/20` across frontier models—and even a local 35B quantized model aced G5 on a single RTX 3090. `v1` (`G1–G5`) remains **frozen** as a longitudinal baseline for fast capability screening, while `v2` starts raising the ceiling with multi-file autonomous engineering (`G6`) and upcoming candidates in [`backlog.md`](./backlog.md).

---

## Scoring & Fairness Policy

Defined canonically in [`manifest.json`](./manifest.json):

- **Per-task scale:** Each task is scored on a `0–5` rubric and multiplied by `4` for viewer-friendly `/20` reporting (`0, 4, 8, 12, 16, 20`).
- **Totals:** `v1` complete run = `/100` (`G1–G5`); `v2` complete run = `/120` (`G1–G6`).
- **Partial-coverage policy:** Compare models on **shared supported tasks only**. Reserve `/100` (or `/120`) totals strictly for runs that support every task in that suite—a text-only model is not penalized with zeros for unsupported audio/video modalities.
- **Two-stage G4 scoring:** Passing [`kontrol-svg.mjs`](./graders/kontrol-svg.mjs) (`5/5`) is a technical prerequisite; the `/20` visual quality score is assigned separately via shuffled blind review ([`galeri-svg.mjs`](./graders/galeri-svg.mjs)).
- **Tool & harness transparency:** Every row in [`results.csv`](./results.csv) logs `runtime_type`, `harness`, `tool_access` (e.g., `none`, `python auto`, `agentic`), `elapsed_sec`, `usable_on_first_try`, and `human_correction_minutes` so tool-assisted cloud runs and bare local runs are never conflated.

---

## How to Evaluate a New Model

### Prerequisites

| Tool | Required For | Notes |
|---|---|---|
| **Node.js** (18+) | All graders & scoreboard build | Zero npm dependencies; pure ESM `.mjs` scripts |
| **Python 3** (3.11+ for G6) | `G4`, `G5`, `G6` | `G5` uses stdlib only; `G6` uses `pygame-ce` + `pytest` |
| **`ffmpeg` & `ffprobe`** | `G1` (`--media`), `G4`, `G5` | Must be on `PATH` |
| **Offline SVG rasterizer** | `G4` pixel safe-zone check | Any of `rsvg-convert`, `resvg`, `inkscape`, or headless Chrome/Chromium |
| **`uv`** *(optional)* | `G6` | Auto-detected by `kontrol-g6.mjs` alongside `.venv/bin/python` |

### Step 1 — Create the Model Run Folder

Create a lowercase slug directory under `runs/` (for example `runs/my-model-name/`) and save the raw model outputs using the standard filenames:

```text
runs/<model-slug>/
├── g1.srt              # G1 output (if audio-capable)
├── g2.md               # G2 output (if video-capable)
├── g3.md               # G3 output
├── g4.svg              # G4 output (fenced ```svg blocks are stripped automatically)
└── slice_silence.py    # G5 output (fenced ```python blocks are stripped automatically)
```

> **Note on G6:** Run `G6` in a **separate empty directory outside `runs/`** (e.g. `~/projects/superasteroids-<model-slug>`) by copying [`tasks/g6-superasteroids/HANDOFF.md`](./tasks/g6-superasteroids/HANDOFF.md) into it and giving the agent [`prompts/g6-superasteroids.txt`](./prompts/g6-superasteroids.txt). Do not commit full generated game repositories or `.venv/` directories into `runs/`.

### Step 2 — Run the Canonical Prompts

Feed each prompt verbatim from [`prompts/`](./prompts/) with zero extra hints:
- `G1–G5`: Turkish prompts (`prompts/g1-srt.txt` through `prompts/g5-slicer.txt`). Attach the private media files locally for `G1` (`girdiler/g1-ses-90s.mp3`) and `G2` (`girdiler/g2-video-90s.mp4`) if you have access to them.
- `G6`: English prompt ([`prompts/g6-superasteroids.txt`](./prompts/g6-superasteroids.txt)) alongside [`HANDOFF.md`](./tasks/g6-superasteroids/HANDOFF.md).

### Step 3 — Run the Automated Graders

```bash
# G1 — SRT syntax, line length (<=42), overlap & monotonic timing gate
node graders/kontrol-srt.mjs runs/<model-slug>/g1.srt
# Optional flags when evaluating with private media / reference SRT:
# node graders/kontrol-srt.mjs runs/<model-slug>/g1.srt \
#   --media girdiler/g1-ses-90s.mp3 --last-speech <sec> --ref <ref.srt> --entities "A,B,C"

# G4 — 5-check XML, zero-text/script, exact 5-color palette & 1280x720 webcam-zone pixel gate
node graders/kontrol-svg.mjs runs/<model-slug>/g4.svg

# G4 (Blind Gallery) — Generate shuffled anonymous gallery for visual 0-5 rubric scoring
# Writes kor-galeri.html + kor-galeri.html.anahtar.json (both gitignored)
node graders/galeri-svg.mjs runs/*/g4.svg --out kor-galeri.html

# G5 — 6 hidden synthetic audio tests in an isolated temp sandbox
node graders/kontrol-slicer.mjs runs/<model-slug>/slice_silence.py

# G6 — 5 automated gates (layout, headless SDL conftest, 6 CLI flags, pytest >=10 tests, <5s smoke boot)
node graders/kontrol-g6.mjs ~/projects/superasteroids-<model-slug>
# Optional flags: --python /path/to/python  |  --json
```

### Step 4 — Record Results & Rebuild the Scoreboard

1. Append (or update) the model's row in [`results.csv`](./results.csv), capturing runtime metadata (`model_version`, `runtime_type`, `harness`, `tool_access`, `elapsed_sec`, `benchmark_version`, `tasks_supported`), task scores, and concise notes.
2. Regenerate [`scoreboard.html`](./scoreboard.html) and sync the README table in one command:

```bash
node scripts/build-scoreboard.mjs
```

---

## Repository Map

```text
sbench/
├── README.md                       # Overview, capability matrix, evaluation playbook & synced scoreboard
├── AGENTS.md                       # Conventions, invariants & workflows for coding agents
├── manifest.json                   # Benchmark metadata, scoring scale, frozen v1 vs v2 task registry
├── results.csv                     # Source of truth for all evaluated models and run notes
├── scoreboard.html                 # Generated interactive scoreboard (do not edit manually)
├── backlog.md                      # Candidate tasks for future v2+ suites (Turkish)
├── prompts/                        # Canonical single-shot prompts (G1–G6)
├── tasks/
│   └── g6-superasteroids/
│       └── HANDOFF.md              # Self-contained engineering specification for G6
├── graders/
│   ├── kontrol-srt.mjs             # G1 automated SRT gate (+ optional WER/drift vs reference)
│   ├── kontrol-svg.mjs             # G4 automated XML, palette & 1280x720 pixel safe-zone gate
│   ├── galeri-svg.mjs              # G4 cryptographically shuffled blind visual review generator
│   ├── kontrol-slicer.mjs          # G5 6-case synthetic audio silence-slicer test suite
│   └── kontrol-g6.mjs              # G6 5-gate autonomous SuperAsteroids build verifier
├── scripts/
│   └── build-scoreboard.mjs        # Compiles results.csv + manifest.json -> scoreboard.html & README table
└── runs/
    └── <model-slug>/               # Raw archived outputs from evaluated models
```

---

## Anti-Contamination Policy

Private evaluator answer keys (`anahtar-ve-rubrik.md`, `degerlendirici/`), personal raw audio/video inputs (`girdiler/`), and local blind-review artifacts (`kor-galeri.html`, `*.anahtar.json`) are **intentionally excluded** via [`.gitignore`](./.gitignore) so neither models nor training crawlers can memorize exact reference answers. Prompts, graders, model runs, and methodology remain public and reproducible.

See [`backlog.md`](./backlog.md) for upcoming `v2` task candidates.
