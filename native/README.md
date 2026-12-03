# Return64 Native

It is the Return64 console built as a **native C program**, with no browser or JavaScript, with **official Lua 5.3 embedded**.

- It runs the **same games** as the web version, unchanged: same Lua, same functions (`gl*`, 2D, images, sound) and same `.r64` cartridges.
- It is meant to run on an **Orange Pi Zero 3** with a minimal Linux that boots straight into the console.

```
game.lua + game/*.png ──► r64n build ──► game.r64 (v6: R64 ASM, without the code) ──► r64n run
                                  │
                      official Lua 5.3 compiler ──► bytecode ──► R64 ASM (see CPU.md)
```

When running, the console converts the R64 ASM to Lua bytecode and **verifies all of it** before running it.
The web version's v5 cartridges (with the Lua code) run too. Older cartridges (v2 to v4, with the 64-color palette)
are no longer supported: rebuild them from their `.lua`.

**Colors:** colors are 32-bit **0xRRGGBBAA** (8 bits per channel plus alpha, `0xFF0000FF` is opaque red,
`0xFF000080` half-transparent red, `TRANSPARENT` = `0x00000000`). Everything blends with full 0-255 alpha:
2D, images, sprites, text and 3D.

## Virtual hardware

| Component | Specification |
|---|---|
| CPU | **R64 CPU** at **12 MHz** (200,000 cycles per frame): official Lua 5.3 translated to R64 ASM, with the cycle cost of each instruction (see `CPU.md`) |
| RAM | **16 MB** for the program. It is a real limit: going over gives "not enough memory" |
| VRAM | **64 MB** for the cartridge images (4 bytes per pixel) and the meshes of `glMkMesh` and `glModel` (40 bytes per triangle, 24 more with UV, 12 more with vertex light and 12 more with its animated part). Going over gives "out of VRAM" |
| Cartridge | `.r64` of up to **16 MB**: **R64 ASM** (v6, without the source code) or Lua code (v5, the web's), plus RGBA images, models, title, resolution and CRC32 |
| GPU | up to **640×480**, 32-bit color with alpha blending, **100,000 triangles per frame** with its own budget (the CPU does not pay per triangle). Z-buffered triangles, perspective-correct textures, fog, sprites and text (the console's 3×5 font or custom fonts from a PNG with `font`) |
| Sound | 8 voices: square, triangle, sawtooth, sine and noise, or recorded `.wav` sounds (`sfx`) |
| Saves | `savedata` / `loaddata` in `game.sav` |

**Speed:** each instruction and each console function charges its cycles (`ADD` 1, `CALL` 10, `glMesh` 20…). If a frame goes over 200,000:
- the game **is paused in the middle of the frame** and continues on the next refresh, so it slows down, like on a real console;
- an infinite loop leaves the console hung at 100 % CPU, without breaking the emulator.

The virtual GPU has its own budget: if a frame sends more than 100,000 triangles, it lasts as many frames as the GPU needs.

`r64n test` reports the CPU, GPU, RAM and VRAM each game uses.

**Safe environment:**
- Games have the Lua standard library (`string`, `table`, `math`, `coroutine`, `utf8`, and `os.time` / `os.clock`), but they **cannot** touch files or the system (`io`, `os.execute`, `require`, `debug` and `dofile` do not exist).
- `load` only accepts text: never binary bytecode, which could corrupt the console.
- The console functions (`cls`, `glPop`, `beep`…) cannot be replaced: `glPop = 5` is an error.

## Usage

```bash
make                 # r64n with a window (needs SDL2: brew install sdl2 / apt install libsdl2-dev)
make headless        # r64n-headless, without a window
make test            # automated tests

./r64n run ../examples/05_dungeon.lua         # play straight from the code (F11 fullscreen, Esc quits)
./r64n build ../examples/02_tunnel.lua        # -> ../examples/02_tunnel.r64 (v6, R64 ASM)
./r64n build game.lua --source                # v5 cartridge with the code (it can be opened and edited in the web IDE)
./r64n dump ../examples/02_tunnel.r64         # disassembles the R64 ASM
./r64n run ../examples/roms/02_tunnel.r64             # cartridges made by the web version
./r64n test ../examples/03_forest.lua --frames 300 --press UP --png shot.png
./r64n test ../examples/06_bounce.lua --press B --press2 UP --keys i --type "Hello"   # player 2, keys and text
./r64n run game.lua --hz 3000000              # try how it runs with a CPU 4 times slower
./r64n run game.lua --software                # draw without a GPU (the reference renderer)
./r64n run game.lua --no-sound                # play without sound
./r64n run game.lua --meters                  # with the CPU and GPU bars (F3 shows or hides them)
./r64n run game.lua --strict                  # going over the CPU or GPU budget is an error with the line
./r64n run game.lua --scale 3 --fullscreen    # window scale and fullscreen
./r64n test game.lua --gpu --png gpu.png      # screenshot with the OpenGL renderer (to compare with the software one)
```

**Renderers:** `r64n run` draws with **OpenGL** (ES 2.0 on Linux and on the board, 2.1 on macOS) if there is a GPU, and in software otherwise. Both give the same image: the software renderer is the reference, and the tests compare the two (`tests/compare.js`, up to 1 % different pixels because of triangle edges).
- **3D** goes to the GPU: each mesh is uploaded once and a *shader* computes per-face light and fog, back-face culling and textures with crisp pixels, with the same formulas as the software renderer. With `glSmooth(true)` (Gouraud) the light is computed per vertex with the smooth normal of each corner (edges sharper than 60° stay hard) and interpolated; the vertices carry both normals, so it costs the GPU nothing extra. Meshes with vertex light (`glMkMesh(data, uv, light, anim)`, baked r, g, b per corner from 0 to 2; `glMesh`'s `k` multiplies it, or only the animated part `anim` if there is one) carry it in each vertex and are lit and clamped per pixel, like the software renderer; they always use their own buffer (never the batch).
- Small meshes (up to 64 triangles: floors, walls, cubes) are batched and drawn at once; the renderer remembers the OpenGL state already set and only changes what is needed. Small GPUs, like the board's Mali, suffer a lot with each separate draw call.
- **Alpha:** textures are uploaded as RGBA, each triangle carries an RGBA color, pixels with alpha 0 are dropped (no color, no depth) and the rest blend with depth writes on, like the software renderer. Games draw translucent things last, back to front. Palette cartridges draw with blending off, exactly as before.
- **2D** (text, rectangles, sprites) is still drawn in software into a transparent layer (premultiplied alpha), which is composited over the image in the order the game drew. Only the drawn areas are uploaded to the GPU (in bands of 16 rows): a HUD at the bottom moves a third of the screen, not the whole screen.
- On an M1 Mac, 80,000 triangles take 0.36 ms per frame with OpenGL versus 4.1 ms in software. The dungeon with 500 zombies takes 0.48 ms per frame (0.90 before batching).
- **Without the board:** `native/docker/Dockerfile` builds a Debian ARM64 (like the Orange Pi) with SDL2 and Mesa. It builds the console and runs all the tests, including the OpenGL ES renderer ones with llvmpipe (Mesa's software GPU):
  ```bash
  docker build --platform linux/arm64 -t r64-arm64 native/docker
  docker run --rm --platform linux/arm64 -v "$PWD":/r64:ro r64-arm64
  ```
- Only known difference: a triangle that is entirely farther than the end of the fog is not drawn by the software renderer, while OpenGL paints it with the fog color. It only shows if the background is not the fog color.

**In the browser (WebAssembly):** `make web` builds this same console with Emscripten into `../web/native/`, together with the examples as v6 cartridges. With the local server (`npm run serve`) it opens at `http://localhost:8064/web/native/`; `?rom=cartridges/06_bounce.r64` opens another game. It is the same C: official Lua 5.3, R64 CPU with its cycles and slowdown, 16 MB of RAM, 64 MB of VRAM, keyboard, 4 joysticks, sound and saves (in the browser). It draws with WebGL through the same OpenGL ES 2.0 renderer as the board (`src/glr.c`), or in software with `?gl=0` or when the browser has no WebGL; `test/web/native-gl.html` checks that both give the same image.

**Controls:**
- **Player 1:** the keyboard (arrows or WASD; A = Z/Space; B = X; X = C; Y = V; START = Enter) and the first joystick.
- **Players 2 to 4:** each USB joystick that is connected takes the first free player. From Lua they are read with `btn(button, player)`, and `pads()` says how many there are.
- **Full keyboard:** `key("q")` / `keyp("q")` read any key by name (`"a"`…`"z"`, `"0"`…`"9"`, `"space"`, `"enter"`, `"up"`, `"shift"`, `"f1"`…), and `textin()` returns what was typed during the frame, including `ñ` and accents. Esc quits the console, F11 toggles fullscreen and F3 shows the CPU and GPU bars.
- **Budget:** `cpuuse()` and `gpuuse()` say how much of the frame the game has used. If a frame goes over, it slows down and the console warns (`WARNING frame N: CPU 150% ...`, at most once per second); with `--strict` it is an error with the line. See `LANGUAGE.md`, "CPU and GPU budget".

## Measuring the console at its limit: `r64n bench`

The spec rule is that the reference board runs **any valid cartridge** at 60 fps.
`r64n bench` checks it with synthetic cartridges (`bench/`) that push the console to its limit:

```bash
./r64n bench                      # all of bench/, with OpenGL
./r64n bench --software           # with the software renderer
./r64n bench bench/worst_case.lua --frames 600 --seconds 10
```

- **Calibration:** each cartridge reads the global `BENCH` (how much load to generate). First `BENCH` goes up until the frame
  uses ~97 % of what the spec allows: the CPU cycles or the GPU triangles, whichever comes
  first. A cartridge can ask to calibrate with the cycles only with `BENCH_CPU = true`. Then it is measured with `BENCH` fixed.
- **Real times** on this machine, in ms per frame: *emulate* (Lua, 2D in software and OpenGL commands; with
  `--software`, also the 3D) and *GPU* (compositing the 2D and waiting for the GPU to finish). The verdict uses p95:
  OK below 12.5 ms, TIGHT up to 16.7 ms, TOO SLOW if it goes over.

| Cartridge | What it pushes to the limit |
|---|---|
| `cpu_arithmetic`, `cpu_calls`, `cpu_tables`, `cpu_strings` | The CPU (200,000 cycles) with math, calls and metatables, tables and garbage, and strings |
| `draw2d` | The CPU with small 2D all over the screen (text, rectangles, circles, lines) |
| `gpu_cubes` | Thousands of small primitives with their glPush/glMove/glTurn/glPop (the batched path) |
| `gpu_meshes` | The 100,000 triangles in meshes of 2,000 |
| `worst_case` | Everything together: 96,000 triangles, the CPU full and a text HUD |
| `gpu_fill`, `draw2d_fill` | Planes and rectangles that cover the whole screen, thousands of times per frame |
| `draw2d_alpha`, `gpu_alpha` | Like `draw2d` and `gpu_fill`, but translucent: every pixel is blended (the others use opaque colors) |

Results on an M1 Mac (p95, ms per frame):

| Cartridge | OpenGL | Software |
|---|---|---|
| CPU (the four) | 0.9 – 4.5 | 0.5 – 1.6 |
| `draw2d` | 2.1 | 0.8 |
| `gpu_cubes` | 1.9 | 4.4 |
| `gpu_meshes` | 2.6 | 10.3 |
| `worst_case` | 5.3 | 11.8 |
| `gpu_fill` | 14.9 (TIGHT) | 324 (TOO SLOW) |
| `draw2d_fill` | 148 (TOO SLOW) | 204 (TOO SLOW) |
| `draw2d_alpha` | 6.0 | 1.0 |
| `gpu_alpha` | 24 (TOO SLOW) | 421 (TOO SLOW) |

**Finding:** the spec does not limit fill. `rectf` costs 10 cycles whatever its size, and a 3D plane
costs few cycles and 2 triangles even if it covers the whole screen. A valid cartridge can paint the screen thousands
of times per frame, and that does not fit even on an M1. The cost needs to depend on the pixels painted.
Translucent fill is about twice as expensive as opaque fill on the GPU (`gpu_alpha` against `gpu_fill`).

## CPU use of the examples (of 200,000 cycles per frame)

Measured over 600 frames holding A (average, and the worst frame in parentheses):

| Game | CPU |
|---|---|
| Hello 3D | 0.5 % |
| Star Tunnel | 2.9 % (4 %) |
| Platforms | 4.4 % |
| Gem Forest | 13.1 % |
| Dungeon 64 (100 zombies) | 27.8 % (34 %) |
| Bounce | 0.7 % |
| Sun Road | 6.1 % (27 %: the frames that build the upcoming road) |
| Wrecker | 7.3 % (11 %). Knocking down the level 4 tower: 29 % (73 % in the worst frame of the collapse) |
| Fortress 64 | 14 % (21 %) |
| Rolo Rush | 7 % (25 %) |

On a Mac, emulating and drawing a frame of the dungeon takes about 0.3 ms with OpenGL. On an Orange Pi Zero 3 (Cortex-A53) I would expect about 10 ms, which fits in the 16 ms of a frame at 60 fps. It is an estimate: it has to be measured on the board.

## Files

| File | Role |
|---|---|
| `lua/` | official Lua 5.3.6 (MIT license, see `lua/LICENCIA.txt`). Only change: in `lvm.c` (`vmfetch`) the console's cycle counting is done without going through the hook on every instruction (`r64_run_hook`, see `CPU.md`); the language is the same |
| `src/console.c` | the console: Lua with a memory limit, cycles of each instruction, safe environment, protected BIOS functions, saves and synthesizer |
| `src/gpu.c` | rasterizer: 2D, sprites, triangles, textures, fog and alpha blending (the reference renderer) |
| `bench/` | synthetic cartridges for `r64n bench` |
| `src/glr.c` | OpenGL ES 2.0 renderer: 3D with the real GPU, with the same results as `gpu.c` |
| `src/cart.c` | `.r64` cartridges (v5 and v6: Lua code or R64 ASM, RGBA images) and building from `.lua` + PNG + `.glb` |
| `src/model.c` | `.glb` models (with its own JSON reader): mesh, texture atlas and animation, same as `src/model.js`; and the `glModel` meshes |
| `src/jpeg.c` | own baseline JPEG reader, for the model textures |
| `src/r64asm.c` | R64 CPU: Lua to R64 ASM translator, verifier, loader and disassembler |
| `CPU.md` | R64 CPU specification: instructions, encoding, cycles and BIOS services |
| `src/png.c` | own PNG reader and writer, without zlib |
| `src/main.c` | command line and SDL2 platform (window, keyboard, joystick and audio) |

The core (Lua, GPU, cartridges and console) **does not depend on the operating system**: for another platform it is enough to rewrite `main.c`.

## Differences with the web version
- **v6 cartridges (R64 ASM):** the web runs them too, with its own interpreter (`src/r64vm.js`). Since they do not carry the code, the IDE plays them but cannot edit them; for that, build with `--source`.
- **Cycles on the web:** the web charges the cycles of each instruction and of `SYS`, but does not hold the game back when it goes over the frame (it only stops an infinite loop).
- **Real Lua:** the native version uses official Lua 5.3, so it distinguishes integers from floats: `10 / 2` shows `5.0` and `2^10` shows `1024.0`, as in PC Lua. The web shows them as `5` and `1024`. To show numbers on screen, use `math.floor` or `string.format`.
- **Messages:** Lua's error messages are shown as Lua writes them; a few get a hint about the likely cause (`not enough memory`, `stack overflow`).
- **Old names:** cartridges and code from v0.2 keep working: `usocpu`/`usogpu`, the Spanish key names (`"espacio"`, `"arriba"`…), the `glModel` options `alto`/`escala`/`girar` and `-- include: fisica` are still accepted.
