// Return64 - 3D .glb models (binary glTF) in cartridges.
//
// When the cartridge is built, each game/*.glb is converted into a compact mesh (R64.convertGLB) and its
// texture, if it has one, into a 64-color palette image with the same name as the model. In the game,
// glModel("name", {height=, scale=, rotate=}) builds the mesh (or one per frame if the model is animated)
// and glMesh draws it with its texture.
//
// glTF is right-handed and the console is left-handed: x is flipped (the front of the model, +Z in glTF,
// keeps facing forward, +z) and the vertex order of each triangle is reversed.
//
// What is taken from the .glb:
//  - all meshes of the scene with their transforms (no skeletons)
//  - the color of each material (baseColorFactor) and its color texture (PNG or baseline JPEG)
//  - the first morph target animation, baked into R64.MODEL_FRAMES frames
//
// The textures of all materials go into a single image (atlas) of up to 256x256: each material
// takes a square cell, and if there are untextured triangles, one cell with the 64 colors.
//
// Format in the cartridge (after the images, only if there are models):
//  u16 #models { str name, u8 flags (1 = UV), str image ("" if none), u16 frames,
//                u32 vertices, u32 triangles, f32 min[3], f32 size[3],
//                u16 positions[frames * vertices * 3]   (0..65535 inside the box min..min+size)
//                indices[triangles * 3]                  (u16 if there are up to 65536 vertices, otherwise u32)
//                u8 colors[triangles]
//                u16 uv[triangles * 6]                   (only with flags & 1; 0..65535 = 0..1) }
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});
  R64.MODEL_MAX = 64;           // models per cartridge
  R64.MODEL_FRAMES = 16;        // frames an animation is baked into
  R64.MODEL_MAX_FRAMES = 64;
  R64.MODEL_MAX_TRIS = 20000;   // like glMkMesh
  const ATLAS_MAX = 256, SLOT_MAX = 128;

  // ---------------------------------------------------------------- GLB
  function parseGLB(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || dv.getUint32(0, true) !== 0x46546C67) throw new Error('not a .glb file');
    let off = 12, gltf = null, bin = null;
    while (off + 8 <= bytes.length) {
      const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
      const data = bytes.subarray(off + 8, off + 8 + len);
      if (type === 0x4E4F534A) gltf = JSON.parse(new TextDecoder().decode(data));
      else if (type === 0x004E4942) bin = data;
      off += 8 + len;
    }
    if (!gltf) throw new Error('the .glb has no JSON');
    return { gltf, bin: bin || new Uint8Array(0) };
  }

  function view(g, i) {
    const v = g.gltf.bufferViews[i];
    if (!v || (v.buffer || 0) !== 0) throw new Error('invalid bufferView');
    const o = v.byteOffset || 0;
    if (o + v.byteLength > g.bin.length) throw new Error('bufferView outside the file');
    return { b: g.bin.subarray(o, o + v.byteLength), stride: v.byteStride || 0 };
  }
  const COMP = { 5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255], 5122: [2, 'getInt16', 32767], 5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32', 0], 5126: [4, 'getFloat32', 0] };
  const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  // returns a flat array of a.count * n numbers
  function read(g, i) {
    const a = g.gltf.accessors[i];
    if (!a) throw new Error('invalid accessor');
    if (a.sparse) throw new Error('"sparse" accessor: not supported');
    const ct = COMP[a.componentType], n = NCOMP[a.type];
    if (!ct || !n) throw new Error('unsupported accessor type');
    const out = new Float64Array(a.count * n);
    if (a.bufferView == null) return out;
    const { b, stride } = view(g, a.bufferView);
    const [csize, fn, max] = ct, step = stride || csize * n, base = a.byteOffset || 0;
    if (a.count && base + (a.count - 1) * step + n * csize > b.length) throw new Error('accessor outside its bufferView');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const norm = a.normalized && max;
    for (let k = 0; k < a.count; k++) for (let j = 0; j < n; j++) {
      let v = dv[fn](base + k * step + j * csize, true);
      if (norm) v = Math.max(v / max, -1);
      out[k * n + j] = v;
    }
    return out;
  }

  // images that are needed (color textures of the materials): [{index, mime, bytes}]
  R64.glbImages = function (bytes) {
    const g = parseGLB(bytes), used = new Set();
    for (const m of g.gltf.materials || []) {
      const t = m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorTexture;
      const tx = t && g.gltf.textures && g.gltf.textures[t.index];
      if (tx && tx.source != null) used.add(tx.source);
    }
    const out = [];
    for (const i of [...used].sort((a, b) => a - b)) {
      const im = g.gltf.images && g.gltf.images[i];
      if (!im || im.bufferView == null) continue;
      try { out.push({ index: i, mime: im.mimeType || '', bytes: view(g, im.bufferView).b }); } catch (e) { /* no data */ }
    }
    return out;
  };

  // ---------------------------------------------------------------- matrices (column-major, like glTF)
  const ident = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function mul(a, b) {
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

  // ---------------------------------------------------------------- colors
  const lin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const srgb = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  // texture color (sRGB 0..255) times the material factor (linear) -> sRGB 0..255
  const tint = (c, f) => Math.round(255 * srgb(Math.min(1, lin(c / 255) * f)));
  const pal = (r, g, b) => (Math.round(r / 85) << 4) | (Math.round(g / 85) << 2) | Math.round(b / 85);

  // ---------------------------------------------------------------- conversion
  // decoded: array indexed by glTF image index with {w, h, rgba} (or null if it could not be read)
  // Returns {model, texture, warnings}: texture is an image {name, w, h, px} or null.
  R64.convertGLB = function (bytes, name, decoded) {
    const g = parseGLB(bytes), G = g.gltf, warnings = [];
    decoded = decoded || [];
    // animation: the first one that moves morph target weights
    let anim = null;
    for (const an of G.animations || []) if (an.channels.some(c => c.target && c.target.path === 'weights')) { anim = an; break; }
    const F = anim ? R64.MODEL_FRAMES : 1;

    function weights(node, n, fixed) {
      const ch = anim && anim.channels.find(c => c.target.node === node && c.target.path === 'weights');
      if (!ch) return Array.from({ length: F }, () => fixed);
      const sm = anim.samplers[ch.sampler], times = read(g, sm.input), out = read(g, sm.output);
      const cub = sm.interpolation === 'CUBICSPLINE';
      const value = (k, j) => out[cub ? (k * 3 + 1) * n + j : k * n + j];
      const t0 = times[0], dur = times[times.length - 1] - t0, res = [];
      for (let f = 0; f < F; f++) {
        const t = t0 + dur * f / F;
        let k = 0;
        while (k < times.length - 2 && times[k + 1] <= t) k++;
        const k1 = Math.min(k + 1, times.length - 1);
        const a = sm.interpolation === 'STEP' ? 0 : Math.max(0, Math.min(1, (t - times[k]) / ((times[k1] - times[k]) || 1)));
        const w = [];
        for (let j = 0; j < n; j++) w.push(value(k, j) + (value(k1, j) - value(k, j)) * a);
        res.push(w);
      }
      return res;
    }

    // materials: flat color and texture cell
    const mats = (G.materials || []).map((m) => {
      const pbr = m.pbrMetallicRoughness || {};
      const f = pbr.baseColorFactor || [1, 1, 1, 1];
      let img = null, tc = 0;
      if (pbr.baseColorTexture) {
        const tx = G.textures && G.textures[pbr.baseColorTexture.index];
        const d = tx && tx.source != null ? decoded[tx.source] : null;
        if (d) { img = d; tc = pbr.baseColorTexture.texCoord || 0; }
        else if (tx) warnings.push(`the texture of material "${m.name || '?'}" could not be read (its color is used)`);
      }
      const mode = m.alphaMode || 'OPAQUE', cutoff = mode === 'OPAQUE' ? -1 : mode === 'MASK' ? (m.alphaCutoff != null ? m.alphaCutoff : 0.5) : 0.5;
      return { f, img, tc, cutoff, slot: -1 };
    });
    const flatColor = (mi, uv) => {
      const m = mats[mi];
      let rgb = [255, 255, 255];
      if (m && m.img && uv) {
        const { w, h, rgba } = m.img;
        const u = uv[0] - Math.floor(uv[0]), v = uv[1] - Math.floor(uv[1]);
        const o = (Math.min(h - 1, Math.floor(v * h)) * w + Math.min(w - 1, Math.floor(u * w))) * 4;
        rgb = [rgba[o], rgba[o + 1], rgba[o + 2]];
      }
      const f = m ? m.f : [1, 1, 1, 1];
      return pal(tint(rgb[0], f[0]), tint(rgb[1], f[1]), tint(rgb[2], f[2]));
    };

    // walk the scene
    const verts = [], vkey = new Map(), tris = [];   // tris: {i:[a,b,c], col, mat, uv:[6] or null}
    function vertex(pv) {
      let k = '';
      for (const p of pv) k += Math.round(p[0] * 1e5) + ',' + Math.round(p[1] * 1e5) + ',' + Math.round(p[2] * 1e5) + ';';
      let i = vkey.get(k);
      if (i === undefined) { i = verts.length; vkey.set(k, i); verts.push(pv); }
      return i;
    }
    function node(i, parent, depth) {
      const n = G.nodes[i];
      if (!n || depth > 64) throw new Error('invalid scene');
      const m = mul(parent, local(n));
      if (n.mesh != null) {
        if (n.skin != null) throw new Error(`node "${n.name || i}" uses a skeleton (skin): not supported, only morph targets`);
        const mesh = G.meshes[n.mesh];
        for (const pr of mesh.primitives) {
          if (pr.mode != null && pr.mode !== 4) continue;   // triangles only
          const base = read(g, pr.attributes.POSITION), nv = base.length / 3;
          const deltas = (pr.targets || []).map(t => (t.POSITION != null ? read(g, t.POSITION) : null));
          const fixed = n.weights || mesh.weights || deltas.map(() => 0);
          const frames = deltas.length ? weights(i, deltas.length, fixed) : Array.from({ length: F }, () => fixed);
          const pos = new Array(nv);
          for (let v = 0; v < nv; v++) {
            pos[v] = frames.map((w) => {
              let x = base[v * 3], y = base[v * 3 + 1], z = base[v * 3 + 2];
              for (let k = 0; k < w.length; k++) if (w[k] && deltas[k]) { x += w[k] * deltas[k][v * 3]; y += w[k] * deltas[k][v * 3 + 1]; z += w[k] * deltas[k][v * 3 + 2]; }
              // glTF is right-handed (the front of the model faces +Z and its left is +X) and the console is
              // left-handed (+x is right): x is flipped, and the front keeps facing forward (+z)
              return [-(m[0] * x + m[4] * y + m[8] * z + m[12]), m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
            });
          }
          const mat = pr.material != null ? pr.material : -1, mt = mats[mat];
          const uvAcc = pr.attributes['TEXCOORD_' + (mt ? mt.tc : 0)];
          const uv = uvAcc != null ? read(g, uvAcc) : null;
          const hasTex = !!(mt && mt.img && uv);
          const idx = pr.indices != null ? read(g, pr.indices) : Float64Array.from({ length: nv }, (_, k) => k);
          for (let t = 0; t + 2 < idx.length; t += 3) {
            const a = idx[t], b = idx[t + 1], c = idx[t + 2];
            if (a >= nv || b >= nv || c >= nv) throw new Error('vertex index out of range');
            const ia = vertex(pos[a]), ib = vertex(pos[b]), ic = vertex(pos[c]);
            if (ia === ib || ib === ic || ia === ic) continue;   // degenerate
            // flipping x reverses the vertex order, so the faces keep facing outwards
            const tuv = uv ? [uv[a * 2], uv[a * 2 + 1], uv[c * 2], uv[c * 2 + 1], uv[b * 2], uv[b * 2 + 1]] : null;
            const center = tuv ? [(tuv[0] + tuv[2] + tuv[4]) / 3, (tuv[1] + tuv[3] + tuv[5]) / 3] : null;
            tris.push({ i: [ia, ic, ib], col: flatColor(mat, center), mat: hasTex ? mat : -1, uv: hasTex ? tuv : null });
          }
        }
      }
      for (const h of n.children || []) node(h, m, depth + 1);
    }
    const scene = (G.scenes || [])[G.scene || 0];
    if (!scene) throw new Error('the .glb has no scene');
    for (const n of scene.nodes || []) node(n, ident(), 0);
    if (!tris.length) throw new Error('the model has no triangles');
    if (tris.length > R64.MODEL_MAX_TRIS) throw new Error(`${tris.length} triangles: the maximum is ${R64.MODEL_MAX_TRIS} (simplify the model)`);

    // box of all frames
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const pv of verts) for (const p of pv) for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]].map(v => Math.fround(v));
    const fmin = min.map(v => Math.fround(v));
    const nv = verts.length, nt = tris.length;
    const posq = new Uint16Array(F * nv * 3);
    for (let f = 0; f < F; f++) for (let v = 0; v < nv; v++) for (let k = 0; k < 3; k++) {
      posq[(f * nv + v) * 3 + k] = size[k] > 0 ? Math.max(0, Math.min(65535, Math.round((verts[v][f][k] - fmin[k]) / size[k] * 65535))) : 0;
    }
    const idx = new Uint32Array(nt * 3), cols = new Uint8Array(nt);
    tris.forEach((t, k) => { idx.set(t.i, k * 3); cols[k] = t.col; });

    // texture atlas
    let texture = null, uvq = null;
    const used = [...new Set(tris.filter(t => t.mat >= 0).map(t => t.mat))].sort((a, b) => a - b);
    if (used.length) {
      const withPalette = tris.some(t => t.mat < 0);
      const n = used.length + (withPalette ? 1 : 0);
      let cx = 1; while (cx * cx < n) cx *= 2;
      let cy = cx; while (cy > 1 && (cy / 2) * cx >= n) cy /= 2;
      let largest = 8;
      for (const mi of used) largest = Math.max(largest, mats[mi].img.w, mats[mi].img.h);
      let S = 8; while (S < largest && S < SLOT_MAX && S * 2 * cx <= ATLAS_MAX) S *= 2;
      const W = cx * S, H = cy * S, px = new Uint8Array(W * H).fill(255);
      used.forEach((mi, k) => {
        const m = mats[mi], { w, h, rgba } = m.img, ox = (k % cx) * S, oy = Math.floor(k / cx) * S;
        m.slot = k;
        for (let y = 0; y < S; y++) {
          const y0 = Math.floor(y * h / S), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / S));
          for (let x = 0; x < S; x++) {
            const x0 = Math.floor(x * w / S), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / S));
            let r = 0, gg = 0, b = 0, a = 0, c = 0;
            for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
              const o = (yy * w + xx) * 4;
              r += rgba[o]; gg += rgba[o + 1]; b += rgba[o + 2]; a += rgba[o + 3]; c++;
            }
            const alpha = a / c / 255 * m.f[3];
            px[(oy + y) * W + ox + x] = m.cutoff >= 0 && alpha < m.cutoff ? 255
              : pal(tint(Math.round(r / c), m.f[0]), tint(Math.round(gg / c), m.f[1]), tint(Math.round(b / c), m.f[2]));
          }
        }
      });
      const ps = used.length, pox = (ps % cx) * S, poy = Math.floor(ps / cx) * S, q = S / 8;
      if (withPalette) for (let i = 0; i < 64; i++) for (let y = 0; y < q; y++) for (let x = 0; x < q; x++) px[(poy + (i >> 3) * q + y) * W + pox + (i & 7) * q + x] = i;
      texture = { name, w: W, h: H, px };
      uvq = new Uint16Array(nt * 6);
      const a16 = v => Math.max(0, Math.min(65535, Math.round(v * 65535)));
      tris.forEach((t, k) => {
        if (t.mat < 0) {   // flat color: the center of its square in the palette cell
          const u = (pox + ((t.col & 7) + 0.5) * q) / W, v = (poy + ((t.col >> 3) + 0.5) * q) / H;
          for (let j = 0; j < 3; j++) { uvq[k * 6 + j * 2] = a16(u); uvq[k * 6 + j * 2 + 1] = a16(v); }
          return;
        }
        const s = mats[t.mat].slot, ox = (s % cx) * S, oy = Math.floor(s / cx) * S, d = 0.5 / S;
        // the texture repeats: the triangle is moved to the first repetition and the excess is clamped
        const du = Math.floor(Math.min(t.uv[0], t.uv[2], t.uv[4])), dv = Math.floor(Math.min(t.uv[1], t.uv[3], t.uv[5]));
        for (let j = 0; j < 3; j++) {
          const u = Math.max(d, Math.min(1 - d, t.uv[j * 2] - du)), v = Math.max(d, Math.min(1 - d, t.uv[j * 2 + 1] - dv));
          uvq[k * 6 + j * 2] = a16((ox + u * S) / W);
          uvq[k * 6 + j * 2 + 1] = a16((oy + v * S) / H);
        }
      });
    }
    const model = { name, frames: F, nv, nt, min: fmin, size, pos: posq, idx, cols, uv: uvq, image: texture ? name : '' };
    R64.checkModel(model);
    return { model, texture, warnings };
  };

  R64.checkModel = function (m) {
    if (!/^[a-z0-9_]{1,32}$/.test(m.name)) throw new Error(`invalid model name: '${m.name}' (use a-z, 0-9 and _)`);
    if (!(m.frames >= 1 && m.frames <= R64.MODEL_MAX_FRAMES)) throw new Error(`model '${m.name}': invalid frame count`);
    if (!(m.nt >= 1 && m.nt <= R64.MODEL_MAX_TRIS)) throw new Error(`model '${m.name}': ${m.nt} triangles (maximum ${R64.MODEL_MAX_TRIS})`);
    if (!(m.nv >= 3) || m.pos.length !== m.frames * m.nv * 3 || m.idx.length !== m.nt * 3 || m.cols.length !== m.nt) throw new Error(`model '${m.name}' is corrupt`);
    if (m.uv && m.uv.length !== m.nt * 6) throw new Error(`model '${m.name}' is corrupt (uv)`);
    for (let i = 0; i < m.idx.length; i++) if (m.idx[i] >= m.nv) throw new Error(`model '${m.name}' is corrupt (indices)`);
    for (let i = 0; i < m.cols.length; i++) if (m.cols[i] > 63) throw new Error(`model '${m.name}' is corrupt (colors)`);
  };
  R64.checkModels = function (list, images) {
    if (list.length > R64.MODEL_MAX) throw new Error(`too many models (${list.length}, maximum ${R64.MODEL_MAX})`);
    const names = new Set();
    for (const m of list) {
      R64.checkModel(m);
      if (names.has(m.name)) throw new Error(`duplicate model: '${m.name}'`);
      names.add(m.name);
      if (m.image && images && !images.some(im => im.name === m.image)) throw new Error(`model '${m.name}' uses image '${m.image}', which is not in the cartridge`);
    }
  };

  // Model textures go with the other cartridge images (named after the model).
  // Returns the image list with the model textures added (textures: one image or null per model)
  R64.withModelImages = function (images, models, textures) {
    const out = images.slice();
    for (const t of textures || []) {
      if (!t) continue;
      if (out.some(im => im.name === t.name)) throw new Error(`the texture of model '${t.name}' clashes with an image of the same name (rename the .png or the .glb)`);
      out.push(t);
    }
    R64.checkModels(models, out);
    return out;
  };

  // ---------------------------------------------------------------- cartridge
  R64.writeModels = function (w, models) {
    w.u16(models.length);
    for (const m of models) {
      w.str(m.name); w.u8(m.uv ? 1 : 0); w.str(m.image || ''); w.u16(m.frames);
      w.u32(m.nv); w.u32(m.nt);
      for (let k = 0; k < 3; k++) w.f32(m.min[k]);
      for (let k = 0; k < 3; k++) w.f32(m.size[k]);
      for (let i = 0; i < m.pos.length; i++) w.u16(m.pos[i]);
      const short = m.nv <= 65536;
      for (let i = 0; i < m.idx.length; i++) short ? w.u16(m.idx[i]) : w.u32(m.idx[i]);
      w.bytes(m.cols);
      if (m.uv) for (let i = 0; i < m.uv.length; i++) w.u16(m.uv[i]);
    }
  };
  R64.readModels = function (r) {
    const n = r.u16(), list = [];
    if (n > R64.MODEL_MAX) throw new Error('corrupt ROM (too many models)');
    for (let i = 0; i < n; i++) {
      const name = r.str(), flags = r.u8(), image = r.str(), frames = r.u16(), nv = r.u32(), nt = r.u32();
      if (frames < 1 || frames > R64.MODEL_MAX_FRAMES || nt < 1 || nt > R64.MODEL_MAX_TRIS || nv < 3 || nv > nt * 3) throw new Error('corrupt ROM (invalid model)');
      const min = [r.f32(), r.f32(), r.f32()], size = [r.f32(), r.f32(), r.f32()];
      const pos = new Uint16Array(frames * nv * 3);
      for (let k = 0; k < pos.length; k++) pos[k] = r.u16();
      const idx = new Uint32Array(nt * 3), short = nv <= 65536;
      for (let k = 0; k < idx.length; k++) idx[k] = short ? r.u16() : r.u32();
      r.check(nt);
      const cols = r.b.slice(r.n, r.n + nt); r.n += nt;
      let uv = null;
      if (flags & 1) { uv = new Uint16Array(nt * 6); for (let k = 0; k < uv.length; k++) uv[k] = r.u16(); }
      const m = { name, frames, nv, nt, min, size, pos, idx, cols, uv, image };
      try { R64.checkModel(m); } catch (e) { throw new Error('corrupt ROM (' + e.message + ')'); }
      list.push(m);
    }
    return list;
  };

  // To store models as text (IDE). The JSON is persistent (browser localStorage): the size box was
  // called "tam" before v0.3, so it is still read under that name.
  const b64 = a => R64.romToBase64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  const deB64 = (s, T) => { const b = R64.romFromBase64(s); return new T(b.buffer, b.byteOffset, b.byteLength / T.BYTES_PER_ELEMENT); };
  R64.modelToJSON = m => ({ name: m.name, frames: m.frames, nv: m.nv, nt: m.nt, min: m.min, size: m.size, image: m.image,
    pos: b64(m.pos), idx: b64(m.idx), cols: b64(m.cols), uv: m.uv ? b64(m.uv) : null });
  R64.modelFromJSON = (o) => {
    const m = { name: o.name, frames: o.frames, nv: o.nv, nt: o.nt, min: o.min, size: o.size || o.tam, image: o.image || '',
      pos: deB64(o.pos, Uint16Array), idx: deB64(o.idx, Uint32Array), cols: deB64(o.cols, Uint8Array), uv: o.uv ? deB64(o.uv, Uint16Array) : null };
    R64.checkModel(m);
    return m;
  };

  // ---------------------------------------------------------------- in the console: glModel
  // Returns the meshes of each frame: [{t: Float32Array(nt*9), cols, uv: Float32Array(nt*6) or null}]
  // options: height (meters) or scale, and rotate (degrees around the y axis). It stands on y = 0, centered in x/z.
  R64.buildModel = function (m, op) {
    const scale = op.scale != null ? op.scale : op.height != null ? (m.size[1] > 0 ? op.height / m.size[1] : 1) : 1;
    const rot = (op.rotate || 0) * Math.PI / 180, cg = Math.cos(rot), sg = Math.sin(rot);
    const cx = m.min[0] + m.size[0] / 2, cz = m.min[2] + m.size[2] / 2, y0 = m.min[1];
    const out = [], nv = m.nv, p = new Float32Array(nv * 3);
    let uv = null;
    if (m.uv) { uv = new Float32Array(m.nt * 6); for (let i = 0; i < uv.length; i++) uv[i] = m.uv[i] / 65535; }
    for (let f = 0; f < m.frames; f++) {
      for (let v = 0; v < nv; v++) {
        const o = (f * nv + v) * 3;
        const x = m.min[0] + m.pos[o] / 65535 * m.size[0] - cx, y = m.min[1] + m.pos[o + 1] / 65535 * m.size[1] - y0, z = m.min[2] + m.pos[o + 2] / 65535 * m.size[2] - cz;
        p[v * 3] = (x * cg + z * sg) * scale; p[v * 3 + 1] = y * scale; p[v * 3 + 2] = (-x * sg + z * cg) * scale;
      }
      const t = new Float32Array(m.nt * 9);
      for (let k = 0; k < m.nt * 3; k++) { const i = m.idx[k] * 3; t[k * 3] = p[i]; t[k * 3 + 1] = p[i + 1]; t[k * 3 + 2] = p[i + 2]; }
      out.push({ t, cols: m.cols, uv });
    }
    return out;
  };
})();
