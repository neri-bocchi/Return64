#!/usr/bin/env node
// Return64 - converts a 3D .glb model (binary glTF) into a mesh for glMkMesh, as Lua text.
//
// The simplest option is not to use this tool: the .glb files in the game's folder go into the cartridge
// on their own (with their texture) and glModel("name") builds them. This one is for putting a model inside the Lua code.
//
// Usage: node tools/glb2r64.js model.glb [--height 1.9] [--name MESH] [--rotate degrees] [--frames N] [--assign] [-o output.lua]
//   --frames N  bakes the first morph target animation (blend shapes) into N meshes, one per frame,
//               spread along the cycle (the in-between frames are interpolated)
//   --assign writes "NAME = {...}" without local, to put the data at the end of the game
//   with a "local NAME" declared at the top.
//
// Takes all the meshes of the model with their transforms, gives each triangle the color of the
// 64-color palette closest to its texture (or its material color), stands it with its feet on
// y = 0, centered in x/z and with the requested height. The output is a Lua block to paste into the game:
// the mesh is compressed into a string (base64: 2 characters per coordinate, 2 or 3 per index and 1 per
// color) and a local function loadMesh() builds it with glMkMesh in init().
const fs = require('fs');
const path = require('path');
const { decodePNG } = require('../cli/png.js');
const R64 = require('../src/index.js');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const HEIGHT = parseFloat(opt('--height', '1.9'));
const NAME = opt('--name', 'MESH');
const ROT = parseFloat(opt('--rotate', '0')) * Math.PI / 180;
const FRAMES = Math.max(1, parseInt(opt('--frames', '1'), 10));
const OUTPUT = opt('-o', null);
const ASSIGN = args.includes('--assign'); if (ASSIGN) args.splice(args.indexOf('--assign'), 1);
const file = args[0];
if (!file) { console.error('Usage: node tools/glb2r64.js model.glb [--height 1.9] [--name MESH] [--rotate degrees] [--frames N] [--assign] [-o output.lua]'); process.exit(1); }

// ---------- GLB ----------
const buf = fs.readFileSync(file);
if (buf.readUInt32LE(0) !== 0x46546C67) throw new Error('not a .glb file');
let off = 12, gltf = null, bin = null;
while (off < buf.length) {
  const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + len);
  if (type === 0x4E4F534A) gltf = JSON.parse(data.toString('utf8'));
  else if (type === 0x004E4942) bin = data;
  off += 8 + len;
}
const view = (i) => { const v = gltf.bufferViews[i]; return { b: bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength), stride: v.byteStride || 0 }; };
const COMP = { 5120: [1, 'getInt8'], 5121: [1, 'getUint8'], 5122: [2, 'getInt16'], 5123: [2, 'getUint16'], 5125: [4, 'getUint32'], 5126: [4, 'getFloat32'] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function read(i) {
  const a = gltf.accessors[i], { b, stride } = view(a.bufferView);
  const [csize, fn] = COMP[a.componentType], n = NCOMP[a.type], step = stride || csize * n;
  const dv = new DataView(b.buffer, b.byteOffset + (a.byteOffset || 0));
  const out = [];
  for (let k = 0; k < a.count; k++) {
    const e = [];
    for (let j = 0; j < n; j++) e.push(dv[fn](k * step + j * csize, true));
    out.push(n === 1 ? e[0] : e);
  }
  return out;
}

// texture images (embedded PNG only)
const images = (gltf.images || []).map((im) => {
  if (im.bufferView == null || (im.mimeType && im.mimeType !== 'image/png')) return null;
  try { return decodePNG(Buffer.from(view(im.bufferView).b)); } catch (e) { return null; }
});
function colorMaterial(mi, uv) {
  const m = gltf.materials && gltf.materials[mi];
  const pbr = (m && m.pbrMetallicRoughness) || {};
  const f = pbr.baseColorFactor || [1, 1, 1, 1];
  let rgb = [255, 255, 255];
  if (pbr.baseColorTexture && uv) {
    const tex = gltf.textures[pbr.baseColorTexture.index], img = images[tex.source];
    if (img) {
      const u = uv[0] - Math.floor(uv[0]), v = uv[1] - Math.floor(uv[1]);
      const x = Math.min(img.w - 1, Math.floor(u * img.w)), y = Math.min(img.h - 1, Math.floor(v * img.h));
      const o = (y * img.w + x) * 4;
      rgb = [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]];
    }
  }
  // the material color is in linear space and the texture in sRGB: they are mixed in linear
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const srgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  return rgb.map((c, k) => Math.round(255 * srgb(Math.min(1, lin(c / 255) * f[k]))));
}

// ---------- matrices ----------
const ident = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {   // column-major, like glTF
  const r = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
  return r;
}
function local(n) {
  if (n.matrix) return n.matrix.slice();
  const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], [tx, ty, tz] = n.translation || [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
const apply = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];

// ---------- morph target weights in each frame ----------
// returns, for node i, a list of FRAMES lists of weights (or null if there is no animation)
function animatedWeights(i, n) {
  for (const an of gltf.animations || []) {
    const ch = an.channels.find((c) => c.target.node === i && c.target.path === 'weights');
    if (!ch) continue;
    const sm = an.samplers[ch.sampler], times = read(sm.input), out = read(sm.output);
    const t0 = times[0], dur = times[times.length - 1] - t0;
    const weightsAt = (k) => out.slice(k * n, k * n + n);
    const frames = [];
    for (let f = 0; f < FRAMES; f++) {
      const t = t0 + dur * f / FRAMES;
      let k = 0;
      while (k < times.length - 2 && times[k + 1] <= t) k++;
      const a = (t - times[k]) / ((times[k + 1] - times[k]) || 1);
      const p0 = weightsAt(k), p1 = weightsAt(Math.min(k + 1, times.length - 1));
      frames.push(sm.interpolation === 'STEP' ? p0 : p0.map((v, j) => v + (p1[j] - v) * a));
    }
    return frames;
  }
  return null;
}

// ---------- walk the scene ----------
// each vertex stores its position in each frame: [[x,y,z] frame 1, [x,y,z] frame 2, ...]
const verts = [], tris = [];   // tris: [i1, i2, i3, rgb]
const vkey = new Map();
let animated = false;
function vertex(p) {
  const k = p.map((q) => q.map((v) => v.toFixed(5)).join(',')).join(';');
  if (!vkey.has(k)) { vkey.set(k, verts.length); verts.push(p); }
  return vkey.get(k);
}
function node(i, parent) {
  const n = gltf.nodes[i], m = mul(parent, local(n));
  if (n.skin != null) throw new Error(`node "${n.name || i}" uses a skeleton (skin): not supported yet, only morph targets`);
  if (n.mesh != null) for (const pr of gltf.meshes[n.mesh].primitives) {
    if (pr.mode != null && pr.mode !== 4) continue;   // triangles only
    const base = read(pr.attributes.POSITION);
    const deltas = (pr.targets || []).map((t) => (t.POSITION != null ? read(t.POSITION) : null));
    const fixed = n.weights || gltf.meshes[n.mesh].weights || deltas.map(() => 0);
    const anim = deltas.length ? animatedWeights(i, deltas.length) : null;
    if (anim) animated = true;
    const frames = anim || Array.from({ length: FRAMES }, () => fixed);
    const pos = base.map((p, v) => frames.map((w) => {
      const q = p.slice();
      w.forEach((wk, k) => { if (wk && deltas[k]) for (let j = 0; j < 3; j++) q[j] += wk * deltas[k][v][j]; });
      const r = apply(m, q);
      r[0] = -r[0];   // glTF is right-handed and the console is left-handed (same as glModel)
      return r;
    }));
    const uv = pr.attributes.TEXCOORD_0 != null ? read(pr.attributes.TEXCOORD_0) : null;
    const idx = pr.indices != null ? read(pr.indices) : pos.map((_, k) => k);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const center = uv ? [(uv[a][0] + uv[b][0] + uv[c][0]) / 3, (uv[a][1] + uv[b][1] + uv[c][1]) / 3] : null;
      const ia = vertex(pos[a]), ib = vertex(pos[b]), ic = vertex(pos[c]);
      if (ia === ib || ib === ic || ia === ic) continue;   // degenerate triangle
      tris.push([ia, ic, ib, colorMaterial(pr.material, center)]);   // flipping x reverses the order
    }
  }
  for (const h of n.children || []) node(h, m);
}
const scene = gltf.scenes[gltf.scene || 0];
for (const n of scene.nodes) node(n, ident());
if (tris.length > 20000) throw new Error(`${tris.length} triangles: glMkMesh accepts up to 20000`);
if (FRAMES > 1 && !animated) throw new Error('--frames: the model has no morph target animation');

// ---------- normalize: feet on y = 0, centered, requested height, optional rotation ----------
// (with all frames together, so the model does not jump from one frame to the next)
const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
for (const pv of verts) for (const p of pv) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
const scale = HEIGHT / (max[1] - min[1]);
const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
const cg = Math.cos(ROT), sg = Math.sin(ROT);
const final = verts.map((pv) => pv.map(([x, y, z]) => {
  x = (x - cx) * scale; z = (z - cz) * scale;
  return [x * cg + z * sg, (y - min[1]) * scale, -x * sg + z * cg];
}));
const fmin = [Infinity, Infinity, Infinity], fmax = [-Infinity, -Infinity, -Infinity];
for (const pv of final) for (const p of pv) for (let k = 0; k < 3; k++) { fmin[k] = Math.min(fmin[k], p[k]); fmax[k] = Math.max(fmax[k], p[k]); }

// ---------- colors: the closest one in the palette (the same quantization as images) ----------
const rgba = new Uint8Array(tris.length * 4);
tris.forEach((t, i) => { rgba.set([t[3][0], t[3][1], t[3][2], 255], i * 4); });
const cols = R64.quantizeRGBA(tris.length, 1, rgba);

// ---------- compressed text ----------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const num = (v, k) => { let s = ''; for (let i = 0; i < k; i++) { s = B64[v & 63] + s; v >>= 6; } return s; };
const ki = verts.length > 4096 ? 3 : 2;
let s = '';
for (let f = 0; f < FRAMES; f++) for (const pv of final) for (let k = 0; k < 3; k++) s += num(Math.round((pv[f][k] - fmin[k]) / ((fmax[k] - fmin[k]) || 1) * 4095), 2);
tris.forEach((t, i) => { s += num(t[0], ki) + num(t[1], ki) + num(t[2], ki) + B64[cols[i] & 63]; });
const lines = s.match(/.{1,100}/g).join('\n');

const r = (v) => +v.toFixed(4);
const lua = `-- ${NAME}: ${path.basename(file)} converted with tools/glb2r64.js
-- ${tris.length} triangles, ${verts.length} vertices, height ${HEIGHT}${FRAMES > 1 ? `, ${FRAMES} animation frames` : ''}.
-- loadMesh(${NAME}) in init() returns ${FRAMES > 1 ? 'a list with the glMesh id of each frame' : 'the id for glMesh'}.
${ASSIGN ? '' : 'local '}${NAME} = {
  vertices = ${verts.length}, triangles = ${tris.length}, index = ${ki}, frames = ${FRAMES},
  min = {${r(fmin[0])}, ${r(fmin[1])}, ${r(fmin[2])}}, size = {${r(fmax[0] - fmin[0])}, ${r(fmax[1] - fmin[1])}, ${r(fmax[2] - fmin[2])}},
  data = [[
${lines}
]],
}
`;
if (OUTPUT) { fs.writeFileSync(OUTPUT, lua); console.log(`OK  ${OUTPUT}  ${tris.length} triangles, ${verts.length} vertices, ${FRAMES} frame(s), ${lua.length} bytes`); }
else process.stdout.write(lua);
