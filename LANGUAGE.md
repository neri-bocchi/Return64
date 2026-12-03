# Return64: what the console adds to Lua

Return64 games are written in **Lua 5.3**. The syntax is the standard one: the console adds no new
keywords or operators. What it does add is this:

- **headers** in comments, which configure the cartridge and include libraries;
- **functions the console calls on its own** (`init`, `update`, `draw`);
- **global functions** for 2D and 3D graphics, images, models, input, sound and saving;
- **constants** for buttons, colors and screen size;
- a few **differences** from desktop Lua.

The web version (`src/`) and the native one (`native/`) expose the same API. The list of functions comes from
[`src/api.js`](src/api.js), which also feeds the IDE's **Reference** tab.

---

## 1. Cartridge headers

They are comments of the form `-- key: value`. They can go on any line, but they are usually placed at the top.
If a key appears more than once, the first one wins.

```lua
-- title: My game
-- author: Me
-- res: 320x240
-- fps: 30
```

| Key | Values | Default | What it is for |
|---|---|---|---|
| `title` | text | `Untitled` | Name of the game. It also keeps each game's saved data apart (see `savedata`) |
| `author` | text | empty | Author |
| `res` | `WIDTHxHEIGHT`, from 64×64 to 640×480 | `640x480` | Screen resolution. A lower resolution draws fewer pixels and runs better on slow devices |
| `fps` | `30` or `60` | `60` | Frequency of `update`. Any other value is taken as 60 |

If the resolution is invalid or out of range, the cartridge does not compile.

### Libraries: `-- include:`

There is no `require`, but a game can use code from another file with `-- include: name`:

```lua
-- include: physics
local world = physics.world()    -- the library ends up in the local variable "physics"
```

- **Where it is looked for:** `name.lua`, in this order, in the game folder (`game/physics.lua`), in `lib/` next to the game and in `lib/` one folder up. That is how the examples use the libraries in [`lib/`](lib/). The IDE has the ones in `lib/`.
- **What a library looks like:** an ordinary Lua file that ends with `return` and a table, like a `require` module.
- **When it is resolved:** when the cartridge is built. The line is replaced by `local name = (function(...) <the library> end)()`, so the ROM already carries everything and the game does not depend on loose files.
- **Line numbers:** the library is put on that same line (without comments or line breaks), so the game's line numbers do not change. If the library has a syntax error, the message gives its file and its line.
- Each library is included only once per game.

| Library | What it has |
|---|---|
| [`physics`](lib/physics.lua) | Simple 2D physics: stacked rigid boxes, balls, ropes, friction and sleeping bodies. Used by `08_wrecker.lua` |
| [`bsp`](lib/bsp.lua) | Quake-style 3D worlds compiled with `tools/map.js`: visibility, baked light, collisions and player physics. Used by `09_fortress.lua` (together with `-- include: map`, the compiled map in the game folder) |

## 2. Functions the console calls

They are optional globals defined by the game.

| Function | When it is called |
|---|---|
| `init()` | Once, after running the main program |
| `update()` | 60 times per second (or 30 with `-- fps: 30`), at a fixed step. The logic goes here |
| `draw()` | On each frame that is shown, after `update`. The drawing goes here |

- Before each `draw` the 3D transform goes back to identity, as if `glIdent()` were called.
- If the device falls behind, the console may call `update` up to 4 times in a row before a `draw`.
- If there is an error, the game stops and the message appears on screen with the line number.

### CPU and GPU budget
Each frame has two budgets:

- **CPU:** 200,000 cycles (12 MHz at 60 fps). Each instruction and each console function costs cycles; the details are in [`native/CPU.md`](native/CPU.md).
- **GPU:** 100,000 triangles, counting all the ones sent to be drawn in 3D.

If a frame goes over, **the game slows down but keeps going**: the frame lasts as long as needed. It is never cut short because of that.
An infinite loop does stop the game with an error, instead of hanging the device.

To see how much the game spends:

- `cpuuse()` and `gpuuse()` (in section 4) tell what part of the frame has been used so far. To measure a piece of code, subtract before and after:
  ```lua
  local before = cpuuse()
  drawBackgrounds()
  text(("backgrounds: %d%%"):format((cpuuse() - before) * 100), 4, 4, WHITE)
  ```
- **F3** in the emulator (native and web) shows a CPU bar and a GPU bar at the top right: green, yellow from 80 % and red if it goes over.
- If a frame goes over, the development console warns at most once per second: `WARNING frame 4512: CPU 150% (300071 of 200000 cycles): the game slows down`.
- With `--strict` (`r64n run`, `r64n test` and `r64 run`), going over is an error that gives the line. It is useful for testing before publishing.

In the native version, and on the web with R64 cartridges, the cycles are exact. On the web with the source code they are an estimate by the compiler:
in the examples it gives between 0.9 and 1.4 times the real value.

## 3. Global constants

| Group | Constants |
|---|---|
| Screen | `SW`, `SH`: width and height according to `-- res` |
| Buttons | `LEFT` 0, `RIGHT` 1, `UP` 2, `DOWN` 3, `BTN_A` 4, `BTN_B` 5, `BTN_X` 6, `BTN_Y` 7, `START` 8 |
| Colors | `BLACK` 0x000000FF, `DBLUE` 0x0000AAFF, `BLUE` 0x0000FFFF, `DGREEN` 0x00AA00FF, `TEAL` 0x00AAAAFF, `GREEN` 0x00FF00FF, `CYAN` 0x00FFFFFF, `GRAY` 0x555555FF, `SKY` 0x55AAFFFF, `DRED` 0xAA0000FF, `PURPLE` 0xAA00AAFF, `BROWN` 0xAA5500FF, `LGRAY` 0xAAAAAAFF, `LIME` 0xAAFF00FF, `RED` 0xFF0000FF, `MAGENTA` 0xFF00FFFF, `ORANGE` 0xFFAA00FF, `PINK` 0xFFAAAAFF, `YELLOW` 0xFFFF00FF, `CREAM` 0xFFFFAAFF, `WHITE` 0xFFFFFFFF, `TRANSPARENT` 0x00000000 |

### Colors
Colors are 32-bit numbers written as `0xRRGGBBAA`: red, green, blue and alpha, from `00` to `FF` each.
`0xFF0000FF` is opaque red and `0xFF000080` is half-transparent red. `rgb(r, g, b, [a])` builds the same number
from channels between 0 and 255 (`a` is 255 by default): `rgb(255, 170, 0)` is `ORANGE`.

**Always write the alpha.** `0xFF0000` is not red: it reads as `0x00FF0000`, a green with alpha 0, which is
invisible. The constants and `rgb()` already include it.

**Transparency.** Every color argument and every image pixel has alpha:
- alpha 0 draws nothing;
- alpha 255 replaces the pixel;
- anything in between mixes with what is already on the screen.

In 3D, light and fog change only the color, never the alpha, and any visible pixel (alpha above 0) writes the
z-buffer. So translucent things (glass, smoke, water) go last, from far to near. `cls(c)` ignores the alpha:
the screen is always opaque.

A negative number is never a color: `glFog(near, far, -1)` turns the fog off.

## 4. Global functions

Arguments in `[brackets]` are optional.

### System

| Function | Description |
|---|---|
| `time()` | Elapsed game seconds (`frame() / fps`) |
| `frame()` | Current frame number (counts the `update` calls) |
| `fps()` | Real measured FPS |
| `cpuuse()` | Part of the CPU frame used so far: 0.5 is half of the 200,000 cycles, and more than 1 means the frame went over |
| `gpuuse()` | Part of the GPU budget used in this frame: 1 is 100,000 triangles |
| `savedata(key, value)` | Saves a persistent value: number, string, boolean or table (up to 20 levels deep, no functions). Returns `true` if it could save it |
| `loaddata(key)` | Reads a saved value, or `nil` if it does not exist |

Saved data is kept apart by title: two games with the same `-- title` share their data.

### 2D graphics

| Function | Description |
|---|---|
| `cls([c])` | Clears the screen and the z-buffer |
| `pset(x, y, c)` / `pget(x, y)` | Draws a pixel / returns the color of a pixel as `0xRRGGBBFF` (0 outside the screen) |
| `line(x1, y1, x2, y2, c)` | Line |
| `rect(x, y, w, h, c)` / `rectf(...)` | Outlined / filled rectangle |
| `circ(x, y, r, c)` / `circf(...)` | Outlined / filled circle |
| `tri(x1, y1, x2, y2, x3, y3, c)` | Filled triangle |
| `text(s, x, y, [c], [scale])` | Writes text and returns its width. It uses the 3×5 font; the default scale depends on the screen height (2 at 640×480). With a custom font and no color, it uses the colors of the image |
| `font(img, width, height, [first], [spacing], [fixed])` | Uses an image as a font: a grid of `width`×`height` letters starting at character `first` (32, space, by default). `font()` goes back to the console font |
| `rgb(r, g, b, [a])` | Color `0xRRGGBBAA` from channels between 0 and 255 (`a` is 255 by default) |
| `sprdef(id, width, data, palette)` | Defines a sprite from a string. Each character `0`-`9` or `a`-`f` picks a color from the `palette` table (`"0"` is the first one; colors can have alpha), `.` is transparent and spaces are ignored. Up to 128×128 |
| `spr(id, x, y, [scale], [mirror])` | Draws a sprite defined with `sprdef` |

```lua
sprdef(1, 4, [[
  .00.
  0110
  0110
  .00.
]], {WHITE, RED})
spr(1, 100, 100, 4)
```

### Cartridge PNG images

`img` can be the id returned by `image` or directly the file name.

| Function | Description |
|---|---|
| `image(name)` | Id of the image (`"hero"` for `hero.png`), or `nil` if it does not exist |
| `imgsize(img)` | Returns the width and the height |
| `blit(img, x, y, [scale], [mirror])` | Draws the whole image |
| `grid(img, width, [height])` | Divides the image into cells, like a sprite sheet |
| `tile(img, n, x, y, [scale], [mirror])` | Draws cell `n`. Cells are counted from 1, left to right and top to bottom |
| `sspr(img, sx, sy, sw, sh, x, y, [w], [h], [mirror])` | Draws a crop of the image, stretched to `w`×`h` if given |

### 3D graphics

The coordinate system has Y up, X to the right and Z into the screen (left-handed).
A face is visible if its vertices go clockwise as seen from the camera.

**Camera and scene**

| Function | Description |
|---|---|
| `glCam(ex, ey, ez, tx, ty, tz)` | Camera position and the point it looks at |
| `glFov(degrees)` | Vertical field of view |
| `glLight(dx, dy, dz)` | Direction towards the light |
| `glAmbient(a)` | Ambient light, from 0 to 1 |
| `glLit(on)` | Turns lighting on or off |
| `glSmooth(on)` | Smooth shading (Gouraud): the light is computed at each vertex and blended across the triangle, so spheres and curved meshes look round. Edges sharper than 60° stay hard (a cube looks the same). It applies to primitives, `glTri`, `glMkMesh` and `glModel` meshes; billboards and lines are not affected. Off by default |
| `glCull(on)` | Turns back-face culling on or off |
| `glFog(near, far, c)` | Linear fog. With `c = -1` it is turned off |
| `glProject(x, y, z)` | Projects a point onto the screen and returns `sx, sy, z`, or `nil` if it is behind the camera |

**Transforms.** They apply to what is drawn afterwards.

| Function | Description |
|---|---|
| `glIdent()` | Resets the transform |
| `glPush()` / `glPop()` | Saves / restores the current transform |
| `glMove(x, y, z)` | Translates |
| `glTurn(ax, ay, az)` | Rotates, in radians |
| `glSize(sx, [sy], [sz])` | Scales. With a single value it scales the three axes equally |

**Primitives.** All of them are unit-sized and are placed with the transforms.

| Function | Description |
|---|---|
| `glCube(c)`, `glPlane(c)`, `glPyramid(c)`, `glSphere(c)`, `glCyl(c)` | Cube, horizontal plane (XZ), pyramid, low-poly sphere and cylinder |
| `glTri(x1,y1,z1, x2,y2,z2, x3,y3,z3, c)` | Triangle |
| `glLine(x1,y1,z1, x2,y2,z2, c)` | Line |
| `glSpr(id, x, y, z, size)` | `sprdef` sprite as a billboard, always facing the camera |
| `glTile(img, n, x, y, z, size)` | Cell of an image as a billboard |

**Textures**

| Function | Description |
|---|---|
| `glTexture(img, [cell])` | Texture for the following primitives and meshes (a `grid` cell if given). `glTexture(nil)` goes back to plain color |
| `glTexRepeat(u, [v])` | Repeats the texture `u`×`v` times on each face, for example on large floors |
| `glTriT(x1,y1,z1,u1,v1, x2,y2,z2,u2,v2, x3,y3,z3,u3,v3)` | Textured triangle (`u` and `v` from 0 to 1) |

**Meshes and models**

| Function | Description |
|---|---|
| `glMkMesh(data, [uv], [light], [anim])` | Creates a mesh and returns its id. `data` is `{x1,y1,z1, x2,y2,z2, x3,y3,z3, c, ...}` (10 numbers per triangle). `uv`, if given, has `{u1,v1, u2,v2, u3,v3, ...}` (6 per triangle; it can be `nil` when there is light). `light`, if given, has the baked light of each corner, `{r1,g1,b1, r2,g2,b2, r3,g3,b3, ...}` (9 per triangle), from 0 (dark) through 1 (normal) to 2 (double); it is blended across each triangle and multiplies the color or the texture (each channel up to 255), and then `glLit`, `glLight`, `glAmbient` and `glSmooth` do not apply to that mesh. `anim`, if given (it needs `light`), has the same format: the light of a source that changes (a torch, a flickering tube), which `glMesh`'s `k` multiplies on its own. The limit is 20,000 triangles per mesh and 512 meshes, and they take VRAM: 40 bytes per triangle, +24 with UVs, +12 with light and +12 with `anim`, out of a total of 64 MB |
| `glMesh(id, [c], [k])` | Draws a mesh. Textured meshes from `glModel` use their texture on their own. `k` multiplies the light of a mesh with light per vertex (0 to 4, 1 by default), for flickering or fading lights; if the mesh has an `anim` table, `k` multiplies only that part (`light + anim * k`). Other meshes ignore it |
| `glModel(name, [{height=, scale=, rotate=}])` | Builds the mesh of `name.glb`, resting on `y = 0` and centered on x/z. `height` scales it to that height in meters (or `scale` multiplies it) and `rotate` turns it in degrees around the y axis. If the model is animated, it returns a list with 16 ids, one per frame; otherwise a single id |

Creating meshes costs CPU, so it is best done in `init`, not on every frame.

### Input

| Function | Description |
|---|---|
| `btn(button, [player])` | `true` while the button is held. `player` goes from 1 to 4 (1 by default, the keyboard one) |
| `btnp(button, [player])` | `true` only on the frame the button is pressed |
| `pads()` | Number of connected joysticks. Each one is a player, up to 4 |
| `key(name)` | `true` while the key is held |
| `keyp(name)` | `true` only on the frame the key is pressed |
| `textin()` | Text typed on the keyboard in this frame, with accents and other non-ASCII characters; `""` if nothing was typed |

Key names for `key` and `keyp`: `"a"`..`"z"`, `"0"`..`"9"`, `"space"`, `"enter"`, `"tab"`, `"backspace"`,
`"delete"`, `"up"`, `"down"`, `"left"`, `"right"`, `"shift"`, `"ctrl"`, `"alt"`, `"escape"`, `"f1"`..`"f12"`,
`","`, `"."` and `"-"`.

### Sound

There are 8 simultaneous voices. If all of them are busy, the new sound is dropped.

| Function | Description |
|---|---|
| `beep(freq, dur, [wave], [vol])` | Tone of `freq` Hz (from 20 to 12,000) for `dur` seconds (from 0.01 to 4). `wave`: 0 square (default), 1 triangle, 2 sawtooth, 3 sine, 4 noise. `vol` from 0 to 1 (0.6 by default) |
| `note(note, dur, [wave], [vol])` | Like `beep`, but with a note: `"C4"`, `"F#3"` or `"Bb2"`. Without an octave it uses 4. It also accepts a frequency as a number |
| `sound(name)` | Id of the recorded sound `name.wav` of the cartridge, or `nil` if there is none |
| `sfx(snd, [vol], [speed], [loop])` | Plays a recorded sound, by id or name. `vol` from 0 to 1 (1 by default); `speed` from 0.05 to 8 (1 = normal, 2 = twice as fast and an octave higher); with `loop` true it repeats until `sfxstop`. Returns a handle. An unknown name is an error |
| `sfxstop([handle])` | Stops the sound of that handle (if it is still playing); with no handle, all the recorded sounds |

## 5. Differences from desktop Lua

- **Missing:** `coroutine`, `io`, `require` and `debug` (instead of `require` there is `-- include:`, in section 1). From `os` there are only `os.time` and `os.clock`.
- **`print`** does not write on the game screen: it goes to the IDE console (or to the terminal with `r64 run`). To show something on screen, use `text`.
- **`load`** only accepts strings, not functions.
- **`unpack`** also exists as a global, besides `table.unpack`.
- **Numbers in the web version:** they are double precision and do not distinguish integers from floats, so `10 / 2` shows `5` and not `5.0`. Bitwise operators work on 32 bits.
- **Numbers in the native version:** it uses official Lua 5.3, so `10 / 2` shows `5.0`, as on a PC. To make it look the same in both versions, use `math.floor`, `//` or `string.format`.
- **Errors:** they are shown with the line number. In the native version, inside `pcall`, the message is Lua's own.

## 6. Minimal example

```lua
-- title: Cube
-- author: Me
local x = SW / 2

function update()
  if btn(LEFT) then x = x - 4 end
  if btn(RIGHT) then x = x + 4 end
  if btnp(BTN_A) then note("C5", 0.1) end
end

function draw()
  cls(DBLUE)
  glCam(0, 2, -5, 0, 0, 0)
  glTurn(0, time(), 0)
  glCube(ORANGE)
  circf(x, SH - 80, 12, YELLOW)
  text("HELLO", 8, 8, WHITE)
end
```

There are more complete examples in [`examples/`](examples/).

## 7. Compatibility

### Old cartridges

Cartridges from before color v2 (versions 2, 3 and 4, with the 64-color palette) no longer run: rebuild them
from their `.lua`. To move such a source to the new colors, change every number that is a color: the named
constants (`RED`, `WHITE`…) already work, `rgb(r, g, b)` with channels 0-3 becomes `rgb(r * 85, g * 85, b * 85)`
and a raw index `i` becomes `rgb((i // 16) * 85, (i // 4 % 4) * 85, (i % 4) * 85)`.

### Spanish names

Older cartridges and sources written with the Spanish names of version 0.2 keep working. These old names are
still accepted, but new code should use the English ones:

| Old name | Current name |
|---|---|
| `usocpu()`, `usogpu()` | `cpuuse()`, `gpuuse()` |
| Keys `"espacio"`, `"borrar"`, `"suprimir"`, `"arriba"`, `"abajo"`, `"izquierda"`, `"derecha"` | `"space"`, `"backspace"`, `"delete"`, `"up"`, `"down"`, `"left"`, `"right"` |
| `glModel` options `alto`, `escala`, `girar` | `height`, `scale`, `rotate` |
| `-- include: fisica` (binds the variable `fisica`) | `-- include: physics` |
| `fisica.mundo()`, `fisica.configurar{...}`, `fisica.colocar`, `fisica.despertar`, `fisica.dormir` | `physics.world()`, `physics.configure{...}`, `physics.place`, `physics.wake`, `physics.sleep` |
| `mundo:caja`, `mundo:bola`, `mundo:punto`, `mundo:unir`, `mundo:quitar`, `mundo:paso` | `world:box`, `world:ball`, `world:point`, `world:join`, `world:remove`, `world:step` |
| `mundo.cajas`, `mundo.bolas`, `mundo.puntos`, `mundo.uniones`; joint fields `largo`, `activa` | `world.boxes`, `world.balls`, `world.points`, `world.joints`; `length`, `active` |
| `configurar` keys `gravedad`, `amortiguacion`, `iteraciones`, `friccion`, `friccion_piso`, `estatica`, `quieta`, `dormir`, `despierta` | `gravity`, `damping`, `iterations`, `friction`, `ground_friction`, `static`, `still`, `sleep`, `wake` |
