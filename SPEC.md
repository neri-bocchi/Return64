# Return64 — Specification v2 (provisional)

This is the **machine the games see**. A cartridge that respects these limits must run the same on
any Return64: the physical console (Orange Pi Zero 3), the web emulator (WebAssembly) or a PC.

The specification is **frozen**: it is not changed to make room for a game. There is only one provisional value
(the GPU one, marked below), which will be confirmed by measuring on the board.

## Machine

| Component | v2 |
|---|---|
| CPU | **R64 CPU at 12 MHz**: 200,000 cycles per frame at 60 fps (400,000 at 30 fps). Each instruction and each BIOS service charges its cycles (see `native/CPU.md`) |
| RAM | **16 MB** for Lua data (tables, strings, closures) |
| VRAM | **64 MB** for the cartridge images (4 bytes per pixel) and the meshes (40 bytes per triangle, 64 with UVs) |
| GPU | **100,000 triangles per frame** ⚠️ *provisional*, with its own budget: the CPU only pays for the draw call, not for the triangles |
| Meshes | up to **512**, of up to **20,000 triangles** each |
| Screen | up to **640×480** (4:3). Each game can ask for less (`-- res: 320x240`) |
| Colors | **32-bit `0xRRGGBBAA`**: 8 bits per channel plus **alpha 0-255** with blending everywhere (2D, images, text, 3D). Light and fog in 3D |
| 3D | z-buffer, flat per-face shading, perspective-correct textures with crisp pixels, linear fog, billboards |
| Frames | **60** per second (or 30 with `-- fps: 30`) |
| Sound | **8 voices**: square, triangle, sawtooth, sine and noise, or a recorded sound |
| Recorded sounds | up to **64 per cartridge** (from `.wav`), mono, 4,000 to 48,000 Hz, 8 or 16 bits, **8 MB** of samples in total |
| Input | **4 players** (D-pad, A, B, X, Y, START) and a full keyboard (64 keys and text) that is added to player 1 |
| Images | up to **64 per cartridge**, up to 1024×1024 (4 million pixels in total), RGBA with alpha |
| 3D models | up to **64 per cartridge** (from `.glb`), up to 20,000 triangles and 64 animation frames; their texture is one more image. `glModel` charges and takes VRAM like `glMkMesh` |
| Sprites | 256 defined by code (`sprdef`) |
| Saving | per-game `savedata` / `loaddata` |
| Cartridge | `.r64` v6: verified R64 ASM (no source code), RGBA images, models, sounds, title, resolution and CRC32; up to 16 MB |

## Changes from v1

v2 replaces the fixed 64-color palette with 32-bit color, the same model as Vircon32 (8 bits per channel and
an alpha channel). Following rule 4, **every v1 cartridge still runs exactly as before**:

| | v1 cartridges (versions 2-4) | v2 cartridges (versions 5-6) |
|---|---|---|
| Colors in the API | palette index 0-63 | `0xRRGGBBAA` |
| Images | palette indices, transparent or opaque | RGBA, alpha 0-255 |
| VRAM | 1 byte per image pixel; 37 bytes per triangle, 61 with UVs | 4 bytes per image pixel; 40 bytes per triangle, 64 with UVs |

The cartridge version decides the mode. A source that still uses palette indices can keep building v1
cartridges with the line `-- colors: palette`. Cycle costs did not change.

## What happens when a limit is exceeded

| Limit | Result |
|---|---|
| CPU cycles | the frame pauses and continues on the next one: the game **slows down** |
| GPU triangles | the frame lasts as many frames as the GPU needs (120,000 triangles → 2 frames): it **slows down** |
| RAM | "not enough memory" error |
| VRAM | "out of VRAM" error |
| Meshes, images, models, resolution | error when creating them or when building the cartridge |

## Rules

1. **Same result everywhere.** Cycles, RAM, VRAM and triangles are counted the same way in all
   versions. The only thing that changes between devices is how long the host takes, never what the game can do.
2. **The reference console meets the specification.** The Orange Pi Zero 3 (or whichever reference board is
   chosen) must run **any** valid cartridge at full speed. To do so it uses its GPU (OpenGL ES).
   Other devices may run slower if they cannot keep up, but the game behaves the same.
3. **The specification does not grow for a game.** If a game does not fit, the game is optimized. The tools
   (model converter, editor, IDE) can keep growing.
4. **Changes only with a new version.** A new version must keep running every cartridge of the previous ones (v2 runs all v1 cartridges).

## Pending to close v2

- **Measure the GPU on the board** (Mali-G31 with Panfrost) and confirm or adjust the 100,000 triangles per frame.
- **Measure the R64 CPU on the board:** check that the 12 MHz hold at 60 fps with cycle counting.
