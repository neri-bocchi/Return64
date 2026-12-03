#!/bin/sh
# Return64 Native tests (embedded Lua 5.3)
cd "$(dirname "$0")/.." || exit 1
R=./r64n-headless
T=$(mktemp -d)
ok=0; failures=0
pass() { ok=$((ok + 1)); }
fail() { failures=$((failures + 1)); echo "FAIL $1"; }

# 1. real Lua 5.3: the output must match the expected one
if $R test tests/language.lua --frames 1 2>/dev/null | diff -u tests/language.expected - > "$T/diff"; then pass; else fail "language"; cat "$T/diff"; fi

# 1b. fonts: the console's (UTF-8 text) and a custom one from a PNG; the web must measure the same
if $R test tests/source.lua --frames 1 2>/dev/null | diff -q tests/source.expected - >/dev/null; then pass; else fail "fonts"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/source.lua --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/source.expected - >/dev/null; then pass; else fail "fonts in the web version"; fi
fi

# 1c. 4 players, keys by name and typed text (same on the web)
TA="--frames 2 --press A --press2 UP --keys q,space,f1"
if $R test tests/keyboard.lua $TA --type "Hello ñ" 2>/dev/null | diff -q tests/keyboard.expected - >/dev/null; then pass; else fail "keyboard and players"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/keyboard.lua $TA --type "Hello ñ" 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/keyboard.expected - >/dev/null; then pass; else fail "keyboard and players in the web version"; fi
fi
# virtual GPU: 100000 triangles per frame; if it goes over, the frame slows down (the CPU does not pay per triangle)
if $R test tests/gpu.lua --frames 10 2>&1 | grep -q "slow frames"; then fail "GPU within budget"; else pass; fi
if $R test tests/gpu.lua --frames 10 --press A 2>&1 | grep -q "slow frames"; then pass; else fail "GPU over the triangle budget"; fi
# mesh limits: 20000 triangles, 512 meshes, 64 MB of VRAM (same in the web version); 40 bytes per triangle
if $R test tests/meshes.lua --frames 1 2>/dev/null | diff -q tests/meshes.expected - >/dev/null; then pass; else fail "mesh and VRAM limits"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/meshes.lua --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/meshes.expected - >/dev/null; then pass; else fail "mesh and VRAM limits in the web version"; fi
fi

# libraries: "-- include: name" inserts lib/name.lua on a single line (the game's lines do not change)
if $R test tests/include.lua --frames 1 2>/dev/null | grep -v '^OK' | diff -q tests/include.expected - >/dev/null; then pass; else fail "library include"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/include.lua --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/include.expected - >/dev/null; then pass; else fail "library include in the web version"; fi
fi
printf -- '-- include: nonexistent\nprint(1)' > "$T/inc.lua"
case "$($R build "$T/inc.lua" -o "$T/inc.r64" 2>&1)" in *"line 1"*"nonexistent"*) pass ;; *) fail "include of a library that does not exist" ;; esac
mkdir -p "$T/inc2"; printf 'local x = = 1' > "$T/inc2/broken.lua"; printf 'print(1)\n-- include: broken' > "$T/inc2.lua"
case "$($R build "$T/inc2.lua" -o "$T/inc2.r64" 2>&1)" in *"line 2"*"broken.lua:1"*) pass ;; *) fail "include of a library with errors" ;; esac
# backward compatibility: "-- include: fisica" loads physics.lua and binds the local variable fisica
mkdir -p "$T/lib"; printf 'return {x = 7}' > "$T/lib/physics.lua"; printf -- '-- include: fisica\nprint(fisica.x)' > "$T/fis.lua"
if [ "$($R test "$T/fis.lua" --frames 1 2>/dev/null)" = "7" ]; then pass; else fail "include: fisica (compat)"; fi

# r64n bench: calibrates the load up to the spec limit and measures
case "$($R bench bench/cpu_arithmetic.lua bench/gpu_meshes.lua --frames 5 --seconds 1 2>/dev/null)" in
  *"cpu_arithmetic     CPU  9"*"gpu_meshes"*"GPU  9"*) pass ;; *) fail "r64n bench" ;; esac

# .glb models: glModel with a texture (correctly oriented), plain color and animation (same on the web)
if $R test tests/models.lua --img tests/models --frames 1 2>/dev/null | grep -v '^OK' | diff -q tests/models.expected - >/dev/null; then pass; else fail "glb models"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/models.lua --img tests/models --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/models.expected - >/dev/null; then pass; else fail "glb models in the web version"; fi
  # the cartridge with models built here and the one built on the web carry the same meshes and textures
  if $R build tests/models.lua --img tests/models -o "$T/mod.r64" >/dev/null 2>&1 && node ../cli/r64.js build tests/models.lua --img tests/models -o "$T/modw.r64" >/dev/null 2>&1 && node -e "
    const R = require('../src/index.js'), fs = require('fs');
    const a = R.decodeROM(new Uint8Array(fs.readFileSync('$T/mod.r64'))), b = R.decodeROM(new Uint8Array(fs.readFileSync('$T/modw.r64')));
    const eq = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
    if (a.models.length !== 2 || b.models.length !== 2) process.exit(1);
    for (const m of a.models) {
      const o = b.models.find(x => x.name === m.name);
      if (!o || !eq(m.pos, o.pos) || !eq(m.idx, o.idx) || !eq(m.cols, o.cols) || !!m.uv !== !!o.uv || (m.uv && !eq(m.uv, o.uv))) process.exit(1);
    }
    if (a.colors !== b.colors) process.exit(1);
    for (const im of a.images) { const o = b.images.find(x => x.name === im.name); if (!o || !eq(im.px || im.rgba, o.px || o.rgba)) process.exit(1); }
  " 2>/dev/null; then pass; else fail "models: the native cartridge and the web one are equal"; fi
fi
if $R test "$T/mod.r64" --frames 1 2>/dev/null | grep -v '^OK' | diff -q tests/models.expected - >/dev/null; then pass; else fail "models from the cartridge"; fi
printf 'glTF' > "$T/bad.glb"; mkdir -p "$T/bad"; cp "$T/bad.glb" "$T/bad/x.glb"; printf 'print(1)' > "$T/bad.lua"
case "$($R build "$T/bad.lua" -o "$T/bad.r64" 2>&1)" in *"x.glb"*) pass ;; *) fail "a broken .glb model gives a clear error" ;; esac

# recorded sounds (.wav): sound, sfx and sfxstop, and the cartridge section (same on the web, byte for byte)
if $R test tests/sound.lua --img tests/sound --frames 1 2>/dev/null | grep -v '^OK' | diff -q tests/sound.expected - >/dev/null; then pass; else fail "wav sounds"; fi
if $R build tests/sound.lua --img tests/sound -o "$T/snd6.r64" >/dev/null 2>&1 &&
   $R test "$T/snd6.r64" --frames 1 2>/dev/null | grep -v '^OK' | diff -q tests/sound.expected - >/dev/null; then pass; else fail "wav sounds from a v6 cartridge"; fi
if command -v node >/dev/null 2>&1; then
  if node ../cli/r64.js run tests/sound.lua --img tests/sound --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/sound.expected - >/dev/null; then pass; else fail "wav sounds in the web version"; fi
  if $R build tests/sound.lua --img tests/sound --source -o "$T/snd5.r64" >/dev/null 2>&1 && node ../cli/r64.js build tests/sound.lua --img tests/sound -o "$T/sndw.r64" >/dev/null 2>&1 &&
     cmp -s "$T/snd5.r64" "$T/sndw.r64"; then pass; else fail "wav sounds: the native cartridge and the web one are equal"; fi
  if node ../cli/r64.js run "$T/snd6.r64" --frames 1 2>/dev/null | sed -n 's/^log: //p' | diff -q tests/sound.expected - >/dev/null; then pass; else fail "web version runs a native cartridge with sounds"; fi
fi
mkdir -p "$T/badw"; printf 'RIFFxxxxWAVEjunk' > "$T/badw/x.wav"; printf 'print(1)' > "$T/badw.lua"
case "$($R build "$T/badw.lua" -o "$T/badw.r64" 2>&1)" in *"x.wav"*"WAV"*) pass ;; *) fail "a broken .wav gives a clear error" ;; esac

# colors: 0xRRGGBBAA (cartridges v5/v6)
# - colors.lua: constants, rgb(), pget, wrap-around, alpha in 2D, images, sprites, fonts and 3D, glFog(-1)
if $R test tests/colors.lua --frames 2 2>/dev/null | diff -u tests/colors.expected - > "$T/diff"; then pass; else fail "RGBA colors"; cat "$T/diff"; fi
# - VRAM: images take 4 bytes per pixel (tests/colors/big.png is 512x512: 1 MB)
case "$($R test tests/colors.lua --frames 1 2>&1)" in *"VRAM 1.0 MB"*) pass ;; *) fail "VRAM of RGBA images" ;; esac
# - cartridge versions: v6 (R64 ASM) and v5 (--source); they round-trip
ver() { od -An -tu1 -j4 -N1 "$1" | tr -d ' '; }
if $R build tests/colors.lua -o "$T/c6.r64" >/dev/null && [ "$(ver "$T/c6.r64")" = 6 ] &&
   $R test "$T/c6.r64" --frames 2 2>/dev/null | diff -q tests/colors.expected - >/dev/null; then pass; else fail "v6 cartridge (RGBA images, RLE32)"; fi
if $R build tests/colors.lua --source -o "$T/c5.r64" >/dev/null && [ "$(ver "$T/c5.r64")" = 5 ] &&
   $R test "$T/c5.r64" --frames 2 2>/dev/null | diff -q tests/colors.expected - >/dev/null; then pass; else fail "v5 cartridge"; fi
if $R dump "$T/c6.r64" | grep -q "SYS   rgb"; then pass; else fail "dump of a v6 cartridge"; fi
# - "-- colors:": rgba is the only mode; the old palette and unknown values give clear errors
printf -- '-- colors: rgba\nprint(WHITE)\n' > "$T/rgbc.lua"
if [ "$($R test "$T/rgbc.lua" --frames 1 2>/dev/null)" = "4294967295" ]; then pass; else fail "'-- colors: rgba' is accepted"; fi
printf -- '-- colors: palette\nprint(1)\n' > "$T/palc.lua"
case "$($R build "$T/palc.lua" -o "$T/palc.r64" 2>&1)" in *"line 1: palette colors are no longer supported (remove the '-- colors:' line)"*) pass ;; *) fail "'-- colors: palette' gives a clear error" ;; esac
printf -- '-- colors: cmyk\nprint(1)\n' > "$T/badc.lua"
case "$($R build "$T/badc.lua" -o "$T/badc.r64" 2>&1)" in *"line 1: invalid colors 'cmyk' (only rgba is supported)"*) pass ;; *) fail "invalid '-- colors:' value" ;; esac
# - old cartridges (v2-v4, 64-color palette) are rejected with a clear message: a v6 one with its version byte set to 4
if command -v node >/dev/null 2>&1; then
  node -e "
    const fs = require('fs'), b = fs.readFileSync('$T/c6.r64'); b[4] = 4;
    let c = ~0; for (let i = 0; i < b.length - 4; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
    b.writeUInt32LE((~c) >>> 0, b.length - 4); fs.writeFileSync('$T/c4.r64', b);" 2>/dev/null
  case "$($R test "$T/c4.r64" --frames 1 2>&1)" in *"old ROM version 4 (palette colors): it is no longer supported; rebuild it from its .lua"*) pass ;; *) fail "a v4 cartridge gives a clear error" ;; esac
fi

# 2. errors with clear messages (in English and with the line)
while IFS= read -r line; do
  case "$line" in "#"*|"") continue ;; esac
  printf '%s' "${line%% => *}" | tr '|' '\n' > "$T/e.lua"
  expected="${line#* => }"
  output=$($R test "$T/e.lua" --frames 3 2>&1)
  case "$output" in *"$expected"*) pass ;; *) fail "expected: $expected"; echo "   got: $output" ;; esac
done < tests/errors.txt

# 3. a game that goes over the budget slows down without failing
case "$($R test tests/slow.lua --frames 5 2>&1)" in *"OK"*"slow frames"*) pass ;; *) fail "slowdown" ;; esac

# 4. cartridges: build, load, detect corruption and compatibility with the web version
if $R build ../examples/05_dungeon.lua -o "$T/m.r64" --source >/dev/null && $R test "$T/m.r64" --frames 30 2>&1 | grep -q "^OK"; then pass; else fail "native cartridge"; fi
cp "$T/m.r64" "$T/broken.r64"; printf 'X' | dd of="$T/broken.r64" bs=1 seek=60 conv=notrunc 2>/dev/null
if $R test "$T/broken.r64" 2>&1 | grep -q "checksum"; then pass; else fail "detect a corrupt ROM"; fi
for rom in ../examples/roms/*.r64; do
  [ -e "$rom" ] || continue
  if $R test "$rom" --frames 30 --press A 2>&1 | grep -q "^OK"; then pass; else fail "web ROM $rom"; fi
done
if command -v node >/dev/null 2>&1; then
  if node -e "
    const R = require('../src/index.js'), fs = require('fs');
    const rom = R.decodeROM(new Uint8Array(fs.readFileSync('$T/m.r64')));
    if (rom.title !== 'Dungeon 64' || rom.images.length !== 5 || rom.w !== 640) process.exit(1);
  " 2>/dev/null; then pass; else fail "the web version reads the native cartridge"; fi
fi

# 5. R64 CPU: v4 cartridges (without source code) that behave the same as the original code
if $R build tests/language.lua -o "$T/l.r64" >/dev/null && $R test "$T/l.r64" --frames 1 2>/dev/null | diff -q tests/language.expected - >/dev/null; then pass; else fail "language in R64 ASM"; fi
if grep -q "Lua 5.3 Test" "$T/l.r64"; then pass; else fail "the v4 cartridge does not show the title"; fi
if grep -q "language.expected\|string.format" "$T/l.r64"; then fail "the v4 cartridge exposes the code"; else pass; fi
for f in ../examples/*.lua; do
  b=$(basename "$f" .lua)
  if $R build "$f" -o "$T/$b.r64" >/dev/null && $R test "$f" --frames 120 --press A,RIGHT --png "$T/$b.a.png" >/dev/null 2>&1 &&
     $R test "$T/$b.r64" --frames 120 --press A,RIGHT --png "$T/$b.b.png" >/dev/null 2>&1 && cmp -s "$T/$b.a.png" "$T/$b.b.png"
  then pass; else fail "R64 ASM of $b (the image does not match the original code)"; fi
done
printf 'function update()\n  x = x + dx\n  if x > 632 then\n    dx = -dx\n    beep(440, 2)\n  end\nend\n' > "$T/d.lua"
if $R dump "$T/d.lua" | grep -q "SYS   beep, r0, 2 arg"; then pass; else fail "dump with SYS"; fi
# backward compatibility: usocpu/usogpu compile to the same BIOS services, shown with their English names
printf 'function update()\n  local a, b = usocpu(), usogpu()\nend\n' > "$T/u.lua"
if $R dump "$T/u.lua" | grep -q "SYS   cpuuse" && $R dump "$T/u.lua" | grep -q "SYS   gpuuse"; then pass; else fail "usocpu/usogpu aliases"; fi
if command -v node >/dev/null 2>&1; then
  # the web version runs the v4 cartridges and they look the same as the source code (same random seed)
  for f in ../examples/*.lua; do
    b=$(basename "$f" .lua)
    $R build "$f" --source -o "$T/$b.v3.r64" >/dev/null
    if node -e "
      Date.now = () => 1234567;
      const R = require('../src/index.js'), fs = require('fs');
      const run = file => { const m = new R.Machine({ onLog: () => {}, onError: () => {} });
        m.load(new Uint8Array(fs.readFileSync(file))); m.input.keys = 18;
        for (let i = 0; i < 120 && !m.error; i++) { m.step(); m.render(); }
        if (m.error) throw m.error; return Buffer.from(m.gpu.fb.buffer).toString('base64'); };
      process.exit(run('$T/$b.r64') === run('$T/$b.v3.r64') ? 0 : 1);
    " 2>/dev/null; then pass; else fail "the web version runs the R64 ASM of $b"; fi
  done
  # the verifier rejects tampered R64 code (with the checksum fixed)
  if node -e "
    const fs = require('fs'), d = fs.readFileSync('$T/01_hello.r64');
    let p = 10; for (let k = 0; k < 2; k++) p += 2 + d.readUInt16LE(p);
    const code = p + 4 + 5;                  /* code section: R64A + version */
    let q = code; while (d[q] & 0x80) q++; q++; while (d[q] & 0x80) q++; q += 5; while (d[q] & 0x80) q++; q++;
    d.writeUInt32LE(((0x25 << 26) | (200 << 18) | 3) >>> 0, q);      /* CALL r200: nonexistent register */
    let c = ~0; for (let i = 0; i < d.length - 4; i++) { c ^= d[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
    d.writeUInt32LE((~c) >>> 0, d.length - 4);
    fs.writeFileSync('$T/bad.r64', d);
  " && $R test "$T/bad.r64" 2>&1 | grep -q "invalid ROM: incorrect R64 code"; then pass; else fail "the verifier did not reject tampered R64 code"; fi
fi

# budget control: cpuuse(), gpuuse(), warnings and strict mode (same in the native and the web versions)
expected="cpu rises true, measures the loop true|gpu 120 triangles|compat true true"
if [ "$($R test tests/budget.lua --frames 5 2>/dev/null | grep -v '^OK' | tr '\n' '|' | sed 's/|$//')" = "$expected" ]; then pass; else fail "cpuuse and gpuuse"; fi
case "$($R test tests/overrun.lua --frames 90 2>&1)" in
  *"WARNING frame 0: CPU 150%"*"WARNING frame 60: CPU 150%"*OK*"[there were slow frames]"*) pass ;; *) fail "warning for a frame over the CPU budget" ;; esac
case "$($R test tests/overrun_gpu.lua --frames 3 2>&1)" in *"GPU 120% (120000 of 100000 triangles)"*OK*) pass ;; *) fail "warning for a frame over the GPU budget" ;; esac
case "$($R test tests/overrun.lua --frames 5 --strict 2>&1)" in
  *"line 4: strict mode: the frame went over the CPU budget"*) pass ;; *) fail "strict mode: CPU" ;; esac
case "$($R test tests/overrun_gpu.lua --frames 3 --strict 2>&1)" in
  *"line 8: strict mode: the frame went over the GPU budget (102000 of 100000"*) pass ;; *) fail "strict mode: GPU" ;; esac
if command -v node >/dev/null 2>&1; then
  if [ "$(node ../cli/r64.js run tests/budget.lua --frames 5 2>/dev/null | sed -n 's/^log: //p' | tr '\n' '|' | sed 's/|$//')" = "$expected" ]; then pass; else fail "cpuuse and gpuuse in the web version"; fi
  case "$(node ../cli/r64.js run tests/overrun_gpu.lua --frames 3 --strict 2>&1)" in
    *"line 8): strict mode: the frame went over the GPU budget (102000 of 100000"*) pass ;; *) fail "strict mode in the web version" ;; esac
fi

# glSmooth (Gouraud): a BIOS service (0x49, 5 cycles like glLit), off by default; with a 60-degree crease the cube
# stays flat, the sphere gets smooth, and without lighting it changes nothing
printf -- 'glSmooth(true)\n' > "$T/sm.lua"
if $R build "$T/sm.lua" -o "$T/sm.r64" >/dev/null && $R dump "$T/sm.r64" | grep -q "SYS   glSmooth"; then pass; else fail "glSmooth is a BIOS service"; fi
printf -- 'function update() for i = 1, 1000 do glSmooth(i %% 2 == 0) end print(cpuuse()) end\n' > "$T/smc.lua"
printf -- 'function update() for i = 1, 1000 do glLit(i %% 2 == 0) end print(cpuuse()) end\n' > "$T/litc.lua"
if [ "$($R test "$T/smc.lua" --frames 1 2>/dev/null | head -1)" = "$($R test "$T/litc.lua" --frames 1 2>/dev/null | head -1)" ]; then pass; else fail "glSmooth costs the same as glLit"; fi
shape() {   # shape() <file> <primitive> <lines before drawing>
  printf -- 'function draw() cls(0x203040FF) glCam(0, 1.5, -3, 0, 0, 0) %s glTurn(0.4, 0.7, 0) glSize(1.6) %s(ORANGE) end\n' "$3" "$2" > "$T/$1.lua"
  $R test "$T/$1.lua" --frames 1 --png "$T/$1.png" >/dev/null 2>&1
}
shape cube_flat glCube ''; shape cube_smooth glCube 'glSmooth(true)'
shape sph_flat glSphere ''; shape sph_smooth glSphere 'glSmooth(true)'
shape sph_unlit glSphere 'glLit(false)'; shape sph_unlit_smooth glSphere 'glLit(false) glSmooth(true)'
if cmp -s "$T/cube_flat.png" "$T/cube_smooth.png"; then pass; else fail "glSmooth: a cube keeps its hard edges"; fi
if [ -s "$T/sph_smooth.png" ] && ! cmp -s "$T/sph_flat.png" "$T/sph_smooth.png"; then pass; else fail "glSmooth: a sphere gets smooth"; fi
if [ -s "$T/sph_unlit.png" ] && cmp -s "$T/sph_unlit.png" "$T/sph_unlit_smooth.png"; then pass; else fail "glSmooth without lighting changes nothing"; fi

# vertex light: glMkMesh(data, [uv], [light]) with r, g, b per corner (0 to 2), glMesh(id, [c], [k])
printf -- 'glMkMesh({0,0,0, 0,1,0, 1,0,0, 1}, nil, {1,1,1})\n' > "$T/vl1.lua"
case "$($R test "$T/vl1.lua" --frames 1 2>&1)" in *"glMkMesh: the light table must have 9 numbers per triangle (9), it has 3"*) pass ;; *) fail "glMkMesh: wrong light table size" ;; esac
vlbig() {   # vlbig <file> <third argument of glMkMesh>: 20000 triangles, the VRAM they take
  printf -- 'local d, l = {}, {} for i = 1, 20000 do for _, v in ipairs({0,0,0, 0,1,0, 1,0,0, 1}) do d[#d + 1] = v end for k = 1, 9 do l[#l + 1] = 1 end end\nfunction init() glMkMesh(d, nil, %s) end\n' "$2" > "$T/$1.lua"
  $R test "$T/$1.lua" --frames 1 2>&1 | grep -o "VRAM [0-9.]* MB"
}
if [ "$(vlbig vlv0 nil)" = "VRAM 0.8 MB" ] && [ "$(vlbig vlv1 l)" = "VRAM 1.0 MB" ]; then pass; else fail "vertex light takes 12 more bytes of VRAM per triangle"; fi
vlshape() {   # vlshape <file> <lines before drawing> <glMesh extra arguments>: a lit quad over the whole screen
  printf -- 'local q\nfunction init() q = glMkMesh({-9,-9,0, -9,9,0, 9,9,0, 0x808080FF, -9,-9,0, 9,9,0, 9,-9,0, 0x808080FF}, nil, {0,0,0, 2,2,2, 1,0.5,0, 0,0,0, 1,0.5,0, 0.5,1,2}) end\nfunction draw() cls(BLACK) glCam(0, 0, -3, 0, 0, 0) %s glMesh(q%s) print(string.format("%%08x %%08x", pget(320, 240), pget(600, 400))) end\n' "$2" "$3" > "$T/$1.lua"
  $R test "$T/$1.lua" --frames 1 --png "$T/$1.png" 2>/dev/null | head -1
}
vlshape vl_a '' ''
vlshape vl_b 'glLight(1, 0, 0) glAmbient(0.9) glSmooth(true) glLit(false)' ''
if [ -s "$T/vl_a.png" ] && cmp -s "$T/vl_a.png" "$T/vl_b.png"; then pass; else fail "vertex light ignores glLight, glAmbient, glSmooth and glLit"; fi
if [ "$(vlshape vl_k0 '' ', nil, 0')" = "000000ff 000000ff" ]; then pass; else fail "glMesh with k = 0: black"; fi
# (the center is on the diagonal between corners without blue light)
if [ "$(vlshape vl_k4 '' ', WHITE, 4')" = "ffff00ff ffffffff" ]; then pass; else fail "vertex light: overbright is clamped to 255"; fi
printf -- 'local q\nfunction init() q = glMkMesh({-9,-9,0, -9,9,0, 9,9,0, WHITE, -9,-9,0, 9,9,0, 9,-9,0, WHITE}, nil, {1,0.5,0, 1,0.5,0, 1,0.5,0, 1,0.5,0, 1,0.5,0, 1,0.5,0}) end\nfunction draw() cls(BLACK) glCam(0, 0, -3, 0, 0, 0) glMesh(q) print(string.format("%%08x", pget(320, 240))) end\n' > "$T/vlc.lua"
if [ "$($R test "$T/vlc.lua" --frames 1 2>/dev/null | head -1)" = "ff8000ff" ]; then pass; else fail "vertex light: colored light"; fi

# 6. examples: 300 frames without errors
for f in ../examples/*.lua; do
  output=$($R test "$f" --frames 300 --press A,RIGHT,UP 2>&1)
  case "$output" in OK*) pass ;; *) fail "example $f"; echo "   $output" ;; esac
done

# OpenGL renderer: each example must look the same as with the software renderer (up to 1% different pixels,
# because of triangle edges). Needs r64n with SDL and a GPU: if there is none, it is skipped.
if [ -x ./r64n ] && command -v node >/dev/null 2>&1 && ./r64n test tests/gpu.lua --frames 1 --gpu >/dev/null 2>&1; then
  # Gouraud: smooth primitives, a big mesh from a GPU buffer, a textured sphere and a face seen from behind
  ./r64n test tests/smooth_scene.lua --img tests/colors --frames 2 --png "$T/smooth-sw.png" >/dev/null 2>&1
  ./r64n test tests/smooth_scene.lua --img tests/colors --frames 2 --gpu --png "$T/smooth-gl.png" >/dev/null 2>&1
  if node tests/compare.js "$T/smooth-sw.png" "$T/smooth-gl.png" 1 >/dev/null; then pass; else fail "OpenGL renderer differs from software: glSmooth"; fi
  # vertex light: colored light up to 2 on a big mesh (GPU buffer), small lit meshes, a textured one with fog,
  # a color override with k and a face seen from behind
  ./r64n test tests/vlight_scene.lua --img tests/colors --frames 2 --png "$T/vlight-sw.png" >/dev/null 2>&1
  ./r64n test tests/vlight_scene.lua --img tests/colors --frames 2 --gpu --png "$T/vlight-gl.png" >/dev/null 2>&1
  if node tests/compare.js "$T/vlight-sw.png" "$T/vlight-gl.png" 1 >/dev/null; then pass; else fail "OpenGL renderer differs from software: vertex light"; fi
  for f in ../examples/*.lua tests/engine.lua; do
    n=$(basename "$f" .lua)
    ./r64n test "$f" --frames 120 --png "$T/$n-sw.png" >/dev/null 2>&1
    ./r64n test "$f" --frames 120 --gpu --png "$T/$n-gl.png" >/dev/null 2>&1
    # the fortress has many walls seen at a grazing angle with high-contrast textures: there the software
    # renderer (perspective corrected every 16 pixels) and OpenGL (every pixel) pick another texel in ~1.2% of the screen
    limit=1; [ "$n" = 09_fortress ] && limit=2
    if node tests/compare.js "$T/$n-sw.png" "$T/$n-gl.png" $limit >/dev/null; then pass; else fail "OpenGL renderer differs from software: $n"; fi
  done
else
  echo "(no OpenGL: skipping the OpenGL renderer tests)"
fi

# the shared alpha test program (../test/alpha.lua): the native software renderer draws exactly the same
# image as the web version (../test/alpha.png), and OpenGL within the usual tolerance
if [ -e ../test/alpha.lua ] && [ -e ../test/alpha.png ]; then
  $R test ../test/alpha.lua --frames 30 --png "$T/alpha-sw.png" >/dev/null 2>&1
  if command -v node >/dev/null 2>&1; then
    if node tests/compare.js ../test/alpha.png "$T/alpha-sw.png" 0 2>/dev/null | grep -q "max difference 0)"; then pass; else fail "alpha: the native software image differs from the web one"; fi
    if [ -x ./r64n ] && ./r64n test tests/gpu.lua --frames 1 --gpu >/dev/null 2>&1; then
      ./r64n test ../test/alpha.lua --frames 30 --gpu --png "$T/alpha-gl.png" >/dev/null 2>&1
      if node tests/compare.js ../test/alpha.png "$T/alpha-gl.png" 1 >/dev/null; then pass; else fail "alpha: OpenGL differs from the web image"; fi
    fi
  fi
else
  echo "(no ../test/alpha.lua yet: skipping the cross-check with the web version)"
fi

# the shared Gouraud test program (../test/smooth.lua, made by the web version): the native software renderer
# draws almost the same image as the web one (float precision), and OpenGL too
if [ -e ../test/smooth.lua ] && [ -e ../test/smooth.png ] && command -v node >/dev/null 2>&1; then
  simg=""; [ -d ../test/smooth ] && simg="--img ../test/smooth"
  $R test ../test/smooth.lua $simg --frames 30 --png "$T/smooth2-sw.png" >/dev/null 2>&1
  if node tests/compare.js ../test/smooth.png "$T/smooth2-sw.png" 1 >/dev/null; then pass; else fail "smooth: the native software image differs from the web one"; fi
  if [ -x ./r64n ] && ./r64n test tests/gpu.lua --frames 1 --gpu >/dev/null 2>&1; then
    ./r64n test ../test/smooth.lua $simg --frames 30 --gpu --png "$T/smooth2-gl.png" >/dev/null 2>&1
    if node tests/compare.js "$T/smooth2-sw.png" "$T/smooth2-gl.png" 1 >/dev/null; then pass; else fail "smooth: OpenGL differs from software"; fi
  fi
else
  echo "(no ../test/smooth.lua yet: skipping the Gouraud cross-check with the web version)"
fi

# the shared vertex light test program (../test/vlight.lua, made by the web version): the native software renderer
# draws almost the same image as the web one (float precision), and OpenGL too
if [ -e ../test/vlight.lua ] && [ -e ../test/vlight.png ] && command -v node >/dev/null 2>&1; then
  vimg=""; [ -d ../test/vlight ] && vimg="--img ../test/vlight"
  $R test ../test/vlight.lua $vimg --frames 30 --png "$T/vlight2-sw.png" >/dev/null 2>&1
  if node tests/compare.js ../test/vlight.png "$T/vlight2-sw.png" 1 >/dev/null; then pass; else fail "vlight: the native software image differs from the web one"; fi
  if [ -x ./r64n ] && ./r64n test tests/gpu.lua --frames 1 --gpu >/dev/null 2>&1; then
    ./r64n test ../test/vlight.lua $vimg --frames 30 --gpu --png "$T/vlight2-gl.png" >/dev/null 2>&1
    if node tests/compare.js "$T/vlight2-sw.png" "$T/vlight2-gl.png" 1 >/dev/null; then pass; else fail "vlight: OpenGL differs from software"; fi
  fi
else
  echo "(no ../test/vlight.lua yet: skipping the vertex light cross-check with the web version)"
fi

rm -rf "$T"
echo
echo "$ok ok, $failures failures"
[ "$failures" -eq 0 ]
