#!/usr/bin/env node
// Return64 - generates the art (PNG) of the examples. All the art is original and drawn by code.
// Usage: node examples/tools/art.js
const fs = require('fs');
const path = require('path');
const { encodePNG } = require('../../cli/png.js');

const EX = path.join(__dirname, '..');

// palette colors (4 levels per channel: 0, 85, 170, 255)
const C = {
  black: [0, 0, 0], white: [255, 255, 255], gray: [85, 85, 85], lgray: [170, 170, 170],
  red: [255, 0, 0], dred: [170, 0, 0], orange: [255, 170, 0], yellow: [255, 255, 85], yellowf: [255, 255, 0],
  skin: [255, 170, 85], skind: [170, 85, 0], brown: [170, 85, 0], dbrown: [85, 0, 0], olive: [85, 85, 0],
  green: [0, 170, 0], lgreen: [85, 255, 85], dgreen: [0, 85, 0], blue: [0, 85, 255], dblue: [0, 0, 170],
  cyan: [0, 255, 255], dcyan: [0, 170, 170], violet: [170, 0, 170], dviolet: [85, 0, 85], pink: [255, 85, 255],
  brick: [170, 85, 85], mortar: [85, 85, 85], lblue: [170, 255, 255],
};

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8Array(w * h * 4); }
  set(x, y, c) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || !c) return;
    const o = (y * this.w + x) * 4;
    this.d[o] = c[0]; this.d[o + 1] = c[1]; this.d[o + 2] = c[2]; this.d[o + 3] = 255;
  }
  get(x, y) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0; return this.d[(y * this.w + x) * 4 + 3]; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  ellipse(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) this.set(x, y, c);
    }
  }
  circle(cx, cy, r, c) { this.ellipse(cx, cy, r, r, c); }
  line(x0, y0, x1, y1, c) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) this.set(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, c);
  }
  // 1 pixel outline around the opaque pixels, only inside the region (x, y, w, h)
  outline(x0, y0, w, h, c) {
    const marks = [];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      if (this.get(x, y)) continue;
      const neighbor = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nx = x + dx, ny = y + dy;
        return nx >= x0 && ny >= y0 && nx < x0 + w && ny < y0 + h && this.get(nx, ny);
      });
      if (neighbor) marks.push([x, y]);
    }
    for (const [x, y] of marks) this.set(x, y, c);
  }
  save(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, encodePNG(this.w, this.h, this.d));
    console.log('OK  ' + path.relative(path.join(__dirname, '..'), file) + `  ${this.w}x${this.h}`);
  }
}

// deterministic noise
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

// ================= 04_platforms =================
function hero() {
  const L = new Canvas(64, 16);
  const frame = (f, legs, armsUp) => {
    const o = f * 16;
    L.rect(o + 4, 1, 8, 2, C.brown);           // hair
    L.rect(o + 4, 3, 8, 4, C.skin);             // face
    L.rect(o + 4, 3, 2, 1, C.brown);
    L.set(o + 10, 4, C.black); L.set(o + 10, 5, C.black);   // eye (looks to the right)
    L.rect(o + 4, 7, 8, 4, C.red);             // t-shirt
    L.rect(o + 4, 11, 8, 2, C.dblue);           // trousers
    if (armsUp) { L.rect(o + 2, 4, 2, 4, C.skin); L.rect(o + 12, 4, 2, 4, C.skin); }
    else { L.rect(o + 3, 8, 1, 3, C.skin); L.rect(o + 12, 8, 1, 3, C.skin); }
    for (const [x, y, w] of legs) { L.rect(o + x, y, 2, 15 - y, C.dblue); L.rect(o + x - (w > 2 ? 1 : 0), 15, w, 1, C.black); }
    L.outline(o, 0, 16, 16, C.black);
  };
  frame(0, [[5, 13, 3], [9, 13, 3]]);               // idle
  frame(1, [[3, 13, 3], [10, 13, 3]]);              // step 1
  frame(2, [[6, 13, 2], [8, 13, 3]]);               // step 2
  frame(3, [[4, 12, 3], [10, 13, 3]], true);        // jump
  L.save(path.join(EX, '04_platforms', 'hero.png'));
}

function blocks() {
  const L = new Canvas(96, 16);
  seed = 7;
  // 1 grass
  L.rect(0, 0, 16, 16, C.brown);
  for (let i = 0; i < 14; i++) L.set(rnd() * 16, 5 + rnd() * 11, C.dbrown);
  L.rect(0, 0, 16, 4, C.green);
  for (let x = 0; x < 16; x += 2) L.set(x, 4 + (x % 4 === 0 ? 1 : 0), C.green);
  for (let i = 0; i < 6; i++) L.set(rnd() * 16, rnd() * 3, C.lgreen);
  // 2 dirt
  L.rect(16, 0, 16, 16, C.brown);
  for (let i = 0; i < 18; i++) L.set(16 + rnd() * 16, rnd() * 16, C.dbrown);
  // 3 brick
  L.rect(32, 0, 16, 16, C.brick);
  for (let y = 0; y < 16; y += 4) {
    L.rect(32, y + 3, 16, 1, C.mortar);
    const off = (y / 4) % 2 ? 4 : 0;
    for (let x = off; x < 16; x += 8) L.rect(32 + x, y, 1, 3, C.mortar);
  }
  // 4 and 5 coin (spinning)
  L.ellipse(48 + 7.5, 7.5, 6, 7, C.orange); L.ellipse(48 + 7.5, 7.5, 4.5, 5.5, C.yellow); L.rect(48 + 7, 4, 2, 8, C.orange); L.set(48 + 5, 4, C.white);
  L.ellipse(64 + 7.5, 7.5, 2.5, 7, C.orange); L.rect(64 + 7, 2, 1, 12, C.yellow);
  // 6 cloud
  L.circle(80 + 5, 9, 4, C.white); L.circle(80 + 10, 8, 5, C.white); L.circle(80 + 7, 6, 4, C.white); L.rect(80 + 2, 10, 13, 3, C.white);
  L.rect(80 + 3, 12, 11, 1, C.lblue);
  L.save(path.join(EX, '04_platforms', 'blocks.png'));
}

// ================= 05_dungeon (first-person shooter) =================
function monster() {
  // "Dungeon eye": a floating creature. 5 frames of 32x32: float1, float2, attack, hurt, dead
  const L = new Canvas(160, 32);
  const body = (o, dy, colors, eye, mouth) => {
    const [dark, mid, light] = colors;
    // tentacles
    for (let t = -1; t <= 1; t++) {
      for (let k = 0; k < 7; k++) {
        const x = o + 16 + t * 6 + Math.sin(k * 0.9 + dy + t) * 1.5, y = 24 + dy + k;
        L.rect(x, y, 2, 1, dark);
      }
    }
    L.circle(o + 16, 14 + dy, 11, dark);
    L.circle(o + 16, 14 + dy, 10, mid);
    L.circle(o + 13, 10 + dy, 4, light);
    L.circle(o + 16, 14 + dy, 10, null);
    L.ellipse(o + 16, 16 + dy, 9, 7, mid);
    // horns
    L.line(o + 8, 6 + dy, o + 5, 1 + dy, C.lgray); L.line(o + 24, 6 + dy, o + 27, 1 + dy, C.lgray);
    if (eye === 'open') {
      L.circle(o + 16, 12 + dy, 5.5, C.white);
      L.circle(o + 16, 12 + dy, 3, C.red);
      L.circle(o + 16, 12 + dy, 1.2, C.black);
      L.set(o + 14, 10 + dy, C.white);
    } else if (eye === 'closed') {
      L.rect(o + 11, 12 + dy, 11, 2, C.black);
    }
    if (mouth === 'open') {
      L.ellipse(o + 16, 20 + dy, 6, 3.5, C.black);
      for (let x = -4; x <= 4; x += 2) { L.set(o + 16 + x, 17 + dy, C.white); L.set(o + 16 + x + 1, 23 + dy, C.white); }
    } else L.rect(o + 12, 20 + dy, 9, 1, dark);
    L.outline(o, 0, 32, 32, C.black);
  };
  body(0, 0, [C.dviolet, C.violet, C.pink], 'open', 'closed');
  body(32, 1, [C.dviolet, C.violet, C.pink], 'open', 'closed');
  body(64, 0, [C.dviolet, C.violet, C.pink], 'open', 'open');
  body(96, 0, [C.violet, C.pink, C.white], 'closed', 'open');
  // dead: puddle
  L.ellipse(128 + 16, 27, 14, 4, C.dviolet); L.ellipse(128 + 16, 27, 11, 3, C.violet);
  L.ellipse(128 + 9, 28, 3, 1.5, C.dred); L.ellipse(128 + 22, 26, 2.5, 1.2, C.dred);
  L.line(128 + 10, 25, 128 + 6, 21, C.lgray); L.line(128 + 21, 25, 128 + 25, 22, C.lgray);
  L.outline(128, 0, 32, 32, C.black);
  L.save(path.join(EX, '05_dungeon', 'monster.png'));
}

function weapon() {
  // First-person plasma launcher. 2 frames of 64x48: idle and firing
  const L = new Canvas(128, 48);
  const paint = (o, firing) => {
    const dy = firing ? 3 : 0;
    // weapon body (trapezoid)
    for (let y = 14; y < 48; y++) {
      const t = (y - 14) / 34, width = 8 + t * 16;
      L.rect(o + 32 - width / 2, y + dy, width, 1, y % 6 === 0 ? C.gray : C.lgray);
    }
    L.rect(o + 26, 26 + dy, 12, 3, C.gray);
    L.rect(o + 28, 34 + dy, 8, 2, C.gray);
    // energy coil
    for (let y = 16; y < 26; y += 3) L.rect(o + 28, y + dy, 8, 1, C.cyan);
    L.rect(o + 29, 8 + dy, 6, 7, C.gray);
    L.rect(o + 30, 6 + dy, 4, 2, firing ? C.white : C.cyan);
    // hands
    L.ellipse(o + 18, 44 + dy, 7, 6, C.skin); L.ellipse(o + 46, 44 + dy, 7, 6, C.skin);
    L.rect(o + 14, 40 + dy, 9, 2, C.skind); L.rect(o + 42, 40 + dy, 9, 2, C.skind);
    if (firing) {
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4;
        L.line(o + 32, 4, o + 32 + Math.cos(a) * 9, 4 + Math.sin(a) * 6, k % 2 ? C.yellow : C.cyan);
      }
      L.circle(o + 32, 4, 3.5, C.white);
    }
    L.outline(o, 0, 64, 48, C.black);
  };
  paint(0, false);
  paint(64, true);
  L.save(path.join(EX, '05_dungeon', 'weapon.png'));
}

function items() {
  // 3 frames of 16x16: medkit, plasma battery, plasma shot
  const L = new Canvas(48, 16);
  L.rect(1, 4, 14, 11, C.white); L.rect(1, 4, 14, 2, C.lgray); L.rect(5, 1, 6, 3, C.lgray);
  L.rect(6, 6, 4, 8, C.red); L.rect(4, 8, 8, 4, C.red);
  L.outline(0, 0, 16, 16, C.black);
  L.rect(16 + 4, 2, 8, 13, C.green); L.rect(16 + 6, 0, 4, 2, C.lgray);
  L.rect(16 + 5, 4, 2, 9, C.lgreen); for (let y = 4; y < 13; y += 3) L.rect(16 + 8, y, 3, 1, C.cyan);
  L.outline(16, 0, 16, 16, C.black);
  L.circle(32 + 7.5, 7.5, 6, C.cyan); L.circle(32 + 7.5, 7.5, 4, C.lblue); L.circle(32 + 7.5, 7.5, 2, C.white);
  L.save(path.join(EX, '05_dungeon', 'items.png'));
}

function textures() {
  // 4 textures of 32x32 (power of 2: they repeat fast): stone, mossy stone, floor, ceiling
  const L = new Canvas(128, 32);
  seed = 11;
  const STONE = [[85, 85, 85], [170, 85, 85], [85, 85, 85], [170, 170, 170]];
  const stone = (o, moss) => {
    L.rect(o, 0, 32, 32, C.black);                       // mortar
    for (let row = 0; row < 4; row++) {
      const off = row % 2 ? 8 : 0;
      for (let k = -1; k < 3; k++) {
        const x0 = o + k * 16 + off + 1, y0 = row * 8 + 1;
        const base = STONE[Math.floor(rnd() * 3)];
        for (let y = y0; y < y0 + 7; y++) for (let x = Math.max(o, x0); x < Math.min(o + 32, x0 + 15); x++) {
          let c = base;
          if (y === y0 || x === x0) c = STONE[3];          // lit edge
          else if (y === y0 + 6) c = [85, 0, 0];        // bottom shadow
          if (rnd() < 0.12) c = C.gray;
          L.set(x, y, c);
        }
      }
    }
    if (moss) for (let i = 0; i < 90; i++) {
      const x = o + rnd() * 32, y = 18 + Math.pow(rnd(), 0.6) * 14;
      L.set(x, y, rnd() < 0.5 ? C.dgreen : C.green);
    }
  };
  stone(0, false);
  stone(32, true);
  // floor: large dark slabs
  L.rect(64, 0, 32, 32, [85, 85, 85]);
  for (let i = 0; i < 120; i++) L.set(64 + rnd() * 32, rnd() * 32, rnd() < 0.5 ? [85, 85, 0] : [0, 0, 0]);
  L.rect(64, 15, 32, 2, C.black); L.rect(64 + 15, 0, 2, 15, C.black); L.rect(64 + 4, 17, 2, 15, C.black);
  L.rect(64, 0, 32, 1, [170, 170, 170]); L.rect(64, 17, 32, 1, [170, 170, 170]);
  // ceiling: planks
  L.rect(96, 0, 32, 32, [0, 0, 85]);
  for (let x = 0; x < 32; x += 8) { L.rect(96 + x, 0, 1, 32, C.black); L.rect(96 + x + 1, 0, 1, 32, [85, 85, 170]); }
  for (let i = 0; i < 40; i++) L.set(96 + rnd() * 32, rnd() * 32, C.black);
  L.save(path.join(EX, '05_dungeon', 'textures.png'));
}

// ---------- 3D knight of the dungeon: 10 materials of 16x16 for the primitives ----------
// 1 bluish steel, 2 light steel, 3 chain mail, 4 gold, 5 cape, 6 shield, 7 bone, 8 blade, 9 leather, 10 breastplate
function knight() {
  const L = new Canvas(160, 16);
  seed = 64;
  const cell = (n, f) => { const o = (n - 1) * 16; for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) L.set(o + x, y, f(x, y)); };
  // metal plate with a bevel (light at the top left, shadow at the bottom right) and hammered
  const plate = (base, lit, shade, edge) => (x, y) => {
    if (x === 0 || y === 0 || x === 15 || y === 15) return edge;
    if (x === 1 || y === 1) return lit;
    if (x === 14 || y === 14) return shade;
    const r = rnd();
    return r < 0.08 ? shade : r < 0.14 ? lit : base;
  };
  const rivets = (n, c, cs) => { const o = (n - 1) * 16; for (const [x, y] of [[3, 3], [12, 3], [3, 12], [12, 12]]) { L.set(o + x, y, c); L.set(o + x + 1, y + 1, cs); } };

  cell(1, plate([85, 85, 170], [170, 170, 255], [0, 0, 85], [0, 0, 0]));
  rivets(1, C.lgray, [0, 0, 85]);
  L.line(16 * 0 + 5, 7, 10, 9, [0, 0, 85]);                                   // scratch
  cell(2, plate(C.lgray, C.white, C.gray, C.gray));
  rivets(2, C.white, C.gray);
  // chain mail: interlocking rings
  cell(3, (x, y) => {
    const fx = (x + (Math.floor(y / 4) % 2) * 2) % 4, fy = y % 4;
    if (fy === 3 || fx === 3) return [0, 0, 85];
    if (fx === 0 && fy === 0) return C.white;
    return (fx + fy) % 2 ? C.lgray : C.gray;
  });
  // engraved gold
  cell(4, (x, y) => {
    if (y === 0 || x === 0) return C.yellow;
    if (y === 15 || x === 15) return C.brown;
    if ((x + y) % 6 === 0) return C.orange;
    return rnd() < 0.1 ? C.yellow : C.yellowf;
  });
  // cape: red cloth with vertical folds and a golden trim at the bottom
  cell(5, (x, y) => {
    if (y >= 13) return y === 13 ? C.dbrown : (x % 3 ? C.yellowf : C.orange);
    const p = x % 5;
    return p === 0 ? [85, 0, 0] : p === 1 ? C.red : rnd() < 0.05 ? [85, 0, 0] : C.dred;
  });
  // shield: wooden boards with an iron rim and a golden chevron
  cell(6, (x, y) => {
    if (x < 2 || y < 2 || x > 13 || y > 13) return (x + y) % 5 ? C.gray : C.lgray;
    const v = Math.abs(x - 7.5);
    if (y - 4 >= v * 0.9 - 0.5 && y - 4 <= v * 0.9 + 2.5) return C.yellowf;
    if (x % 4 === 1) return C.dbrown;
    return rnd() < 0.15 ? C.olive : C.brown;
  });
  // bone: cream with cracks
  cell(7, (x, y) => (rnd() < 0.1 ? [170, 170, 85] : y > 12 ? [170, 170, 85] : [255, 255, 170]));
  L.line(16 * 6 + 4, 3, 16 * 6 + 7, 8, [85, 85, 0]); L.line(16 * 6 + 7, 8, 16 * 6 + 6, 12, [85, 85, 0]);
  // sword blade: shiny steel with a central fuller
  cell(8, (x, y) => (y === 7 || y === 8 ? C.lgray : y < 2 || y > 13 ? C.gray : y < 7 ? C.white : C.lblue));
  // stitched leather
  cell(9, (x, y) => ((y === 3 || y === 12) && x % 3 === 0 ? C.yellow : y < 2 || y > 13 ? C.dbrown : rnd() < 0.12 ? C.dbrown : C.brown));
  // breastplate: light steel with a golden cross
  cell(10, plate(C.lgray, C.white, C.gray, C.gray));
  const o = 9 * 16;
  L.rect(o + 7, 3, 2, 10, C.yellowf); L.rect(o + 4, 5, 8, 2, C.yellowf);
  L.rect(o + 9, 4, 1, 9, C.orange); L.rect(o + 5, 7, 7, 1, C.orange);
  L.save(path.join(EX, '05_dungeon', 'knight.png'));
}

// ---------- Bounce: a bold letter font with a gradient and a shadow (sheet of 16 x 6 letters of 8x12) ----------
function bounceFont() {
  require('../../src/font.js');
  const T = globalThis.R64.FONT.table;
  const L = new Canvas(16 * 8, 6 * 12);
  const gradient = [C.yellow, C.yellow, C.yellowf, C.yellowf, C.orange, C.orange, [255, 85, 0], [255, 85, 0], C.red, C.red];
  for (let code = 32; code < 128; code++) {
    const bits = T[code] < 0 ? 0 : T[code], i = code - 32, ox = (i % 16) * 8, oy = Math.floor(i / 16) * 12;
    const on = (r, k) => (bits >> ((4 - r) * 3)) & (4 >> k);
    for (let r = 0; r < 5; r++) for (let k = 0; k < 3; k++) if (on(r, k)) L.rect(ox + k * 2 + 1, oy + r * 2 + 1, 2, 2, C.dbrown);   // shadow
    for (let r = 0; r < 5; r++) for (let k = 0; k < 3; k++) if (on(r, k)) {
      L.set(ox + k * 2, oy + r * 2, gradient[r * 2]); L.set(ox + k * 2 + 1, oy + r * 2, gradient[r * 2]);
      L.set(ox + k * 2, oy + r * 2 + 1, gradient[r * 2 + 1]); L.set(ox + k * 2 + 1, oy + r * 2 + 1, gradient[r * 2 + 1]);
    }
  }
  L.save(path.join(EX, '06_bounce', 'letters.png'));
}

// ---------- 09_fortress: atlas of 64x64 cells (4 columns x 3 rows) for tools/map.js: 8 textures and a glow ----------
// stone, brick, tile, wood, moss, metal, *lava, rune, glow (the names go in "textures" of the .map).
// 64 pixels per cell and faces at scale 0.5 in the .map: 64 texels per meter.
function fortress() {
  const S = 64;
  const L = new Canvas(S * 4, S * 3);   // 4 x 3 cells: the last row only has the glow
  seed = 29;
  const cell = (n) => [(n % 4) * S, Math.floor(n / 4) * S];
  const shade = (c, k) => c.map(v => Math.max(0, Math.min(255, Math.round(v * k))));
  const grain = (c, a) => shade(c, 1 + (rnd() - 0.5) * a);   // per-pixel variation
  // a block with bevel: light top/left edge, dark bottom/right edge, grain inside
  const block = (x0, y0, x1, y1, base, a, spots) => {
    for (let y = y0 + 1; y < y1; y++) for (let x = x0 + 1; x < x1; x++) {
      let c;
      if (y === y0 + 1 || x === x0 + 1) c = shade(base, 1.35);
      else if (y === y0 + 2 || x === x0 + 2) c = shade(base, 1.15);
      else if (y === y1 - 1 || x === x1 - 1) c = shade(base, 0.6);
      else c = rnd() < spots ? shade(base, 0.7) : grain(base, a);
      L.set(x, y, c);
    }
  };
  const mortar = (o, p, c) => { for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) L.set(o + x, p + y, grain(c, 0.3)); };
  // 0 stone: large irregular blocks, light colored (the baked lighting darkens them)
  {
    const [o, p] = cell(0);
    mortar(o, p, [80, 80, 78]);
    const rows = [0, 20, 42, 64];
    for (let f = 0; f < 3; f++) {
      const cuts = f === 1 ? [0, 24, 52, 64] : f === 0 ? [0, 36, 64] : [0, 14, 44, 64];
      for (let k = 0; k + 1 < cuts.length; k++) {
        const base = rnd() < 0.5 ? [165, 165, 160] : [168, 162, 120];
        block(o + cuts[k], p + rows[f], o + cuts[k + 1], p + rows[f + 1], base, 0.22, 0.06);
      }
    }
    // a few cracks
    for (let i = 0; i < 3; i++) {
      let x = o + 6 + rnd() * 52, y = p + 6 + rnd() * 52;
      for (let j = 0; j < 9; j++) { L.set(x, y, [70, 70, 68]); x += rnd() < 0.5 ? 1 : 0; y += 1; }
    }
  }
  // 1 brick: 16 pixel courses with a joint
  {
    const [o, p] = cell(1);
    mortar(o, p, [90, 84, 80]);
    for (let f = 0; f < 4; f++) for (let k = -1; k < 2; k++) {
      const x0 = o + k * 32 + (f % 2 ? 16 : 0), y0 = p + f * 16;
      const base = rnd() < 0.3 ? [168, 88, 30] : [165, 82, 78];
      for (let y = y0 + 1; y < y0 + 16; y++) for (let x = Math.max(o, x0 + 1); x < Math.min(o + S, x0 + 31); x++) {
        const c = y <= y0 + 2 ? shade(base, 1.4) : y >= y0 + 14 ? shade(base, 0.55) : x === x0 + 30 ? shade(base, 0.7) : rnd() < 0.08 ? shade(base, 0.75) : grain(base, 0.25);
        L.set(x, y, c);
      }
    }
  }
  // 2 tile: four square slabs with a border
  {
    const [o, p] = cell(2);
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const base = (i + j) % 2 ? [168, 168, 165] : [170, 165, 120];
      block(o + i * 32 - 1, p + j * 32 - 1, o + i * 32 + 32, p + j * 32 + 32, base, 0.12, 0.04);
    }
    for (let i = 0; i < 60; i++) L.set(o + rnd() * S, p + rnd() * S, [95, 95, 90]);
  }
  // 3 wood: vertical planks with grain
  {
    const [o, p] = cell(3);
    for (let x = 0; x < S; x += 16) {
      const base = shade([165, 90, 30], 0.9 + rnd() * 0.2), ph = rnd() * 6;
      for (let y = 0; y < S; y++) for (let i = 0; i < 16; i++) {
        const v = Math.sin((i + Math.sin(y * 0.15 + ph) * 2.5) * 1.3);
        let c = shade(base, 1 + v * 0.12 + (rnd() - 0.5) * 0.1);
        if (i === 0) c = [70, 25, 5]; else if (i === 1) c = shade(base, 1.25); else if (i === 15) c = shade(base, 0.7);
        L.set(o + x + i, p + y, c);
      }
      L.set(o + x + 3, p + 4, [70, 25, 5]); L.set(o + x + 12, p + 4, [70, 25, 5]);
      L.set(o + x + 3, p + 59, [70, 25, 5]); L.set(o + x + 12, p + 59, [70, 25, 5]);
    }
    for (const [x, y] of [[6, 12], [24, 44], [54, 26]]) { L.circle(o + x, p + y, 2, [90, 35, 5]); L.set(o + x, p + y, [60, 20, 0]); }
  }
  // 4 moss: dark stone with moss hanging from the top
  {
    const [o, p] = cell(4);
    mortar(o, p, [70, 72, 70]);
    for (let f = 0; f < 4; f++) for (let k = -1; k < 2; k++) {
      const x0 = o + k * 32 + (f % 2 ? 16 : 0), y0 = p + f * 16;
      block(Math.max(o - 1, x0), y0, Math.min(o + S, x0 + 32), y0 + 16, [150, 155, 150], 0.25, 0.1);
    }
    for (let i = 0; i < 700; i++) {
      const x = o + rnd() * S, y = p + Math.pow(rnd(), 1.8) * S;
      L.set(x, y, grain(rnd() < 0.5 ? [30, 150, 20] : [90, 165, 30], 0.4));
    }
  }
  // 5 metal: plate with rivets
  {
    const [o, p] = cell(5);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) L.set(o + x, p + y, shade([85, 165, 165], 0.95 + 0.08 * Math.sin(x * 0.7 + y * 0.05) + (rnd() - 0.5) * 0.08));
    L.rect(o, p, S, 2, [170, 250, 250]); L.rect(o, p, 2, S, [170, 250, 250]);
    L.rect(o, p + 62, S, 2, [0, 80, 85]); L.rect(o + 62, p, 2, S, [0, 80, 85]);
    L.rect(o, p + 30, S, 2, [0, 80, 85]); L.rect(o, p + 32, S, 1, [150, 230, 230]);
    for (const y of [8, 22, 40, 54]) for (const x of [8, 55]) {
      L.circle(o + x, p + y, 2, [60, 130, 135]); L.set(o + x - 1, p + y - 1, [255, 255, 255]); L.set(o + x, p + y - 1, [210, 255, 255]);
      L.set(o + x + 1, p + y + 2, [0, 70, 75]); L.set(o + x + 2, p + y + 1, [0, 70, 75]);
    }
    for (let i = 0; i < 40; i++) { const x = o + rnd() * S, y = p + rnd() * S; L.line(x, y, x + 3, y, [60, 130, 135]); }
  }
  // 6 lava: glows by itself (in the map it starts with *)
  {
    const [o, p] = cell(6);
    const k = 2 * Math.PI / S;   // periodic, so it repeats without seams
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const v = Math.sin(x * k * 2 + Math.sin(y * k * 2) * 2) + Math.sin(y * k * 3 + Math.sin(x * k * 2) * 2);
      const c = v > 1.2 ? [255, 250, 140] : v > 0.7 ? [255, 210, 40] : v > 0.1 ? [255, 150, 0] : v > -0.6 ? [240, 80, 0] : v > -1.2 ? [190, 30, 0] : [130, 10, 0];
      L.set(o + x, p + y, grain(c, 0.08));
    }
  }
  // 7 rune: stone with a glowing carved symbol
  {
    const [o, p] = cell(7);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) L.set(o + x, p + y, rnd() < 0.12 ? [40, 40, 90] : grain([85, 85, 165], 0.25));
    const lines = [[32, 8, 32, 56], [32, 16, 16, 32], [32, 16, 48, 32], [16, 32, 32, 48], [48, 32, 32, 48]];
    for (const [x0, y0, x1, y1] of lines) for (let d = -2; d <= 2; d++) {   // soft glow around the carving
      const c = Math.abs(d) === 2 ? [40, 110, 200] : Math.abs(d) === 1 ? [60, 190, 255] : [200, 245, 255];
      L.line(o + x0 + d, p + y0, o + x1 + d, p + y1, c);
    }
    for (const [x0, y0, x1, y1] of lines) L.line(o + x0, p + y0, o + x1, p + y1, [200, 245, 255]);
  }
  // 8 glow: white radial gradient with alpha, for the light halos (tools/map.js tints it with each light color)
  {
    const [o, p] = cell(8);
    const h = S / 2;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const r = Math.hypot(x - h + 0.5, y - h + 0.5) / h;
      if (r >= 1) continue;
      const k = Math.pow(1 - r, 1.6);
      const i = ((p + y) * L.w + o + x) * 4;
      L.d[i] = 255; L.d[i + 1] = 255; L.d[i + 2] = Math.round(200 + 55 * k); L.d[i + 3] = Math.round(255 * k);
    }
  }
  L.save(path.join(EX, '09_fortress', 'textures.png'));
}

// ---------- 12_smooth: glazes for the clay pieces, wood and floor tiles (3 x 2 cells of 64x64, all tileable) ----------
function clay() {
  const S = 64;
  const L = new Canvas(S * 3, S * 2);
  seed = 12;
  const shade = (c, k) => c.map(v => Math.max(0, Math.min(255, Math.round(v * k))));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  // put in cell n, wrapping around so that every texture repeats without seams
  const put = (n, x, y, c) => L.set((n % 3) * S + (((Math.round(x) % S) + S) % S), Math.floor(n / 3) * S + (((Math.round(y) % S) + S) % S), c);
  const fill = (n, f) => { for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) put(n, x, y, f(x, y)); };
  // a wandering line (cracks, wood grain), drawn with wrapping
  const crack = (n, x, y, steps, c, turn) => {
    let a = rnd() * Math.PI * 2;
    for (let i = 0; i < steps; i++) { a += (rnd() - 0.5) * turn; x += Math.cos(a); y += Math.sin(a); put(n, x, y, c); }
  };

  // 0 terracotta: clay grain with the rings left by the potter's fingers (horizontal, v runs up the piece)
  const terra = [204, 110, 60];
  fill(0, (x, y) => {
    const ring = Math.sin(y / S * Math.PI * 2 * 8) * 0.06 + Math.sin(y / S * Math.PI * 2 * 3) * 0.04;
    return shade(terra, 1 + ring + (rnd() - 0.5) * 0.1);
  });
  for (let i = 0; i < 40; i++) put(0, rnd() * S, rnd() * S, shade(terra, 0.75));
  // 1 celadon: pale jade with a fine crackle in the glaze
  const jade = [150, 200, 172];
  fill(1, (x, y) => shade(jade, 1 + Math.sin((x + y) / S * Math.PI * 2) * 0.04 + (rnd() - 0.5) * 0.05));
  for (let i = 0; i < 14; i++) crack(1, rnd() * S, rnd() * S, 30 + rnd() * 40, shade(jade, 0.68), 1.2);
  // 2 cobalt: blue and white porcelain, a band of waves between two lines
  const white = [236, 238, 244], blue = [40, 72, 176];
  fill(2, (x, y) => {
    const w = 32 + Math.sin(x / S * Math.PI * 2 * 2) * 7;            // the wave
    const band = y === 14 || y === 15 || y === 48 || y === 49 || Math.abs(y - w) < 2.6 || Math.abs(y - w - 8) < 0.8;
    const dot = (y < 10 || y > 54) && ((x % 16) - 8) ** 2 + ((y % 64 < 10 ? y : y - 59) - 5) ** 2 < 6;
    return band || dot ? shade(blue, 1 + (rnd() - 0.5) * 0.12) : shade(white, 1 - rnd() * 0.04);
  });
  // 3 gold: hammered metal, a field of shallow dents
  const gold = [242, 190, 80];
  fill(3, () => shade(gold, 0.92 + (rnd() - 0.5) * 0.05));
  for (let i = 0; i < 26; i++) {
    const cx = rnd() * S, cy = rnd() * S, r = 4 + rnd() * 4;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const d = Math.hypot(x, y) / r;
      if (d < 1) put(3, cx + x, cy + y, shade(gold, 0.86 + 0.34 * (1 - d) * (x - y < 0 ? 1 : 0.4)));
    }
  }
  // 4 wood for the turntable: grain that runs along u
  const wood = [120, 88, 62];
  fill(4, (x, y) => shade(wood, 1 + Math.sin(y / S * Math.PI * 2 * 5 + Math.sin(x / S * Math.PI * 2) * 1.5) * 0.12 + (rnd() - 0.5) * 0.08));
  for (let i = 0; i < 10; i++) { const y = rnd() * S; for (let x = 0; x < S; x++) put(4, x, y + Math.sin(x / S * Math.PI * 2) * 2, shade(wood, 0.72)); }
  // 5 floor: dark slate tiles (2 x 2 per cell) with grout
  const slate = [46, 52, 70];
  fill(5, (x, y) => {
    const gx = x % 32, gy = y % 32;
    if (gx === 0 || gy === 0) return [30, 33, 44];
    const k = ((x >> 5) + (y >> 5)) % 2 ? 1.06 : 0.96;
    return shade(slate, k + (rnd() - 0.5) * 0.06 + (gx === 1 || gy === 1 ? 0.12 : 0));
  });
  L.save(path.join(EX, '12_smooth', 'clay.png'));
}

hero();
blocks();
textures();
monster();
weapon();
items();
bounceFont();
knight();
fortress();
clay();
