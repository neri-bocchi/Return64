# Return64 examples

Games made for [Return64](../README.md), each one showing a part of the console. All the code and the art are
original. They run the same on both consoles (web and native).

## Layout

```
examples/
  01_hello.lua         a game is one .lua file...
  04_platforms/        ...plus, if it has assets, a folder with the same name (PNG, GLB, WAV, maps)
  roms/                the built cartridges (.r64), made with `npm run build`
  tools/               scripts that generate the assets of the examples
```

## The games

| | Game | What it shows | Cartridge |
|---|---|---|---|
| 01 | **Hello 3D** | 3D primitives spinning with 2D text on top. The shortest example | 1 KB |
| 02 | **Star Tunnel** | A complete small game: dodge the blocks, with a saved record (`savedata`) | 6 KB |
| 03 | **Gem Forest** | First-person walking, billboards (`glSpr`) and a 2D minimap. Collect the 8 gems | 5 KB |
| 04 | **Platforms** | PNG sprite sheets (`04_platforms/hero.png`, `blocks.png`): run, jump and collect coins | 8 KB |
| 05 | **Dungeon 64** | 90s-style shooter: perspective-correct textures and an animated `.glb` zombie (16 frames) | 159 KB |
| 06 | **Bounce** | Paddle tennis for 1 or 2 players (two joysticks or one keyboard), with a custom PNG font | 23 KB |
| 07 | **Sun Road** | Arcade racing on a road built as you go, with curves, hills, forks, themes and `.glb` cars | 385 KB |
| 08 | **Wrecker** | A crane with a wrecking ball and 2D rigid-body physics (`-- include: physics`) | 27 KB |
| 09 | **Fortress 64** | Quake-style world: BSP, PVS, colored and animated light baked per vertex, collisions (`-- include: bsp`) | 4.1 MB |
| 10 | **Rolo Rush** | Fast 3D platformer with momentum physics: loops, banked turns, jumps | 42 KB |
| 11 | **Sound Board** | Recorded `.wav` sounds: effects at any speed and a looping music track | 221 KB |
| 12 | **Clay Studio** | Smooth shading (`glSmooth`) with textures: the same piece flat and smooth side by side, with a moving light | 119 KB |

The controls of each game are at the top of its `.lua` file.

### Notes on some of them

**Dungeon 64** draws its walls, floor and ceiling with textures and its zombies with an imported model
(`05_dungeon/zombie.glb`): building the cartridge bakes its walk cycle into 16 frames of 2,231 triangles.
With 100 zombies it uses about 30 % of the CPU.

**Sun Road** is all 3D: the road is built as meshes in chunks with real curves and hills, and the sky is a mesh
around the camera. At the end of each stage the road forks, and the side you take picks the next one (5 stages
out of 15).

**Fortress 64** is drawn with [TrenchBroom](https://trenchbroom.github.io/) in `09_fortress/fortress.map` and
compiled with the console's map tool:

```bash
node tools/map.js examples/09_fortress/fortress.map    # -> examples/09_fortress/map.lua and the tinted atlases
```

How the engine works is explained in the main README, under "Quake-style worlds".

**Rolo Rush** keeps its whole level as code: a list of pieces (straights, banked turns, hills, loops, ramps and
gaps) becomes a track sampled every meter, each sample with its own frame (forward, up and right). On the track,
the player is "meters along it" and "meters to the side": gravity along the track speeds him up or slows him
down, and the normal force (speed² × curvature, minus gravity along the up vector) decides whether he stays
on it. At the top of a loop that force is only positive with enough speed, so a slow armadillo falls off; the
crest of a fast hill or the lip of a ramp throws him into the air, where he is a free 3D point until he lands.
Everything (track, models, clouds and islands) is built with `glMkMesh` at startup, so the cartridge weighs 42 KB.

**Sound Board** plays the `.wav` files of `11_sound/`, which are synthesized by `tools/sfx.js`.

**Clay Studio** builds a torus, a lathe-turned vase and a lumpy blob with `glMkMesh` and shows each one (and the
console's sphere, cylinder and cube) twice: flat on the left, `glSmooth(true)` on the right. The cube looks the
same on both sides, because edges sharper than 60° stay hard. The glazes, the wood of the turntable and the floor
tiles are textures (`12_smooth/clay.png`, drawn by `tools/art.js`); the meshes carry UVs that go once around
and once along each piece, and X turns the textures off to compare.

## Playing them

```bash
# from the root of the repository
npm run serve                                   # http://localhost:8064/web/ide.html: every example is in the menu
node cli/r64.js run examples/02_tunnel.lua      # headless (with --png, --press, --frames)

cd native && make
./r64n run ../examples/10_rolo.lua              # from the code
./r64n run ../examples/roms/10_rolo.r64         # from the cartridge
```

## Building them

```bash
npm run build                 # every example -> examples/roms/*.r64 and web/examples.js (the IDE menu)
node examples/tools/art.js    # redraws the PNG art (it is all drawn by code)
node examples/tools/sfx.js    # re-synthesizes the .wav sounds of 11_sound
```

The tests of both consoles (`npm test` and `make test` in `native/`) run every example and check the
cartridges in `roms/`, so a new game here is tested automatically.
