# Return64

Return64 is a fantasy virtual console with simple 3D. Games are written in **Lua 5.3** and packaged
into **`.r64` cartridges**. The same cartridge runs in two consoles:

- **Web** (`src/`, JavaScript): a player and an IDE in the browser, light enough for an Android phone with 2 GB of RAM.
- **Native** (`native/`, C + SDL2): a real program with official Lua 5.3 embedded, made to be the console
  itself on an Orange Pi Zero 3 that boots straight into it. It also runs on macOS and Linux, and in the
  browser as WebAssembly.

```
                ┌─► web console    (Lua → JavaScript, software GPU)        browser, phone
 game.lua ──► game.r64
                └─► native console (Lua → R64 ASM on the R64 CPU, OpenGL)  Orange Pi, PC, WebAssembly
```

## Virtual hardware

| Component | Specification |
|---|---|
| Screen | 640×480 (4:3) by default and at most; each game can ask for a smaller one with `-- res: 320x240` |
| Colors | 32-bit `0xRRGGBBAA` (8 bits per channel) with alpha 0-255 and blending, like Vircon32. Cartridges from before keep their 64-color palette |
| Rendering | Z-buffer, flat shading, perspective-correct textures, fog, near-plane clipping, billboards and alpha blending |
| 3D primitives | `glCube`, `glPlane`, `glPyramid`, `glSphere`, `glCyl`, `glTri`, `glLine`, `glSpr`, custom meshes (`glMkMesh`) and `.glb` models (`glModel`) |
| CPU | **R64 CPU** at 12 MHz: **200,000 cycles per frame** at 60 fps. Every Lua instruction and every console function costs cycles (see [The R64 CPU](#the-r64-cpu)) |
| RAM | 16 MB for the game's Lua data (enforced by the native console) |
| VRAM | 64 MB for images and meshes: 4 bytes per pixel, 40 bytes per triangle (64 with UVs) |
| GPU | **100,000 triangles per frame**, with its own budget (the CPU does not pay per triangle) |
| Logic | Fixed 60 Hz (or 30 with `-- fps: 30`) |
| Sound | 8 voices: square, triangle, sawtooth, sine and noise, or recorded `.wav` sounds (`sfx`) |
| Recorded sounds | Imported `.wav` files (up to 64 per cartridge, 8 MB in total), mono, 4,000 to 48,000 Hz, 8 or 16 bits |
| Controls | D-pad, A, B, X, Y and START, from keyboard, touch screen or gamepad |
| Images | Imported PNGs (up to 64 per cartridge, 1024×1024 each), stored in the ROM with their colors and alpha |
| 3D models | Imported `.glb` files (up to 64 per cartridge, 20,000 triangles each), with their texture and animation |
| Saving | Persistent per-game `savedata` / `loaddata` (numbers, strings, tables) |

The hardware is the same in both consoles: a game can do exactly the same things in either one. The full
rules of the specification are in [`SPEC.md`](SPEC.md).

## Web and native: two consoles, one cartridge

| | Web console | Native console |
|---|---|---|
| Where | `src/`, `web/player.html`, `web/ide.html`, `cli/r64.js` | `native/` (`r64n`), and `web/native/` as WebAssembly |
| Lua | Own Lua 5.3 compiler: Lua is translated to JavaScript when the cartridge is loaded | Official Lua 5.3.6, whose bytecode is translated to **R64 ASM** |
| Builds | `.r64` v5: the Lua source code travels in the cartridge (the IDE can open it again) | `.r64` v6: only R64 ASM, without the source code (`--source` makes a v5) |
| Runs | v2 to v6 (v6 with its own R64 CPU interpreter, `src/r64vm.js`) | v2 to v6 (v5 is compiled with the official Lua when it loads) |
| Drawing | Software rasterizer in JavaScript: the browser only receives a 1.9 MB framebuffer per frame, so it works on very modest GPUs (no WebGL) | **OpenGL** (ES 2.0 on the board, 2.1 on macOS) and the same software rasterizer, in C, as the reference. The tests check that both give the same image |
| CPU budget | Measured and reported, but a frame that goes over is **not** held back | **Enforced**: the game pauses in the middle of the frame and goes on in the next one (it slows down, like a real console) |
| RAM | No limit | 16 MB: going over gives "not enough memory" |
| Numbers | `10 / 2` prints `5` | `10 / 2` prints `5.0`, like any Lua 5.3 |
| Extras | IDE, touch controls, standalone HTML export | 4 joysticks, full keyboard, `coroutine` and `utf8`, `r64n bench` |

**Which one to use:**
- To **write** a game, the web IDE (or any editor plus `r64n run game.lua`).
- To **play on a phone**, the web player.
- To **check that a game fits** in the console, the native one: it is the one that enforces the CPU and the RAM.
  `r64n run game.lua --strict` turns any frame that goes over into an error with the line.

The native console has its own manual: [`native/README.md`](native/README.md).

## The R64 CPU

The console has a virtual processor, the **R64 CPU**, with its own instruction set (R64 ASM). It is there so that
a game costs the same on every device: a slow phone and a fast PC run the same number of cycles per frame, and
only the real time changes.

```
game.lua ──► official Lua compiler ──► Lua bytecode ──► translator + verifier ──► R64 ASM ──► v6 cartridge
                                                                                      │
                                                         r64n dump game.r64  ◄────────┘   (disassembler)
```

- **Clock:** 12 MHz, that is **200,000 cycles per frame** at 60 fps (400,000 with `-- fps: 30`).
- **Registers:** 64-bit (integers, doubles or references to tables, strings and functions), up to 250 per function.
- **Instructions:** 32 bits each, 49 opcodes. Each one has a cost: `ADD` 1 cycle, a table read (`LDT`) 3, a
  division 4, `CALL` 10, creating a table 10, a closure 15, a power 20.
- **The BIOS:** the console functions (`cls`, `text`, `glPush`, `glMesh`, `btn`, `beep`…) are BIOS services
  written in C. Lua does not see them as normal globals: the translator turns `glPush()` into a single
  `SYS glPush` instruction that calls service number 0x51 directly. Each service has its own cost
  (`glPush` 5, `glTurn` 8, `glMesh` 20, `text` 10 plus 1 per character, `savedata` 100). That is why the
  `gl*` functions are not in any library file and the compiler does not complain about them: they are part of
  the machine, and their names cannot be replaced (`glPop = 5` is an error).
- **The GPU is apart:** drawing a mesh costs the CPU only the 20 cycles of `glMesh`, whatever its size. Triangles
  are counted against the GPU's own budget of 100,000 per frame.
- **Safety:** before running a cartridge, the console verifies all its R64 ASM (opcodes, registers, constants,
  jumps and BIOS services). A cartridge cannot carry Lua bytecode nor touch files or the system, so loading
  someone else's cartridge is safe.

**When a frame goes over 200,000 cycles,** the native console pauses the game in the middle of the frame and
resumes it on the next screen refresh: the game slows down instead of skipping logic. An infinite loop leaves the
console at 100 % CPU without hanging the emulator. Over 100,000 triangles, the frame lasts as many frames as the
GPU needs.

**In the web console** v6 cartridges run their R64 ASM with the exact same cycle counts. For v5 cartridges (with
source code) the compiler estimates the cycles of each block of JavaScript it generates, so `cpuuse()`, the F3
bars and the warnings give almost the same numbers as the native console.

**Measuring a game:**
```lua
text(string.format("CPU %d%%  GPU %d%%", cpuuse() * 100, gpuuse() * 100), 8, 8, WHITE)
```
- F3 shows the CPU and GPU bars in both consoles (and `r64n run --meters`).
- `r64n test game.lua --frames 600` prints the average and worst CPU, GPU, RAM and VRAM.

| Game | CPU (average / worst frame) |
|---|---|
| Hello 3D | 0.5 % |
| Fortress 64 | 14 % / 21 % |
| Rolo Rush | 7 % / 25 % |
| Dungeon 64 (100 zombies) | 28 % / 34 % |

The instruction set, the encoding, every cost and every BIOS service are in [`native/CPU.md`](native/CPU.md).

## Examples

| | Game | What it shows |
|---|---|---|
| 01 | Hello 3D | 3D primitives with 2D text on top |
| 02 | Star Tunnel | A complete small game: dodge the blocks, with a saved record |
| 03 | Gem Forest | First-person walking, billboards (`glSpr`) and a minimap |
| 04 | Platforms | PNG sprite sheets |
| 05 | Dungeon 64 | Textured 3D dungeon with animated `.glb` models |
| 06 | Bounce | Paddle tennis for 1 or 2 players, custom PNG font |
| 07 | Sun Road | Racing on a road generated as you go, with themes |
| 08 | Wrecker | 2D rigid-body physics (`lib/physics.lua`): a crane with a wrecking ball |
| 09 | Fortress 64 | Quake-style world: BSP, baked colored light, collisions (`lib/bsp.lua`) |
| 10 | Rolo Rush | Fast 3D platformer with momentum physics: loops, banked turns, jumps |
| 11 | Sound Board | Recorded `.wav` sounds: effects at any speed and a music loop |

**Rolo Rush** keeps its whole level as code: a list of pieces (straights, banked turns, hills, loops, ramps and
gaps) becomes a track sampled every meter, each sample with its own frame (forward, up and right). On the track,
the player is "meters along it" and "meters to the side": gravity along the track speeds him up or slows him
down, and the normal force (speed² × curvature, minus gravity along the up vector) decides whether he stays
on it. At the top of a loop that force is only positive with enough speed, so a slow armadillo falls off; the
crest of a fast hill or the lip of a ramp throws him into the air, where he is a free 3D point until he lands.
Everything (track, models, clouds and islands) is built with `glMkMesh` at startup, so the cartridge weighs 41 KB.

## Quick start

```bash
npm run serve             # local server at http://localhost:8064
#   web/ide.html          -> IDE: edit, run, download the ROM
#   web/player.html       -> emulator/player (with touch controls on the phone)

node cli/r64.js build examples/02_tunnel.lua            # -> examples/02_tunnel.r64
node cli/r64.js run   examples/02_tunnel.r64 --frames 300 --press A --png capture.png
node cli/r64.js export examples/02_tunnel.lua -o tunnel.html  # a standalone, playable HTML file
node cli/r64.js js examples/01_hello.lua                # show the generated JavaScript
npm run build             # compiles examples/ -> roms/ and web/examples.js
node tools/art.js         # regenerates the PNG art of the examples (drawn by code)
npm test                  # tests for the language, the ROMs, the GPU and the examples

# native console (needs SDL2: brew install sdl2 / apt install libsdl2-dev)
cd native && make
./r64n run ../examples/10_rolo.lua          # play straight from the code (F3: CPU/GPU bars)
./r64n build ../examples/10_rolo.lua        # -> v6 cartridge (R64 ASM)
./r64n test ../examples/10_rolo.lua --frames 600 --press A,UP   # CPU, GPU, RAM and VRAM used
make test                                   # native tests
make web                                    # the native console as WebAssembly, in web/native/
```

### PNG images

- **In the IDE:** open the **Images** tab and use **＋ Add PNG**. Each image keeps its colors and its alpha (semi-transparent pixels blend with what is behind them).
- **On the command line:** `r64 build game.lua` includes the PNGs in the `game/` folder, which has the same name as the `.lua`. You can also point to another folder with `--img folder`.
- **Format:** the file `hero.png` is available as `image("hero")`, and the images travel inside the ROM.

```lua
local h = image("hero")
grid(h, 16, 16)                       -- 16x16 sprite sheet
tile(h, 2, x, y, 3, facing_left)      -- cell 2, scale 3, mirrored
blit("background", 0, 0)              -- whole image
sspr(h, 0, 0, 16, 16, x, y, 64, 64)   -- stretched crop
glTile(h, 1, x, y, z, 1.5)             -- 3D billboard
```

### Recorded sounds (.wav)

```lua
-- with jump.wav and music.wav in the game folder (or added in the IDE)
local JUMP = sound("jump")              -- id (faster than the name), or nil
sfx(JUMP)                                -- plays it once
sfx("jump", 0.5, 1.5)                    -- half volume, 1.5x faster (higher)
local m = sfx("music", 0.8, 1, true)     -- looped: returns a handle
sfxstop(m)                               -- stops that one; sfxstop() stops all of them
```

- **How they get in:** same as PNGs. `r64 build game.lua` (and `r64n build`) includes the `.wav` files in the `game/` folder; in the IDE they are added with **＋ Add PNG, GLB or WAV** (with a ▶ button to listen). The file `jump.wav` becomes `sfx("jump")`.
- **What is accepted:** PCM WAV of 8, 16, 24 or 32 bits or float, any number of channels (mixed down to mono), from 4,000 Hz. Over 48,000 Hz it is resampled to 48,000. 8-bit files stay 8-bit (1 byte per sample) and the rest become 16-bit (2 bytes). MP3 and OGG are not read: export them as WAV.
- **Size:** it adds up fast. One second of 44,100 Hz 16-bit is 86 KB; at 22,050 Hz 8-bit it is 22 KB. For effects 22,050 Hz is plenty; all the sounds of a cartridge add up to 8 MB at most.
- **Voices:** a recorded sound takes one of the same 8 voices as `beep` and `note`, until it ends or `sfxstop`.
- **Cost:** `sound` and `sfx` cost 10 cycles and `sfxstop` 5. Mixing is done by the sound chip, not the CPU.
- `tools/sfx.js` makes the sounds of example 11 by synthesis, as an example of creating them from code.

### 3D textures

```lua
local TEX = image("textures")
grid(TEX, 32, 32)
glTexture(TEX, 1)            -- the following primitives use cell 1
glCube()                     -- each face with the texture upright
glTexture(TEX, 3) glTexRepeat(4, 4)
glPlane()                    -- floor with the texture repeated 4x4
glTexture(nil)               -- back to plain color
glTriT(x1,y1,z1,u1,v1, x2,y2,z2,u2,v2, x3,y3,z3,u3,v3)   -- triangle with its own UVs
glMkMesh(tris, uvs)          -- meshes with UVs: 6 numbers (u1,v1,u2,v2,u3,v3) per triangle
```

How it works:
- **Perspective:** corrected every 16 pixels, as in Quake, with linear interpolation in between.
- **Light and fog:** computed once per texture color and triangle, so a lit texture costs almost the same as an unlit one.
- **Size:** textures of 8, 16, 32 or 64 pixels per side are advisable, because they repeat faster.
- **Cost:** in the dungeon, switching to textures raised the time from ~0.75 ms to ~1.1 ms per frame on a PC.

### 3D models (.glb)

```lua
-- with car.glb and zombie.glb in the game folder (or added in the IDE)
local CAR, ZOMBIE
function init()
  CAR = glModel("car", {height = 1.3})                     -- the id for glMesh
  ZOMBIE = glModel("zombie", {height = 1.9, rotate = 180}) -- animated: a list with one id per frame
end
function draw()
  glMesh(CAR)                                               -- with its texture, no glTexture needed
  glMesh(ZOMBIE[frame() // 4 % #ZOMBIE + 1])
end
```

- **How they get in:** same as PNGs. `r64 build game.lua` (and `r64n build`) includes the `.glb` files in the `game/` folder; in the IDE they are added with **＋ Add PNG or GLB**. The file `car.glb` becomes `glModel("car")`.
- **What is taken:** all the meshes of the scene with their transforms, the color of each material, its color texture (PNG or baseline JPEG) and the first *morph target* animation, baked into 16 frames. Skeletons (*skins*) are not supported yet.
- **Textures:** those of all the materials go into a single image of up to 256×256 (an atlas) named after the model, with its colors reduced to the old 64-color palette (models look the same in the JS and native versions, byte for byte). Bigger ones are shrunk; a 4096×4096 JPEG is read in a tenth of a second.
- **`glModel` options:** the model rests on `y = 0` and is centered on x/z. `height` scales it to that height in meters (or `scale` multiplies it) and `rotate` turns it in degrees around the y axis.
- **Orientation:** glTF is right-handed and the console is left-handed. The conversion flips x, so the front of the model (+Z in glTF) faces forward (+z) and is not mirrored.
- **Cost:** like `glMkMesh`, 20 cycles plus 2 per vertex of each frame, and the same VRAM (64 bytes per textured triangle).
- `tools/glb2r64.js` still works for embedding a model inside Lua code as text.

### Quake-style worlds (`.map` files)

Levels are drawn with [TrenchBroom](https://trenchbroom.github.io/) (or by hand) in Quake's `.map` format
and compiled to Lua data. The engine is our own: it uses the same techniques as Quake 1's, not its code.

```bash
node tools/map.js examples/09_fortress/fortress.map    # -> examples/09_fortress/map.lua
```

```lua
-- include: bsp        -- lib/bsp.lua: drawing, collisions and physics
-- include: map        -- the compiled map, in the game folder
local world, player
function init()
  world = bsp.load(map, {far = 46})
  local p = world:entities("info_player_start")[1]
  player = world:body(p.x, p.y, p.z)
end
function update() world:move(player, vx, vz, btnp(BTN_A)) end   -- wished velocity in m/s, jump
function draw()
  glCam(player.x, player.y + 0.6, player.z, tx, ty, tz)
  world:draw(player.x, player.y + 0.6, player.z, tx, ty, tz)    -- only what can be seen
end
```

**What `tools/map.js` does:**
1. **CSG:** turns the brushes (convex solids) into faces and removes the parts covered by other brushes.
2. **BSP:** builds the tree with the planes of the faces. Each leaf is empty or solid.
3. **Portals:** finds the openings between empty leaves and floods the map from the player. That discards the faces that can only be seen from outside; if there is a **leak** (an opening to the outside), it tells you where.
4. **Zones and PVS:** groups the leaves into zones and computes which zones can be seen from each one. Quake computes it exactly with the portals; here it is approximated by casting rays between the portals.
5. **Baked light with shadows:** computes the `light` entities with Quake's formula (`light` = intensity, falls off by 1 per unit) on a 16-texel grid. The console shades per mesh, so each zone has one mesh per light level, drawn with `glLight(0, 0, 0)` + `glAmbient(level)`. The specification did not need to change.
6. **Textures:** all of them go into an atlas (`textures.png`) divided into cells. Faces are cut on the texture grid so that it repeats; if the 4 light pieces of a cell end up equal, the cell goes whole.

**`worldspawn` keys** (properties in TrenchBroom):
- `textures`: the names of the atlas cells, in order. It is the only required one.
- `atlas`, `cell` (32), `columns`.
- `scale`: units per meter, 32 by default (Quake's player is 56 units tall, 1.75 m).
- `light`: minimum light.
- `levels` (8), `zone` (256 units), `lightstep` (16).

**Special textures:**
- `clip`: collides but is not visible.
- `skip`: hides but is not drawn.
- The ones starting with `*` glow on their own; `world:touching(body)` returns their name, for example for lava.

**Lights** (`light` entities):
- `light`: intensity, as in Quake (300 by default); it fades by 1 per unit of distance.
- `_color`: color of the light, `"r g b"` from 0 to 1 or from 0 to 255. For each light color the compiler writes a tinted copy of the atlas next to the `.map` (`textures_tint2.png`, …) and each surface uses the copy of the color that lights it most.
- `style`: animated light, like Quake's light styles: `1` torch flicker, `2` slow pulse, `3` candle, `4` strobe, `5` failing fluorescent.
- `pattern`: an animated light of your own, with letters from `a` (dark) through `m` (normal) to `z` (double), 10 per second. For example `"mmamammmmammamamaaamammma"`.

Surfaces lit mostly by an animated light go into meshes of their own, and `world:draw` changes their brightness every frame with `glAmbient`.

**Smoother light:** `levels` sets how many light levels there are (8 by default) and `levelgamma` how they are spread: above 1 puts more of them in the dark range, where the eye notices the steps most. The fortress uses 12 levels with `levelgamma` 1.6.

**Light for objects:** the compiler also measures the light (with its color and its animated style) on a grid of points every 2 m (`probe`, in units). `world:lightAt(x, y, z)` blends the nearest points and returns `r, g, b` from 0 to 1, so an object takes the light of the place where it is, as Quake does with its models.

**Effects:**
- `world:glow(x, y, z, size, tint)` draws a halo with the color of a light, if the atlas has a cell named `glow` (it gets tinted like the rest). Light entities carry their `tint` and their animated style (`lstyle`); `world:style(id)` gives the current value of a style.
- `world:surfaces("*lava")` gives the tops of the brushes with that texture (the fortress makes embers rise from them).
- `world:zoneDrawn(zone)` says whether a zone was drawn in the last frame, to skip effects nobody can see.

In the fortress, the colored and animated light, the 12 levels and the effects raised the meshes from 109 to 321 (out of 512) and the triangles from 17,000 to 23,900.

Point entities reach the game through `world:entities(class)`, with `x, y, z` in meters and all their keys.

**Collisions and physics (`lib/bsp.lua`):** the original brushes are used, expanded by the body's box, like Quake's *hulls*.
- `world:trace` moves a box up to the first thing it touches.
- `world:move` adds Quake's physics: acceleration, friction, gravity, jumping, sliding along walls, steps up to 18 units and slopes up to 45°.

**Cost in the fortress (16 colored lights, 4 of them animated, 86 brushes, 23,900 triangles, halos, shadows and embers):**
- It uses 12-14% of the CPU on average (21% at the worst moment) and up to 17,000 triangles per frame.
- It takes 2.2 MB of VRAM: the atlas has 64×64 cells (64 texels per meter, faces at scale 0.5 with `"lightstep" "32"` so the light grid stays at half a meter), and there are 4 tinted copies of it.
- The cartridge weighs 2.4 MB because the map travels as Lua tables, along with the 4 atlases.

**To play on Android** there are three ways:
1. Export the game with `r64 export`, copy the `.html` to the phone and open it in Chrome. It works offline.
2. Publish the folder on any static hosting and open `web/player.html?rom=URL_of_the_rom.r64`.
3. Open `web/player.html` and load a `.r64` file from the phone.

## Lua in 30 seconds

```lua
-- title: My game
-- author: Me
local x = 320

function update()            -- 60 times per second
  if btn(LEFT) then x = x - 4 end
  if btn(RIGHT) then x = x + 4 end
end

function draw()              -- every frame
  cls(DBLUE)
  glCam(0, 2, -5, 0, 0, 0)     -- camera: position and the point it looks at
  glTurn(0, time(), 0)
  glCube(ORANGE)               -- 3D primitive
  circf(x, 400, 12, YELLOW)  -- 2D on top
  text("HELLO", 8, 8, WHITE)
end
```

It is standard Lua 5.3: `local`, tables starting at 1, `..`, `~=`, `#`, closures, varargs, multiple
returns, metatables (`__index`, `__add`, `__call`, `__tostring`, …), `goto`, `pcall`/`error`, and the
`string` (with Lua patterns), `table`, `math` and `os.time`/`os.clock` libraries.

Differences from desktop Lua:
- There is no `io`, `require` or `debug` (and no `coroutine` in the web console; the native one has it). To use a library from [`lib/`](lib/) (for example, the
  physics in `lib/physics.lua`), write `-- include: physics` and it is put into the cartridge when it is built.
- In the web console numbers are double precision: `10 / 2` prints `5`, not `5.0`, and the bitwise operators
  work on 32 bits. The native console uses official Lua and prints `5.0`; to show numbers on screen, use
  `math.floor` or `string.format`, and both look the same.
- `load` only accepts strings.

The console adds global functions for graphics, input, sound and saving.
- 3D system: Y up, X to the right and Z into the screen. A face is visible if its vertices go
  clockwise as seen from the camera. Turn it off with `glCull(false)`.

The full reference of the console functions, the constants and the colors is in
[`LANGUAGE.md`](LANGUAGE.md), in the IDE's **Reference** tab and in [`src/api.js`](src/api.js).

## Architecture

**Web console:**

| File | Role |
|---|---|
| `src/api.js` | Console API, color constants and errors (shared) |
| `src/parser.js` | Lua 5.3 lexer and parser → AST |
| `src/compiler.js` | AST → JavaScript: renames locals, sends globals to `_G`, inserts the CPU counter and the current line |
| `src/runtime.js` | Lua tables, metatables, multiple values, patterns and standard library |
| `src/rom.js` | `.r64` binary format with CRC32 |
| `src/model.js` | `.glb` models: conversion (mesh, texture atlas and animation), their place in the cartridge and `glModel` |
| `src/sound.js` | `.wav` sounds: import (to mono, 8 or 16 bits) and their place in the cartridge |
| `src/gpu.js` / `font.js` | Framebuffer, 2D, sprites, 3D pipeline and 3×5 font |
| `src/io.js` | Keyboard, touch, gamepad and WebAudio audio |
| `src/machine.js` | Ties everything together: console functions, fixed-step loop and saving |
| `web/` | Player (`player.*`) and IDE (`ide.*`) |
| `cli/r64.js` | Compile, run headless, capture PNGs, show the generated JS and export |
| `cli/libs.js` | Finds the `-- include:` libraries (`lib/`) |
| `lib/` | Lua libraries to include in games (`physics.lua`, `bsp.lua`) |
| `tools/map.js` | Compiles Quake-style `.map` levels into Lua data for `lib/bsp.lua` |
| `cli/models.js` / `jpeg.js` | Reads the `.glb` files of the game folder and their JPEG textures (in the browser, the browser itself reads them) |
| `src/r64vm.js` | R64 CPU interpreter for v6 cartridges (R64 ASM) |

**Native console** (details in [`native/README.md`](native/README.md)):

| File | Role |
|---|---|
| `native/lua/` | Official Lua 5.3.6 |
| `native/src/r64asm.c` | R64 CPU: Lua bytecode → R64 ASM translator, verifier, loader and disassembler |
| `native/src/console.c` | The console: memory limit, cycles, BIOS functions, saves, synthesizer and sound mixer |
| `native/src/gpu.c` / `glr.c` | Software rasterizer (the reference) and OpenGL ES renderer |
| `native/src/cart.c` / `model.c` / `wav.c` | Cartridges v2 to v6, `.glb` models and `.wav` sounds |
| `native/src/main.c` | Command line and SDL2 (window, keyboard, joysticks, audio) |
| `native/bench/` | Cartridges that push the console to its limit (`r64n bench`) |

**Shared:** `lib/` (Lua libraries for games), `tools/` (`art.js`, `map.js`, `glb2r64.js`, `sfx.js`), `examples/`, `roms/`
(the built examples), `test/` (web tests) and `native/tests/` (native tests).

In the web console, generated code cannot touch the browser. Local names are renamed (`x` → `x$12`),
globals live in the `_G` table, and the ROM stores the **Lua program, never JavaScript**. That is why loading
someone else's ROM is safe.

### `.r64` format (versions 5 and 6)
The file contains, in order:
- `"R64"\x1A`, version, fps, width and height
- title and author
- the program: Lua source code (UTF-8) in version 5, R64 ASM in version 6
- images: name, size and RLE-compressed RGBA pixels (runs of a count and 4 bytes R, G, B, A)
- 3D models, only if there are any (or if there are sounds): name, texture, frames, 16-bit positions inside their box, indices, colors and UVs (details in `src/model.js`). Older consoles ignore them
- recorded sounds, only if there are any: name, rate, bits (8 or 16), number of samples and the mono samples (details in `src/sound.js`)
- CRC32

Versions 2, 3 and 4 (64-color palette, images stored as RLE palette indices) are still read and look exactly as before. Version 1 ROMs (R64Script) are rejected with a clear message.

## Ideas for the future
- Coroutines (they would allow writing scenes and animations in sequence).
- A bigger, more readable text font.
- Sprite and mesh editor inside the IDE.
- Music tracker or `note` sequencer.
- Package the player as an APK (WebView or Capacitor) or as an installable PWA.
- Measure the native console on the Orange Pi Zero 3 and make the cost of drawing depend on the pixels painted
  (see "Measuring the console at its limit" in `native/README.md`).

## License

Return64 is released under the [MIT License](LICENSE).
The embedded Lua 5.3.6 sources in `native/lua/` keep their own MIT license (see `native/lua/LICENSE.txt`).
