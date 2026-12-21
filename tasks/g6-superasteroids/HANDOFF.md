# SuperAsteroids — From-Scratch Engineering Handoff

> **Goal:** Build a complete, playable, polished arcade space shooter (**SuperAsteroids**) in Python (`pygame-ce`) from scratch in an empty directory, backed by a fast, hermetic headless `pytest` suite.
>
> Inspired by [scorbo2/SuperAsteroids](https://github.com/scorbo2/SuperAsteroids). This specification is 100% self-contained: do not rely on external art, audio, or internet assets.

---

## 1. Tech Stack & Project Layout

- **Language:** Python 3.11+
- **Runtime dependency:** `pygame-ce` (the only runtime dependency)
- **Dev/test dependency:** `pytest`
- **Packaging:** Provide a clean `pyproject.toml` so `uv run` or `pip install -e ".[dev]"` works out of the box, plus `python -m superasteroids` as the main entry point.
- **No external media files:** Render all sprites, particles, starfield, and UI procedurally with `pygame` geometry/fonts, and synthesize all sound effects procedurally in Python (PCM buffers via `array`/`struct` + `math` loaded into `pygame.mixer.Sound`).

Recommended package structure (keep simulation cleanly separated from rendering/audio so tests run headless and fast):

```text
pyproject.toml
README.md
superasteroids/
  __init__.py
  __main__.py          # CLI argument parsing & app launch
  constants.py         # Screen size, physics, fuel, weapon, scoring constants
  entities.py          # Ship, Asteroid, UFO, Projectiles, Pickups, Particles
  fuel.py              # Fuel tank math, clamping, HUD color bands, latched warnings
  weapons.py           # 5-weapon persistent arsenal, levels 1–5, holstered recharge
  engine.py            # Fixed-step simulation, collisions, waves, stats, debug spawns
  audio.py             # Procedural retro SFX synthesizer + mute/nosound handling
  hud.py               # Score, wave, lives, dynamic fuel gauge, weapon rack, banners
  render.py            # Vector/geometric entity & Help screen icon renderers
  app.py               # Pygame loop, Title / Help / Playing / Pause / GameOver states
tests/
  conftest.py          # Sets SDL_VIDEODRIVER=dummy and SDL_AUDIODRIVER=dummy
  test_fuel.py
  test_weapons.py
  test_engine.py
  test_hud.py
  test_cli.py
```

---

## 2. Core Gameplay Loop

- **Arena:** `1280x720` default window (60 FPS target, fixed-timestep simulation with `dt` clamped to prevent tunneling). Subtle dark-space background with twinkling parallax/static stars.
- **Screen Wrap:** Ship, asteroids, projectiles (except instant beams), fuel pods, and pickups wrap cleanly across all four screen edges.
- **Player Ship:**
  - Crisp vector triangle ship with engine thrust flame particles when thrusting.
  - Controls:
    - `LEFT` / `RIGHT` (or `A` / `D`): rotate
    - `UP` (or `W`): thrust (consumes fuel; disabled when fuel is `0`)
    - `SPACE`: fire active weapon
    - `1`–`5`: select unlocked weapon directly
    - `TAB` / `SHIFT+TAB`: cycle next / previous unlocked weapon
    - `P` or `ESC`: pause / resume (or back from Help)
    - `F2`: toggle mute
  - **Flight Modes:**
    - Default **Arcade mode:** gentle velocity damping (`drag`) and max speed cap for tight, fun control.
    - `--newtonian` mode: zero drag (true frictionless inertia) while still keeping a sane safety speed cap.
  - **Lives & Respawn:** Start with `3` lives. On collision with an asteroid, UFO, or UFO shot, lose 1 life, spawn explosion particles, reset ship to center with `2.5s` visible blink invulnerability, and ensure hazards do not immediately kill the player on spawn.
- **Splitting Asteroids & Waves:**
  - Three sizes: **Large** (`radius ~42`, `20 pts`) → splits into `2` **Medium** (`radius ~24`, `50 pts`) → splits into `2` **Small** (`radius ~13`, `100 pts`) → destroyed.
  - Each asteroid has a procedurally jagged polygon outline and slow rotation.
  - Clearing all asteroids advances to the next **Wave** (`wave += 1`), spawns progressively more asteroids at a safe minimum radius from the player (`>= 180 px`), and awards a small wave-clear fuel bonus (`+15%` of max tank, clamped to `FUEL_MAX`).
- **Armored Enemy UFO Saucer:**
  - Enters periodically during waves (and on demand via `U` in `--debug`), drifting across the arena while periodically firing aimed plasma shots toward the player (with slight inaccuracy so it is dodgeable).
  - Takes multiple hits (`3 HP` base, scales slightly with wave) with a brief hit flash and mini health bar above the saucer.
  - Destroying a UFO awards `250 pts` and guarantees a pickup drop (Fuel Pod or Weapon Pickup).

---

## 3. Fuel Economy, Dynamic Gauge & Latched Warnings

Implement the fuel system carefully — this is a core mechanic and a primary test target:

- **Tank & Clamping:**
  - `FUEL_MAX = 600.0` units.
  - Thrusting drains fuel continuously (e.g., `24.0` units/second, tunable in `constants.py`).
  - **Strict invariant:** Fuel MUST always stay clamped to `[0.0, FUEL_MAX]`. Never allow negative fuel or values above `FUEL_MAX`.
  - When `fuel == 0.0` (and `--no-fuel` is not set), thrust input produces no acceleration and no flame; rotation and firing still work so the player can fight or drift into a Fuel Pod.
  - **Fuel Pods:** Dropped probabilistically (~20%) from destroyed asteroids and reliably from UFOs. Drifting glowing green canister; collecting one restores `+60.0` units (`10%` of `FUEL_MAX`), clamped to `FUEL_MAX`.
- **Dynamic HUD Fuel Bar Colors (`fuel_bar_colors(fraction)`):**
  - Clamp the rendered `fraction` to `[0.0, 1.0]`.
  - Both the **foreground fill** AND the **dark trough background** shift together by band (trough uses the band's bright channel scaled to `64/255` so the bar always preserves contrast):
    - `fraction > 0.25`: Bright Green `(0, 230, 64)` on Dark Green `(0, 64, 16)`
    - `0.10 <= fraction <= 0.25`: Bright Yellow `(245, 215, 0)` on Dark Yellow `(64, 56, 0)`
    - `fraction < 0.10`: Bright Red `(240, 45, 45)` on Dark Red `(64, 12, 12)`
- **Latched Downward Warning Cues (with Hysteresis):**
  - Three warning events fire ONLY on **downward threshold crossings**:
    1. `fuel_low`: crossing below `25%` (`< 150.0`) → HUD banner `"LOW FUEL"` + warning tone
    2. `fuel_critical`: crossing below `10%` (`< 60.0`) → HUD banner `"CRITICAL FUEL"` + urgent double-beep tone
    3. `fuel_depleted`: reaching `0.0` → HUD banner `"FUEL DEPLETED"` + descending power-down tone
  - **Hysteresis / Rearm Rule (`FUEL_WARNING_REARM_FRACTION = 0.02`, i.e., `12.0` units):**
    - Once a warning fires, it latches **muted** and MUST NOT fire again until fuel climbs at least `+2%` (`+12.0` units) **above** that threshold (for `depleted`, climbs to `>= 12.0`).
    - Refueling upward is always **silent** for warnings (it plays only the pickup chime, never a warning).
    - Example: drop below 25% (`fuel_low` fires once) → hover/feather around 24.5% (no spam) → pick up a `+60` fuel pod (jumps above 27%, re-arms `fuel_low`) → burn below 25% again (`fuel_low` fires a second time).

---

## 4. 5-Weapon Persistent Arsenal

Players **keep every weapon they unlock** (never lose unlocked weapons on switching or picking up a different weapon). Every weapon has **Levels 1–5** and an independent **charge meter (`0.0` to `1.0`)**.

- **Holstered Recharge Invariant:** ALL unlocked weapons recharge automatically over time, even when NOT currently selected.
- **Upgrading:** Picking up a weapon pickup for a locked weapon unlocks it at `Level 1`. Picking up a weapon already unlocked upgrades it (`level = min(5, level + 1)`) and tops up its charge.
- **The 5 Weapons:**
  1. **`1` Cannon (`C`, Yellow `#FFD700`, unlocked at start at L1):**
     - Rapid square plasma bolts. Low charge cost, fast recharge.
     - L1: single bolt · L2: 2-bolt tight spread · L3: 3-bolt fan · L4: 4-bolt fast fan · L5: 5-bolt wide spread.
  2. **`2` Laser (`L`, Light Blue `#55E6FF`):**
     - Instant high-energy beam along ship heading that stops on the **first** asteroid or UFO hit, dealing heavy damage (`1 + level // 2`) with a brief glowing beam flash (`0.14s`). Higher levels increase beam width and recharge speed.
  3. **`3` Ramming Shield (`S`, Red `#FF4D4D`):**
     - Activates a bright energy ring around the ship for `1.5s + 0.35s * level`. Destroys asteroids on contact (triggering normal splits/score) and blocks enemy UFO projectiles without hurting the player.
  4. **`4` Shrapnel Mine (`M`, Orange-Brown `#D9822B`):**
     - Drops a blinking proximity mine in space (`0.5s` arming delay). When any asteroid or UFO enters proximity radius (or after lifetime expires), it detonates into an `8 + 2*(level - 1)`-way shrapnel burst. At **Level 5**, player ship is immune to own mine shrapnel.
  5. **`5` Homing Missile (`H`, Dodger Blue `#1E90FF`):**
     - Launches a rocket with thruster trail that steers smoothly toward the nearest asteroid or UFO and explodes on impact with small splash radius. Higher levels increase turn rate, speed, and fire dual missiles at L4–L5.
- **HUD Weapon Rack:** Render a compact bottom-center or bottom-left bar showing slots `1`–`5`, each weapon's color/letter (`C/L/S/M/H`), active highlight border, level badge (`L1`–`L5`), and live charge bar (dimmed if locked).

---

## 5. Screens, Audio & CLI Flags

### Screens
1. **Title Screen:** Bold `SUPER ASTEROIDS` logo, live drifting background asteroids, controls summary, `ENTER` to Start, `H` for Help, `ESC` to Quit.
2. **Help Screen (`H`):** Clean one-screen visual reference that draws the **actual ship, asteroid, UFO, fuel pod, and 5 weapon pickup icons** using the real `render.py` drawing functions alongside concise descriptions and key bindings (`ESC` or `H` returns).
3. **Playing HUD:** Top bar with Score, Wave, Lives (ship icons), and the dynamic Fuel Gauge + latched warning banner; bottom weapon rack; subtle corner badge if `--debug`, `--cheat`, `--newtonian`, or `--no-fuel` is active.
4. **Pause Overlay (`P` / `ESC`):** Clean semi-transparent overlay with `P/ESC` Resume and `Q` Return to Title.
5. **Game Over Screen:** Final Score, Wave Reached, Shots Fired, Shots Hit, Hit Rate (`%`), `ENTER` to Play Again, `ESC` for Title.

### Procedural Audio (`audio.py`)
- Synthesize short, crisp retro sounds at startup (16-bit mono PCM via `pygame.mixer.Sound`): cannon shot, laser zap, shield activation, mine detonation, missile launch, asteroid explosion, pickup chime, and distinct tones for `fuel_low`, `fuel_critical`, `fuel_depleted`.
- Must degrade gracefully if `pygame.mixer` cannot initialize (e.g., headless environments or `--nosound`). `F2` toggles mute at any time.

### Required CLI Flags (`python -m superasteroids [flags]`)
- `--test`: Boot to the Title screen, run the real render/event loop for ~250ms, and exit cleanly with status code `0`.
- `--debug`: Enable live debug hotkeys during gameplay:
  - `F`: spawn a Fuel Pod near the player
  - `U`: spawn an Enemy UFO
  - `C` / `L` / `S` / `M` / `H`: spawn Cannon / Laser / Shield / Mine / Homing Missile pickup nearby
  - `K`: drain `20%` of `FUEL_MAX` immediately (useful for testing fuel colors & warnings on demand)
- `--cheat`: Start with all 5 weapons unlocked at Level 5.
- `--no-fuel`: Disable fuel consumption (tank stays full).
- `--newtonian`: Enable frictionless Newtonian flight physics.
- `--nosound`: Disable audio mixer initialization.

---

## 6. Automated Headless Test Suite (`pytest`)

`tests/conftest.py` MUST set:
```python
import os
os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
```
before importing `pygame`.

Write thorough, deterministic unit & integration tests covering at least:
1. **Fuel invariants (`test_fuel.py`):**
   - Drain on thrust, strict clamping (`fuel >= 0.0` even on huge `dt`, `fuel <= FUEL_MAX` on over-refuel).
   - Zero-fuel prevents thrust acceleration while still allowing rotation and firing.
   - `--no-fuel` keeps fuel unchanged under thrust.
   - Exact downward crossing triggers for `fuel_low` (`<25%`), `fuel_critical` (`<10%`), `fuel_depleted` (`== 0`), `2%` hysteresis preventing repeat spam on wobble, re-arm after `+60` fuel pod, and silent upward refuel.
2. **HUD fuel colors (`test_hud.py`):**
   - `>25%` returns green fill + dark green trough, `10%–25%` inclusive returns yellow + dark yellow, `<10%` returns red + dark red, and negative/over-1 fractions clamp cleanly without errors.
   - Help screen and HUD render cleanly to a dummy `pygame.Surface` without raising exceptions.
3. **Weapons & Arsenal (`test_weapons.py`):**
   - Starting state has Cannon L1 unlocked.
   - Unlocking & upgrading each weapon (`1–5`) caps at Level 5, never erases other unlocked weapons.
   - Switching via `1–5` and `TAB`/`SHIFT+TAB` skips locked weapons.
   - Firing drains active weapon charge; switching away allows the **holstered** weapon to recharge over `dt`.
   - Each of the 5 weapons produces its expected effect (Cannon fan spread scales with level, Laser stops on first target, Shield destroys asteroid & blocks UFO shot, Mine arms & bursts shrapnel with L5 self-immunity, Homing Missile turns toward nearest target).
4. **Core Engine (`test_engine.py`):**
   - Asteroid split chain (`Large → 2 Medium → 2 Small → 0`) and exact score accumulation.
   - Screen wrap-around across all 4 edges.
   - Arcade drag slows drifting ship; `--newtonian` preserves velocity magnitude.
   - UFO takes multi-hit damage, fires projectiles, drops pickup on death.
   - Game-over stats accurately track `shots_fired`, `shots_hit`, and `accuracy` (including `0` shots safe divide).
5. **CLI Smoke Test (`test_cli.py`):**
   - Subprocess run of `python -m superasteroids --test --nosound` exits with code `0` in `< 5` seconds.

---

## 7. Definition of Done

Before finishing, you MUST run and verify ALL of the following with zero failures:

```bash
python -m pytest tests -v
python -m superasteroids --test --nosound
```

Also verify `README.md` documents installation, controls, weapons, and CLI flags cleanly. Do not leave placeholder `TODO`s, stubbed weapons, or skipped tests.
