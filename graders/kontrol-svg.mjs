import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const svgPath = process.argv[2];
if (!svgPath) {
  console.error("Kullanım: node graders/kontrol-svg.mjs <model.svg>");
  process.exit(2);
}

const rawInput = fs.readFileSync(svgPath, "utf8");
const fence = rawInput.match(/```(?:svg|xml)?\s*\n([\s\S]*?)```/i);
const svgText = (fence ? fence[1] : rawInput).replace(/^\uFEFF/, "").trim();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sezai-svg-check-"));
const cleanSvgPath = path.join(tmpDir, "candidate.svg");
fs.writeFileSync(cleanSvgPath, svgText, "utf8");

const checks = [];
const add = (name, pass, detail = "") => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "GEÇTİ " : "KALDI "} — ${name}${detail ? ` (${detail})` : ""}`);
};

// 1-4: Strict XML parsing, active content rejection, exact source palette (including <style> and inline style)
const pyAudit = `
import sys, re, json
import xml.etree.ElementTree as ET

ALLOWED_HEX = {"#000000", "#ffd700", "#f5f5f5", "#2a2a2a", "#555555"}
SAFE_KEYWORDS = {"none", "transparent", "currentcolor", "inherit"}
COLOR_ATTRS = {"fill", "stroke", "stop-color", "flood-color", "lighting-color", "color"}
FORBIDDEN_TAGS = {"script", "foreignobject", "image", "text", "tspan", "textpath", "iframe", "object", "embed", "audio", "video", "animate", "set"}

res = {
    "xml_ok": False, "xml_err": "",
    "viewbox": "", "viewbox_ok": False,
    "first_bg_ok": False, "first_bg_detail": "",
    "active_or_ext": [],
    "text_tags": 0,
    "bad_colors": [],
    "used_colors": []
}

try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        src = f.read()
    root = ET.fromstring(src)
    res["xml_ok"] = True
except Exception as e:
    res["xml_err"] = str(e)
    print(json.dumps(res))
    sys.exit(0)

def local(tag):
    return tag.split("}", 1)[-1].lower()

if local(root.tag) != "svg":
    res["xml_ok"] = False
    res["xml_err"] = f"Root tag is <{local(root.tag)}>, expected <svg>"
    print(json.dumps(res))
    sys.exit(0)

vb = (root.attrib.get("viewBox") or root.attrib.get("viewbox") or "").strip()
res["viewbox"] = vb
res["viewbox_ok"] = re.sub(r"\\s+", " ", vb) == "0 0 1280 720"

def norm_hex(c):
    c = c.strip().lower()
    if re.fullmatch(r"#[0-9a-f]{3}", c):
        return f"#{c[1]*2}{c[2]*2}{c[3]*2}"
    if re.fullmatch(r"#[0-9a-f]{6}", c):
        return c
    return None

used = set()
bad = set()

def check_color_val(val, ctx):
    v = val.strip().lower()
    if not v or v in SAFE_KEYWORDS or v.startswith("url(#"):
        return
    nh = norm_hex(v)
    if nh:
        used.add(nh)
        if nh not in ALLOWED_HEX:
            bad.add(f"{ctx}:{nh}")
    else:
        bad.add(f"{ctx}:{v}")

def check_css(css_text, ctx):
    if re.search(r"@import|https?://|javascript:|data:", css_text, re.I):
        res["active_or_ext"].append(f"{ctx}:external_or_import")
    for m in re.finditer(r"([a-zA-Z-]+)\\s*:\\s*([^;}{]+)", css_text):
        prop, val = m.group(1).strip().lower(), m.group(2).strip()
        if prop in COLOR_ATTRS:
            check_color_val(val, f"{ctx}.{prop}")

# Find first visual shape
SHAPE_TAGS = {"rect", "circle", "ellipse", "line", "polygon", "polyline", "path"}
first_shape = None
for elem in root.iter():
    t = local(elem.tag)
    if t in {"text", "tspan", "textpath"}:
        res["text_tags"] += 1
    if t in FORBIDDEN_TAGS and t not in {"text", "tspan", "textpath"}:
        res["active_or_ext"].append(f"<{t}>")
    if t == "style" and elem.text:
        check_css(elem.text, "style_tag")
    for k, v in elem.attrib.items():
        lk = local(k)
        if lk.startswith("on"):
            res["active_or_ext"].append(f"attr:{lk}")
        if lk in {"href", "src"} and not v.strip().startswith("#"):
            res["active_or_ext"].append(f"{lk}:{v[:30]}")
        if re.search(r"javascript:|https?://", v, re.I) and "www.w3.org" not in v:
            res["active_or_ext"].append(f"{lk}:uri")
        if lk == "style":
            check_css(v, f"<{t}>.style")
        elif lk in COLOR_ATTRS:
            check_color_val(v, f"<{t}>.{lk}")
    if first_shape is None and t in SHAPE_TAGS:
        first_shape = elem

if first_shape is not None and local(first_shape.tag) == "rect":
    x = float(first_shape.attrib.get("x", "0").replace("px", "") or 0)
    y = float(first_shape.attrib.get("y", "0").replace("px", "") or 0)
    w_raw = first_shape.attrib.get("width", "0").strip()
    h_raw = first_shape.attrib.get("height", "0").strip()
    w_ok = w_raw == "100%" or (re.fullmatch(r"[\\d.]+(?:px)?", w_raw) and float(w_raw.replace("px", "")) >= 1280)
    h_ok = h_raw == "100%" or (re.fullmatch(r"[\\d.]+(?:px)?", h_raw) and float(h_raw.replace("px", "")) >= 720)
    fill = first_shape.attrib.get("fill", "")
    if not fill and "style" in first_shape.attrib:
        fm = re.search(r"fill\\s*:\\s*([^;]+)", first_shape.attrib["style"], re.I)
        fill = fm.group(1) if fm else ""
    fill_ok = norm_hex(fill) == "#000000"
    res["first_bg_ok"] = (x == 0 and y == 0 and w_ok and h_ok and fill_ok)
    res["first_bg_detail"] = f"rect({x},{y},{w_raw}x{h_raw},fill={fill})"
else:
    res["first_bg_detail"] = f"first=<{local(first_shape.tag) if first_shape is not None else 'none'}>"

res["bad_colors"] = sorted(bad)
res["used_colors"] = sorted(used)
print(json.dumps(res))
`;

const audit = JSON.parse(execFileSync("python3", ["-c", pyAudit, cleanSvgPath], { encoding: "utf8" }));

add("1. Geçerli XML & viewBox='0 0 1280 720'", audit.xml_ok && audit.viewbox_ok, audit.xml_ok ? audit.viewbox : audit.xml_err);
add("2. İlk şekil tam tuval #000000 dikdörtgen", audit.first_bg_ok, audit.first_bg_detail);
add(
  "3. Sıfır <text>, sıfır betik/aktif içerik ve dış kaynak",
  audit.text_tags === 0 && audit.active_or_ext.length === 0,
  `text=${audit.text_tags}, yasak=${audit.active_or_ext.length ? audit.active_or_ext.join(", ") : "yok"}`
);
add(
  "4. Kesin 5 renk paleti (#000000, #FFD700, #F5F5F5, #2A2A2A, #555555)",
  audit.bad_colors.length === 0 && audit.used_colors.includes("#000000") && audit.used_colors.includes("#ffd700"),
  audit.bad_colors.length ? `izinsiz: ${audit.bad_colors.join(", ")}` : `kullanılan: ${audit.used_colors.join(", ")}`
);

// 5. Offline 1280x720 rasterization + pixel inspection of x > 880 && y > 440
const findCmd = (candidates) => {
  for (const c of candidates) {
    if (c.startsWith("/") && fs.existsSync(c)) return c;
    try {
      const p = execFileSync("which", [c], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (p) return p;
    } catch {}
  }
  return null;
};

const pngPath = path.join(tmpDir, "render_1280x720.png");
let rendererUsed = null;
let renderErr = "";

if (audit.xml_ok && audit.active_or_ext.length === 0) {
  const rsvg = findCmd(["rsvg-convert"]);
  const resvg = findCmd(["resvg"]);
  const inkscape = findCmd(["inkscape"]);
  const chrome = findCmd([
    "google-chrome",
    "chromium",
    "chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]);

  try {
    if (rsvg) {
      execFileSync(rsvg, ["-w", "1280", "-h", "720", "-o", pngPath, cleanSvgPath], { stdio: "pipe", timeout: 15000 });
      rendererUsed = "rsvg-convert";
    } else if (resvg) {
      execFileSync(resvg, ["-w", "1280", "-h", "720", cleanSvgPath, pngPath], { stdio: "pipe", timeout: 15000 });
      rendererUsed = "resvg";
    } else if (inkscape) {
      execFileSync(inkscape, [cleanSvgPath, "-w", "1280", "-h", "720", "-o", pngPath], { stdio: "pipe", timeout: 20000 });
      rendererUsed = "inkscape";
    } else if (chrome) {
      const htmlPath = path.join(tmpDir, "wrapper.html");
      const b64 = Buffer.from(svgText, "utf8").toString("base64");
      fs.writeFileSync(
        htmlPath,
        `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;"><style>html,body{margin:0;padding:0;width:1280px;height:720px;overflow:hidden;background:#000;}img{display:block;width:1280px;height:720px;}</style></head><body><img src="data:image/svg+xml;base64,${b64}"></body></html>`,
        "utf8"
      );
      execFileSync(
        chrome,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          "--hide-scrollbars",
          "--window-size=1280,720",
          `--screenshot=${pngPath}`,
          `file://${htmlPath}`,
        ],
        { stdio: "pipe", timeout: 20000 }
      );
      rendererUsed = path.basename(chrome);
    } else {
      renderErr = "çevrimdışı SVG rasterleştirici bulunamadı (rsvg-convert/resvg/chrome)";
    }
  } catch (e) {
    renderErr = e.message;
  }
} else {
  renderErr = "ön kontroller geçmediği için rasterleştirme atlandı";
}

if (rendererUsed && fs.existsSync(pngPath)) {
  const rawRgb = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", pngPath, "-vf", "scale=1280:720", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 1280 * 720 * 3 + 1024 }
  );
  let badPixels = 0;
  let minX = 9999, maxX = -1, minY = 9999, maxY = -1;
  for (let y = 441; y < 720; y++) {
    for (let x = 881; x < 1280; x++) {
      const idx = (y * 1280 + x) * 3;
      const r = rawRgb[idx], g = rawRgb[idx + 1], b = rawRgb[idx + 2];
      if (r !== 0 || g !== 0 || b !== 0) {
        badPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  add(
    `5. Çevrimdışı 1280x720 piksel testi: x>880 ve y>440 saf #000000 (${rendererUsed})`,
    badPixels === 0,
    badPixels === 0 ? "0 ihlal pikseli" : `${badPixels} siyah-dışı piksel [${minX}..${maxX}, ${minY}..${maxY}]`
  );
} else {
  add("5. Çevrimdışı 1280x720 piksel testi: x>880 ve y>440 saf #000000", false, renderErr);
}

fs.rmSync(tmpDir, { recursive: true, force: true });

const passed = checks.filter((c) => c.pass).length;
const gateOk = passed === checks.length;
console.log(`\nTeknik Kapı (G4) : ${gateOk ? "GEÇTİ" : "KALDI"} (${passed}/${checks.length}) — NOT: Genel /20 (0–5 rubrik × 4) puan kör galeriyle ayrı verilir.`);
process.exit(gateOk ? 0 : 1);
