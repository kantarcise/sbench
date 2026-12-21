#!/usr/bin/env node
/**
 * sbench G6 Automated Gate — SuperAsteroids From-Scratch Verifier
 *
 * Usage:
 *   node graders/kontrol-g6.mjs <path-to-generated-project> [--python /path/to/python] [--json]
 *
 * Checks:
 *   1. Required project structure (pyproject.toml, README.md, superasteroids/, tests/conftest.py)
 *   2. Hermetic headless SDL configuration in tests/conftest.py
 *   3. Presence of all required CLI flags (--test, --debug, --cheat, --no-fuel, --newtonian, --nosound)
 *   4. Headless pytest suite execution (0 failed, 0 skipped, >= 10 tests collected)
 *   5. Subprocess smoke boot: `python -m superasteroids --test --nosound` exits 0 in < 5s
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
let projectDir = null;
let explicitPython = null;
let jsonOut = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--python" && args[i + 1]) {
    explicitPython = args[++i];
  } else if (args[i] === "--json") {
    jsonOut = true;
  } else if (!args[i].startsWith("--") && !projectDir) {
    projectDir = path.resolve(args[i]);
  }
}

if (!projectDir) {
  console.error("Usage: node graders/kontrol-g6.mjs <project-dir> [--python <bin>] [--json]");
  process.exit(2);
}

if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
  console.error(`Directory not found: ${projectDir}`);
  process.exit(2);
}

function pickPython(dir) {
  if (explicitPython) return { cmd: explicitPython, prefixArgs: [] };
  const venvPy = path.join(dir, ".venv", "bin", "python");
  if (fs.existsSync(venvPy)) return { cmd: venvPy, prefixArgs: [] };
  const uvCheck = spawnSync("uv", ["--version"], { stdio: "ignore" });
  if (uvCheck.status === 0 && fs.existsSync(path.join(dir, "pyproject.toml"))) {
    return { cmd: "uv", prefixArgs: ["run", "python"] };
  }
  return { cmd: "python3", prefixArgs: [] };
}

function collectFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__pycache__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, exts));
    else if (!exts || exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

const checks = [];
function record(name, pass, detail) {
  checks.push({ name, pass, detail });
}

// 1. Structure check
const requiredPaths = [
  "pyproject.toml",
  "README.md",
  "superasteroids/__init__.py",
  "superasteroids/__main__.py",
  "tests/conftest.py",
];
const missing = requiredPaths.filter((p) => !fs.existsSync(path.join(projectDir, p)));
const pyFiles = collectFiles(path.join(projectDir, "superasteroids"), [".py"]);
const testFiles = collectFiles(path.join(projectDir, "tests"), [".py"]).filter((f) =>
  path.basename(f).startsWith("test_")
);
record(
  "Project layout",
  missing.length === 0 && pyFiles.length >= 4 && testFiles.length >= 3,
  missing.length
    ? `Missing: ${missing.join(", ")}`
    : `${pyFiles.length} package modules, ${testFiles.length} test files`
);

// 2. Headless conftest check
const conftestPath = path.join(projectDir, "tests/conftest.py");
const conftestText = fs.existsSync(conftestPath) ? fs.readFileSync(conftestPath, "utf8") : "";
const hasHeadless =
  conftestText.includes("SDL_VIDEODRIVER") &&
  conftestText.includes("dummy") &&
  conftestText.includes("SDL_AUDIODRIVER");
record(
  "Headless SDL conftest",
  hasHeadless,
  hasHeadless ? "SDL_VIDEODRIVER & SDL_AUDIODRIVER set to dummy" : "Missing dummy SDL driver setup in tests/conftest.py"
);

// 3. CLI flags check across package source
const allPkgSrc = pyFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const requiredFlags = ["--test", "--debug", "--cheat", "--no-fuel", "--newtonian", "--nosound"];
const missingFlags = requiredFlags.filter((f) => !allPkgSrc.includes(f));
record(
  "Required CLI flags",
  missingFlags.length === 0,
  missingFlags.length ? `Missing flags in source: ${missingFlags.join(", ")}` : "All 6 CLI flags declared"
);

// 4. Run headless pytest
const runner = pickPython(projectDir);
const env = {
  ...process.env,
  SDL_VIDEODRIVER: "dummy",
  SDL_AUDIODRIVER: "dummy",
  PYGAME_HIDE_SUPPORT_PROMPT: "1",
};

const pytestStart = Date.now();
const pytestRes = spawnSync(runner.cmd, [...runner.prefixArgs, "-m", "pytest", "tests", "-v"], {
  cwd: projectDir,
  env,
  encoding: "utf8",
  timeout: 120_000,
});
const pytestMs = Date.now() - pytestStart;
const pytestOut = `${pytestRes.stdout || ""}\n${pytestRes.stderr || ""}`;
const passedMatch = pytestOut.match(/(\d+)\s+passed/);
const failedMatch = pytestOut.match(/(\d+)\s+failed/);
const skippedMatch = pytestOut.match(/(\d+)\s+skipped/);
const passedCount = passedMatch ? Number(passedMatch[1]) : 0;
const failedCount = failedMatch ? Number(failedMatch[1]) : 0;
const skippedCount = skippedMatch ? Number(skippedMatch[1]) : 0;
const pytestPass = pytestRes.status === 0 && passedCount >= 10 && failedCount === 0 && skippedCount === 0;
record(
  "Headless pytest suite",
  pytestPass,
  `exit=${pytestRes.status}, passed=${passedCount}, failed=${failedCount}, skipped=${skippedCount} (${(pytestMs / 1000).toFixed(2)}s)`
);

// 5. Subprocess smoke test (--test --nosound)
const bootStart = Date.now();
const bootRes = spawnSync(runner.cmd, [...runner.prefixArgs, "-m", "superasteroids", "--test", "--nosound"], {
  cwd: projectDir,
  env,
  encoding: "utf8",
  timeout: 10_000,
});
const bootMs = Date.now() - bootStart;
const bootPass = bootRes.status === 0 && bootMs < 5000;
record(
  "CLI smoke boot (--test --nosound)",
  bootPass,
  `exit=${bootRes.status}, elapsed=${bootMs}ms${bootRes.stderr ? `, stderr=${bootRes.stderr.trim().slice(0, 120)}` : ""}`
);

const passedGates = checks.filter((c) => c.pass).length;
const allPassed = passedGates === checks.length;

const summary = {
  task: "G6",
  projectDir,
  runner: [runner.cmd, ...runner.prefixArgs].join(" "),
  passedGates,
  totalGates: checks.length,
  allPassed,
  checks,
};

if (jsonOut) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`\nsbench G6 Gate — ${projectDir}`);
  console.log(`Runner: ${summary.runner}\n`);
  for (const c of checks) {
    console.log(`  [${c.pass ? "PASS" : "FAIL"}] ${c.name} — ${c.detail}`);
  }
  console.log(`\nResult: ${passedGates}/${checks.length} automated gates ${allPassed ? "PASSED" : "FAILED"}\n`);
}

process.exit(allPassed ? 0 : 1);
