# Return64

Return64 is a fantasy virtual console with simple 3D. Games are written in **Lua 5.3** and packaged
into **`.r64` ROMs** that run in a lightweight web emulator.
It is designed to run on low-end devices, such as an Android phone with 2 GB of RAM.

```
 game.lua ──► r64 build ──► game.r64 (program + checksum) ──► emulator (Lua→JS + GPU + audio + input)
```

## Virtual hardware

| Component | Specification |
|---|---|
| Screen | 640×480 (4:3) by default and at most; each game can ask for a smaller one with `-- res: 320x240` |
| Colors | 32-bit `0xRRGGBBAA` (8 bits per channel) with alpha 0-255 and blending, like Vircon32. Cartridges from before keep their 64-color palette |
| GPU | Software rasterizer: z-buffer, flat shading, perspective-correct textures, fog, near-plane clipping, billboards |
| 3D primitives | `glCube`, `glPlane`, `glPyramid`, `glSphere`, `glCyl`, `glTri`, `glLine`, `glSpr`, custom meshes (`glMkMesh`) and `.glb` models (`glModel`) |
| CPU | Lua 5.3 compiled to JavaScript when the ROM is loaded. The compiler estimates the R64 CPU cycles of each block, so `cpuuse()`, the F3 bars and the warnings give almost the same as the native version. An infinite loop does not hang the device |
| Logic | Fixed 60 Hz (or 30 with `-- fps: 30`) |
| Sound | 8 voices: square, triangle, sawtooth, sine and noise |
| Controls | D-pad, A, B, X, Y and START, from keyboard, touch screen or gamepad |
| Images | Imported PNGs (up to 64 per cartridge, 1024×1024 each), stored in the ROM with their colors and alpha |
| 3D models | Imported `.glb` files (up to 64 per cartridge, 20,000 triangles each), with their texture and animation |
| Saving | Persistent per-game `savedata` / `loaddata` (numbers, strings, tables) |

It uses neither WebGL nor external dependencies. The browser only copies a 1.9 MB framebuffer per frame, so
it works on very modest GPUs. A typical frame of the examples takes between 0.3 and 1.7 ms on a desktop PC.
On very slow phones, `-- fps: 30` or a lower resolution is advisable (`-- res: 400x300` draws 4 times fewer pixels).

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

Surfaces lit mostly by an animated light go into meshes of their own, and `world:draw` changes their brightness every frame with `glAmbient`. In the fortress, colored and animated light raised the meshes from 109 to 238 (out of 512) and the triangles from 17,000 to 20,900.

Point entities reach the game through `world:entities(class)`, with `x, y, z` in meters and all their keys.

**Collisions and physics (`lib/bsp.lua`):** the original brushes are used, expanded by the body's box, like Quake's *hulls*.
- `world:trace` moves a box up to the first thing it touches.
- `world:move` adds Quake's physics: acceleration, friction, gravity, jumping, sliding along walls, steps up to 18 units and slopes up to 45°.

**Cost in the fortress (16 colored lights, 4 of them animated, 86 brushes, 20,900 triangles):**
- It uses between 5 and 12% of the CPU and up to 15,500 triangles per frame.
- It takes 1.4 MB of VRAM.
- The cartridge weighs 1.5 MB because the map travels as Lua tables.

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
- There is no `coroutine`, `io`, `require` or `debug`. To use a library from [`lib/`](lib/) (for example, the
  physics in `lib/physics.lua`), write `-- include: physics` and it is put into the cartridge when it is built.
- Numbers are double precision: `10 / 2` prints `5`, not `5.0`, and the bitwise operators work
  on 32 bits.
- `load` only accepts strings.

The console adds global functions for graphics, input, sound and saving.
- 3D system: Y up, X to the right and Z into the screen. A face is visible if its vertices go
  clockwise as seen from the camera. Turn it off with `glCull(false)`.

The full reference of the console functions, the constants and the colors is in
[`LANGUAGE.md`](LANGUAGE.md), in the IDE's **Reference** tab and in [`src/api.js`](src/api.js).

## Architecture

| File | Role |
|---|---|
| `src/api.js` | Console API, color constants and errors (shared) |
| `src/parser.js` | Lua 5.3 lexer and parser → AST |
| `src/compiler.js` | AST → JavaScript: renames locals, sends globals to `_G`, inserts the CPU counter and the current line |
| `src/runtime.js` | Lua tables, metatables, multiple values, patterns and standard library |
| `src/rom.js` | `.r64` binary format with CRC32 |
| `src/model.js` | `.glb` models: conversion (mesh, texture atlas and animation), their place in the cartridge and `glModel` |
| `src/gpu.js` / `font.js` | Framebuffer, 2D, sprites, 3D pipeline and 3×5 font |
| `src/io.js` | Keyboard, touch, gamepad and WebAudio audio |
| `src/machine.js` | Ties everything together: console functions, fixed-step loop and saving |
| `web/` | Player (`player.*`) and IDE (`ide.*`) |
| `cli/r64.js` | Compile, run headless, capture PNGs, show the generated JS and export |
| `cli/libs.js` | Finds the `-- include:` libraries (`lib/`) |
| `lib/` | Lua libraries to include in games (`physics.lua`, `bsp.lua`) |
| `tools/map.js` | Compiles Quake-style `.map` levels into Lua data for `lib/bsp.lua` |
| `cli/models.js` / `jpeg.js` | Reads the `.glb` files of the game folder and their JPEG textures (in the browser, the browser itself reads them) |

Generated code cannot touch the browser. Local names are renamed (`x` → `x$12`),
globals live in the `_G` table, and the ROM stores the **Lua program, never JavaScript**. That is why loading
someone else's ROM is safe.

### `.r64` format (version 5)
The file contains, in order:
- `"R64"\x1A`, version, fps, width and height
- title and author
- Lua program (UTF-8). The native console's version 6 carries R64 ASM instead, without the source code
- images: name, size and RLE-compressed RGBA pixels (runs of a count and 4 bytes R, G, B, A)
- 3D models, only if there are any: name, texture, frames, 16-bit positions inside their box, indices, colors and UVs (details in `src/model.js`). Older consoles ignore them
- CRC32

Versions 2, 3 and 4 (64-color palette, images stored as RLE palette indices) are still read and look exactly as before. Version 1 ROMs (R64Script) are rejected with a clear message.

## Ideas for the future
- Coroutines (they would allow writing scenes and animations in sequence).
- A bigger, more readable text font.
- Sprite and mesh editor inside the IDE.
- Music tracker or `note` sequencer.
- Package the player as an APK (WebView or Capacitor) or as an installable PWA.
- Native port of the emulator (C + SDL) that reads the same `.r64`.

## License

Return64 is released under the [MIT License](LICENSE).
The embedded Lua 5.3.6 sources in `native/lua/` keep their own MIT license (see `native/lua/LICENSE.txt`).
