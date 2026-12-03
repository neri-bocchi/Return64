#!/usr/bin/env node
// Return64 - Quake-style map compiler: .map (TrenchBroom format) -> Lua data for lib/bsp.lua
//
// Usage: node tools/map.js level.map [-o out.lua] [--samples N]
//        (by default it writes map.lua next to the .map; the game uses it with "-- include: map")
//
// It is an engine of our own that uses the same techniques as Quake 1's (not its code):
//   1. CSG: each brush (convex solid) is turned into faces, and the parts covered by other brushes are removed.
//   2. BSP: a tree that splits space with the planes of the faces; each leaf is empty or solid.
//   3. Portals: the openings between neighboring empty leaves. With them the map is flooded from the player to
//      discard the faces that can only be seen from outside (if the map has a "leak", a warning is printed).
//   4. Zones (clusters): neighboring empty leaves grouped by region. The PVS says which zones can be seen from
//      each zone; Quake computes it exactly with the portals, here it is approximated by casting rays between portals.
//   5. Baked light: the map lights ("light" entities) are computed once, with shadows and their color, at the
//      vertices of the faces, which are cut on a grid of 16 texels like Quake's lightmaps. The console blends
//      that light across each triangle (glMkMesh with a light table), so it has no steps between levels.
//   6. Textures: all of them in one image (atlas) divided into cells. Faces are cut on the texture grid
//      so that each piece uses a single cell and the texture repeats correctly.
//
// Optional "worldspawn" keys (added as properties in TrenchBroom):
//   textures   names of the atlas cells in order, separated by commas (required)
//   atlas      name of the atlas image (default "textures")
//   cell       size of each cell in pixels, "32" or "32 32" (default 32)
//   columns    cells per row of the atlas (default: the number of textures, at most 8)
//   scale      map units per meter (default 32: the player is 56 units tall, 1.75 m)
//   light      minimum light on the whole map, as in Quake (default 10)
//   zone       size of the zones in units (default 256)
//   lightstep  light grid in texels (default 16): the faces get a vertex every lightstep texels where the light changes
//   probe      spacing of the light probes in units (default 64): lib/bsp.lua world:lightAt() reads them
// Special textures: "clip" (collides but is neither drawn nor hides anything), "skip" (hides but is not drawn)
// and the ones that start with "*" (glow on their own, like Quake's lava).
//
// "light" entity keys:
//   light      intensity, as in Quake (default 300): it fades by 1 per unit of distance
//   _color     color of the light, "r g b" from 0 to 1 or from 0 to 255 (default white). The colors mix on the
//              walls. If the atlas has a "glow" cell, the compiler writes <atlas>_glow.png next to the .map: that
//              cell once per light color, for the halos (world:glow)
//   style      animated light: 1 torch flicker, 2 slow pulse, 3 candle, 4 strobe, 5 failing fluorescent
//   pattern    an animated light of your own: letters from a (dark) to z (double), m is normal brightness,
//              10 per second (like Quake's light styles). It overrides "style"
//   Surfaces lit mostly by an animated light go into their own meshes, whose brightness lib/bsp.lua changes
//   every frame (glMesh with a brightness).
'use strict';
const fs = require('fs');
const path = require('path');

const EPS = 0.01;          // "on the plane" tolerance, in units
const HUGE = 65536;

// ------------------------------------------------------------------ vectors
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.sqrt(dot(a, a));
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ------------------------------------------------------------------ reading the .map
function parseMap(text) {
  // tokens: ( ) [ ] { } quoted strings and words
  const tok = [];
  const re = /\/\/[^\n]*|"([^"]*)"|([(){}[\]])|([^\s(){}[\]"]+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[0].startsWith('//')) continue;
    if (m[1] !== undefined) tok.push({ s: m[1], q: true });
    else tok.push({ s: m[0], q: false });
  }
  let i = 0;
  const next = () => { if (i >= tok.length) throw new Error('the .map ends too early'); return tok[i++]; };
  const expect = (s) => { const t = next(); if (t.s !== s || t.q) throw new Error(`expected '${s}' but got '${t.s}'`); };
  const number = () => { const t = next(); const v = Number(t.s); if (!Number.isFinite(v)) throw new Error(`expected a number but got '${t.s}'`); return v; };
  const point = () => { expect('('); const p = [number(), number(), number()]; expect(')'); return p; };
  const entities = [];
  while (i < tok.length) {
    expect('{');
    const ent = { keys: {}, brushes: [] };
    for (;;) {
      const t = next();
      if (t.s === '}' && !t.q) break;
      if (t.q) { const v = next(); ent.keys[t.s] = v.s; continue; }
      if (t.s !== '{') throw new Error(`unexpected token '${t.s}'`);
      const sides = [];
      for (;;) {
        if (tok[i].s === '}' && !tok[i].q) { i++; break; }
        const p0 = point(), p1 = point(), p2 = point();
        const tex = next().s;
        let side;
        if (tok[i].s === '[') {          // Valve 220 format: [ ux uy uz uoff ] [ vx vy vz voff ] rot sx sy
          expect('['); const u = [number(), number(), number()]; const uo = number(); expect(']');
          expect('['); const v = [number(), number(), number()]; const vo = number(); expect(']');
          number(); const sx = number() || 1, sy = number() || 1;
          side = { valve: true, u: mul(u, 1 / sx), v: mul(v, 1 / sy), uo, vo };
        } else {
          const xo = number(), yo = number(), rot = number(), sx = number(), sy = number();
          side = { valve: false, xo, yo, rot, sx: sx || 1, sy: sy || 1 };
          // Quake 2/3 add 3 more numbers: they are ignored
          while (i < tok.length && !tok[i].q && /^-?[\d.]+$/.test(tok[i].s)) i++;
        }
        // plane as in qbsp: normal = (p0 - p1) x (p2 - p1), pointing out of the brush
        const n = norm(cross(sub(p0, p1), sub(p2, p1)));
        side.n = n; side.d = dot(n, p1); side.tex = tex;
        sides.push(side);
      }
      ent.brushes.push(sides);
    }
    entities.push(ent);
  }
  return entities;
}

// ------------------------------------------------------------------ polygons (windings)
function baseWinding(n, d) {
  // a huge square on the plane
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  let up = az >= ax && az >= ay ? [1, 0, 0] : [0, 0, 1];
  const org = mul(n, d);
  up = norm(sub(up, mul(n, dot(up, n))));
  const right = cross(up, n);
  const A = mul(up, HUGE), D = mul(right, HUGE);
  return [sub(add(org, A), D), add(add(org, A), D), add(sub(org, A), D), sub(sub(org, A), D)];
}

// splits w with the plane (n, d): returns {front, back, on}; on = true if it is coplanar
function split(w, n, d, eps = EPS) {
  const dist = w.map(p => dot(n, p) - d);
  let f = 0, b = 0;
  for (const x of dist) { if (x > eps) f++; else if (x < -eps) b++; }
  if (!f && !b) return { front: null, back: null, on: true };
  if (!b) return { front: w, back: null };
  if (!f) return { front: null, back: w };
  const F = [], B = [];
  for (let i = 0; i < w.length; i++) {
    const p = w[i], q = w[(i + 1) % w.length], dp = dist[i], dq = dist[(i + 1) % w.length];
    if (dp >= -eps) F.push(p);
    if (dp <= eps) B.push(p);
    if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {
      const t = dp / (dp - dq);
      const r = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      F.push(r); B.push(r);
    }
  }
  return { front: F.length >= 3 ? F : null, back: B.length >= 3 ? B : null };
}
// what is left of w behind the plane (n, d)
function clip(w, n, d) {
  const r = split(w, n, d);
  if (r.on) return w;
  return r.back;
}
function area(w) {
  let a = [0, 0, 0];
  for (let i = 1; i + 1 < w.length; i++) a = add(a, cross(sub(w[i], w[0]), sub(w[i + 1], w[0])));
  return len(a) / 2;
}
const center = (w) => mul(w.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / w.length);

// faces of a convex polyhedron given by planes with the normal pointing outwards
function polyhedron(planes) {
  const faces = [];
  for (let i = 0; i < planes.length; i++) {
    let w = baseWinding(planes[i].n, planes[i].d);
    for (let j = 0; j < planes.length && w; j++) {
      if (j === i) continue;
      if (Math.abs(dot(planes[i].n, planes[j].n) - 1) < 1e-6 && Math.abs(planes[i].d - planes[j].d) < EPS) {
        if (j < i) { w = null; break; } else continue;   // repeated plane
      }
      w = clip(w, planes[j].n, planes[j].d);
    }
    if (w && area(w) > 0.01) faces.push({ w, plane: i });
  }
  return faces;
}

// ------------------------------------------------------------------ Quake textures
const AXES = [
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]], [[0, 0, -1], [1, 0, 0], [0, -1, 0]],
  [[1, 0, 0], [0, 1, 0], [0, 0, -1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
];
// s and t vectors (in texels per unit) and their offsets, like qbsp's TextureAxisFromPlane
function textureAxes(side) {
  if (side.valve) return { s: side.u, so: side.uo, t: side.v, to: side.vo };
  let best = 0, md = -Infinity;
  for (let i = 0; i < 6; i++) { const d = dot(side.n, AXES[i][0]); if (d > md + 1e-9) { md = d; best = i; } }
  const v = [AXES[best][1].slice(), AXES[best][2].slice()];
  let sinv, cosv;
  const r = ((side.rot % 360) + 360) % 360;
  if (r === 0) { sinv = 0; cosv = 1; } else if (r === 90) { sinv = 1; cosv = 0; }
  else if (r === 180) { sinv = 0; cosv = -1; } else if (r === 270) { sinv = -1; cosv = 0; }
  else { sinv = Math.sin(r * Math.PI / 180); cosv = Math.cos(r * Math.PI / 180); }
  const sv = v[0][0] ? 0 : v[0][1] ? 1 : 2, tv = v[1][0] ? 0 : v[1][1] ? 1 : 2;
  for (let i = 0; i < 2; i++) {
    const ns = cosv * v[i][sv] - sinv * v[i][tv], nt = sinv * v[i][sv] + cosv * v[i][tv];
    v[i][sv] = ns; v[i][tv] = nt;
  }
  return { s: mul(v[0], 1 / side.sx), so: side.xo, t: mul(v[1], 1 / side.sy), to: side.yo };
}

// ------------------------------------------------------------------ compiler
function compile(text, opts = {}) {
  const warnings = [];
  const ents = parseMap(text);
  const world = ents.find(e => e.keys.classname === 'worldspawn');
  if (!world) throw new Error('the map has no worldspawn');
  const K = world.keys;
  const names = (K.textures || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!names.length) throw new Error('missing "textures" key in worldspawn (the names of the atlas cells, in order)');
  const cell = (K.cell || '32').trim().split(/\s+/).map(Number);
  const cw = cell[0] || 32, ch = cell[1] || cw;
  const columns = Math.max(1, Math.round(Number(K.columns) || Math.min(names.length, 8)));
  const aw = cw * columns, ah = ch * Math.ceil(names.length / columns);
  const scale = Number(K.scale) || 32;
  const minLight = K.light !== undefined ? Number(K.light) : 10;
  // "levels" and "levelgamma" were for the light in steps (before the light per vertex): they are ignored
  const ZONE = Number(K.zone) || 256;
  const LSTEP = Number(K.lightstep) || 16;
  const SAMPLES = opts.samples || 400;

  // solid brushes: the world's and func_group's (TrenchBroom groups and layers). Other entities
  // with brushes also count as world, with a warning.
  const brushes = [];
  for (const e of ents) {
    if (!e.brushes.length) continue;
    const cls = e.keys.classname;
    if (cls !== 'worldspawn' && cls !== 'func_group') warnings.push(`entity ${cls} has brushes: they are taken as part of the world`);
    for (const sides of e.brushes) {
      const faces = polyhedron(sides);
      if (faces.length < 4) { warnings.push('a degenerate brush was discarded'); continue; }
      const pts = faces.flatMap(c => c.w);
      const min = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k])));
      const max = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])));
      const clip = sides.every(l => l.tex.toLowerCase() === 'clip');
      brushes.push({ sides, faces, min, max, clip });
    }
  }
  if (!brushes.length) throw new Error('the map has no brushes');
  const solids = brushes.filter(b => !b.clip);

  // ---------- 1. CSG: parts of each face that are not inside another brush
  const overlap = (a, b) => [0, 1, 2].every(k => a.min[k] <= b.max[k] + EPS && b.min[k] <= a.max[k] + EPS);
  function outsideOf(w, n, B, keep) {
    const outside = [];
    let cur = w;
    for (const l of B.sides) {
      const r = split(cur, l.n, l.d);
      if (r.on) {
        if (dot(l.n, n) > 0 && keep) { outside.push(cur); return outside; }
        continue;                       // touching another brush (or repeated): counts as inside this plane
      }
      if (r.front) outside.push(r.front);
      if (!r.back) return outside;
      cur = r.back;
    }
    return outside;                     // what is left in cur is inside B: it is discarded
  }
  const faces = [];                      // {w, n, d, side}
  solids.forEach((A, ia) => {
    for (const c of A.faces) {
      const side = A.sides[c.plane];
      let parts = [c.w];
      solids.forEach((B, ib) => {
        if (ib === ia || !overlap(A, B)) return;
        const fresh = [];
        for (const w of parts) fresh.push(...outsideOf(w, side.n, B, ib > ia));
        parts = fresh;
      });
      for (const w of parts) if (area(w) > 0.05) faces.push({ w, n: side.n, d: side.d, side });
    }
  });

  // ---------- unique planes
  const planes = [];
  const planeIndex = new Map();
  function plane(n, d) {
    // stored with the "positive" normal so that a plane and its opposite are the same one
    let s = 1;
    const ax = [0, 1, 2].reduce((m, k) => Math.abs(n[k]) > Math.abs(n[m]) ? k : m, 0);
    if (n[ax] < 0) s = -1;
    const pn = mul(n, s), pd = d * s;
    const key = pn.map(x => Math.round(x * 1e4)).join(',') + ',' + Math.round(pd * 100);
    let i = planeIndex.get(key);
    if (i === undefined) { i = planes.length; planes.push({ n: pn, d: pd }); planeIndex.set(key, i); }
    return [i, s];
  }
  for (const c of faces) { const [i, s] = plane(c.n, c.d); c.p = i; c.s = s; }

  // ---------- 2. BSP with the planes of the faces
  const nodes = [];                      // {p, front, back}: children >= 0 node, < 0 leaf -(i+1)
  const leaves = [];                     // {path: [{n, d}, ...] with the normal pointing outwards}
  function choose(list) {
    const seen = new Set();
    let best = -1, bp = Infinity;
    for (const c of list) {
      if (seen.has(c.p)) continue;
      seen.add(c.p);
      const P = planes[c.p];
      let f = 0, b = 0, s = 0;
      for (const o of list) {
        if (o.p === c.p) continue;
        let fo = 0, bo = 0;
        for (const q of o.w) { const x = dot(P.n, q) - P.d; if (x > EPS) fo++; else if (x < -EPS) bo++; }
        if (fo && bo) s++; else if (fo) f++; else if (bo) b++;
      }
      const axial = P.n.some(x => Math.abs(x) > 0.9999) ? 0 : 4;
      const score = s * 5 + Math.abs(f - b) + axial;
      if (score < bp) { bp = score; best = c.p; }
    }
    return best;
  }
  function build(list, trail) {
    if (!list.length) { leaves.push({ trail }); return -leaves.length; }
    const p = choose(list);
    const P = planes[p];
    const F = [], B = [];
    for (const c of list) {
      if (c.p === p) continue;
      const r = split(c.w, P.n, P.d);
      if (r.on) continue;
      if (r.front) F.push(r.front === c.w ? c : { ...c, w: r.front });
      if (r.back) B.push(r.back === c.w ? c : { ...c, w: r.back });
    }
    const i = nodes.length;
    nodes.push({ p, front: 0, back: 0 });
    nodes[i].front = build(F, trail.concat([{ n: mul(P.n, -1), d: -P.d }]));
    nodes[i].back = build(B, trail.concat([{ n: P.n, d: P.d }]));
    return i;
  }
  const root = build(faces, []);
  if (root < 0) throw new Error('the map has no visible faces');

  // world bounds (with a margin): the leaves that touch the box are outside the map
  const tmin = [0, 1, 2].map(k => Math.min(...brushes.map(b => b.min[k])) - 64);
  const tmax = [0, 1, 2].map(k => Math.max(...brushes.map(b => b.max[k])) + 64);
  const bounds = [
    { n: [1, 0, 0], d: tmax[0] }, { n: [-1, 0, 0], d: -tmin[0] }, { n: [0, 1, 0], d: tmax[1] },
    { n: [0, -1, 0], d: -tmin[1] }, { n: [0, 0, 1], d: tmax[2] }, { n: [0, 0, -1], d: -tmin[2] },
  ];
  const insideBrush = (p) => solids.some(b => b.sides.every(l => dot(l.n, p) - l.d <= EPS));
  for (const h of leaves) {
    const pl = h.trail.concat(bounds.map(c => ({ ...c, bound: true })));
    const cs = polyhedron(pl);
    h.faces = cs.map(c => ({ w: c.w, n: pl[c.plane].n, bound: !!pl[c.plane].bound }));
    if (!cs.length) { h.solid = true; continue; }
    const pts = cs.flatMap(c => c.w);
    h.center = center(pts);
    h.min = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k])));
    h.max = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])));
    h.solid = insideBrush(h.center);
    h.edge = h.faces.some(c => c.bound);
  }

  function leafOf(p) {
    let n = root;
    while (n >= 0) { const N = nodes[n], P = planes[N.p]; n = dot(P.n, p) - P.d >= 0 ? N.front : N.back; }
    return -n - 1;
  }
  // true if the segment p-q touches a solid leaf
  function hits(n, p, q) {
    if (n < 0) return leaves[-n - 1].solid;
    const N = nodes[n], P = planes[N.p];
    const a = dot(P.n, p) - P.d, b = dot(P.n, q) - P.d;
    if (a >= 0 && b >= 0) return hits(N.front, p, q);
    if (a < 0 && b < 0) return hits(N.back, p, q);
    const t = a / (a - b);
    const m = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
    return a >= 0 ? (hits(N.front, p, m) || hits(N.back, m, q)) : (hits(N.back, p, m) || hits(N.front, m, q));
  }

  // ---------- 3. portals: each face of an empty leaf is pushed down the tree to the leaves on the other side
  leaves.forEach((h, ih) => { h.portals = []; h.id = ih; });
  function pushDown(n, w, nOut, from) {
    if (n < 0) {
      const ih = -n - 1;
      if (ih !== from && !leaves[ih].solid) leaves[from].portals.push({ w, to: ih });
      return;
    }
    const N = nodes[n], P = planes[N.p];
    const r = split(w, P.n, P.d, 0.1);
    if (r.on) { pushDown(dot(P.n, nOut) > 0 ? N.front : N.back, w, nOut, from); return; }
    if (r.front) pushDown(N.front, r.front, nOut, from);
    if (r.back) pushDown(N.back, r.back, nOut, from);
  }
  leaves.forEach((h, ih) => {
    if (h.solid) return;
    for (const c of h.faces) if (!c.bound) pushDown(root, c.w, c.n, ih);
  });

  // flood from the point entities (the player, the lights, the items)
  const points = ents.filter(e => !e.brushes.length && e.keys.origin);
  const origin = (e) => e.keys.origin.trim().split(/\s+/).map(Number);
  const start = points.find(e => /^info_player_start$/.test(e.keys.classname)) || points[0];
  if (!start) throw new Error('the map has no info_player_start');
  const reached = new Uint8Array(leaves.length);
  const stack = [];
  for (const e of points) {
    const ih = leafOf(origin(e));
    if (!leaves[ih].solid && !reached[ih]) { reached[ih] = 1; stack.push(ih); }
  }
  while (stack.length) {
    const ih = stack.pop();
    for (const p of leaves[ih].portals) if (!reached[p.to]) { reached[p.to] = 1; stack.push(p.to); }
  }
  let leak = leaves.findIndex((h, i) => reached[i] && h.edge);
  if (leak >= 0) {
    const c = leaves[leak].center.map(Math.round);
    warnings.push(`the map has a leak (an opening to the outside) near (${c.join(' ')}): outer faces are not discarded`);
    leaves.forEach((h, i) => { if (!h.solid) reached[i] = 1; });
  }
  leaves.forEach((h, i) => { h.inside = !h.solid && !!reached[i] && (leak >= 0 || !h.edge); });

  // ---------- 4. zones: neighboring leaves inside the same cell of ZONE units
  const zoneOf = new Int32Array(leaves.length).fill(-1);
  const zones = [];
  const cellOf = (h) => h.center.map(x => Math.floor(x / ZONE)).join(',');
  leaves.forEach((h, ih) => {
    if (!h.inside || zoneOf[ih] >= 0) return;
    const z = zones.length, c = cellOf(h);
    zones.push({ leaves: [], portals: [] });
    zoneOf[ih] = z;
    const queue = [ih];
    while (queue.length) {
      const a = queue.pop();
      zones[z].leaves.push(a);
      for (const p of leaves[a].portals) {
        const b = p.to;
        if (leaves[b].inside && zoneOf[b] < 0 && cellOf(leaves[b]) === c) { zoneOf[b] = z; queue.push(b); }
      }
    }
  });
  for (const z of zones) for (const ih of z.leaves) for (const p of leaves[ih].portals) {
    if (zoneOf[p.to] >= 0 && zoneOf[p.to] !== zoneOf[ih]) z.portals.push(p);
  }

  // ---------- 5. PVS by sampling: rays between points of the boundary portals of each pair of zones
  let seed = 12345;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  function pointsOf(z) {
    // points spread by area over the portals, slightly inside each one
    const pts = [];
    for (const p of z.portals) {
      const c = center(p.w);
      const w = p.w.map(q => add(c, mul(sub(q, c), 0.95)));
      pts.push(c);
      for (const q of w) pts.push(q);
      const a = area(w);
      const n = Math.min(40, Math.ceil(a / 256));
      for (let k = 0; k < n; k++) {
        const i = 1 + Math.floor(random() * (w.length - 2));
        let u = random(), v = random();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        pts.push(add(w[0], add(mul(sub(w[i], w[0]), u), mul(sub(w[i + 1], w[0]), v))));
      }
    }
    return pts;
  }
  const zpts = zones.map(pointsOf);
  const neighbors = zones.map((z, i) => new Set(z.portals.map(p => zoneOf[p.to])));
  const pvs = zones.map((z, i) => new Set([i]));
  for (let a = 0; a < zones.length; a++) {
    for (let b = a + 1; b < zones.length; b++) {
      let sees = neighbors[a].has(b);
      const A = zpts[a], B = zpts[b];
      if (!sees && A.length && B.length) {
        // first the portal centers against all of them, then random pairs
        for (let k = 0; k < SAMPLES && !sees; k++) {
          const p = A[k < A.length ? k : Math.floor(random() * A.length)];
          const q = B[Math.floor(random() * B.length)];
          if (!hits(root, p, q)) sees = true;
        }
      }
      if (sees) { pvs[a].add(b); pvs[b].add(a); }
    }
  }

  // ---------- 6. visible faces in pieces of one texture cell and of the light grid, with their light
  // animated light styles: letters a (0) .. m (1, normal) .. z (2), 10 steps per second
  const STYLES = {
    1: 'mmnmmlmmmnommlmmnmmmlmnmmmlmmonm',   // torch flicker
    2: 'ghijklmnopqrstsrqponmlkjih',         // slow pulse
    3: 'mmmlmmmnmmlmmmkmmmnmmlmmmmjmmm',     // candle
    4: 'aaaazzzz',                           // strobe
    5: 'mmmmmmmmamammmmmmmmmmmmaammmmmmm',   // failing fluorescent
  };
  const styles = new Map();                // style id -> pattern (only the ones the map uses)
  let nextStyle = 32;
  const customStyle = new Map();
  const lightEnts = points.filter(e => /^light/.test(e.keys.classname));
  const lights = lightEnts.map(e => {
    const k = e.keys;
    let color = [1, 1, 1];
    if (k._color !== undefined) {
      const c = String(k._color).trim().split(/\s+/).map(Number);
      if (c.length !== 3 || c.some(x => !(x >= 0))) warnings.push(`light at (${k.origin}): invalid _color '${k._color}', white is used`);
      else {
        const m = Math.max(...c);
        if (m > 0) color = c.map(x => x / m);   // 0-1 or 0-255: only the hue matters, "light" sets the intensity
      }
    }
    let style = 0;
    if (k.pattern !== undefined) {
      const pat = String(k.pattern).trim().toLowerCase();
      if (!/^[a-z]{1,64}$/.test(pat)) warnings.push(`light at (${k.origin}): invalid pattern '${k.pattern}' (use 1 to 64 letters a-z)`);
      else {
        if (!customStyle.has(pat)) customStyle.set(pat, nextStyle++);
        style = customStyle.get(pat);
        styles.set(style, pat);
      }
    } else if (k.style !== undefined && Number(k.style) !== 0) {
      const st = Number(k.style);
      if (STYLES[st]) { style = st; styles.set(st, STYLES[st]); }
      else warnings.push(`light at (${k.origin}): unknown style '${k.style}' (use 1 to 5, or a pattern)`);
    }
    return { p: origin(e), v: k.light !== undefined ? Number(k.light) : 300, color, style };
  });
  // light at a point: {s: static RGB, a: {style: RGB}}, before dividing by the brightness scale
  function lightAt(p, n, acc) {
    acc.s[0] += minLight; acc.s[1] += minLight; acc.s[2] += minLight;
    for (const L of lights) {
      const d = sub(L.p, p), dist = len(d);
      let contrib;
      if (dist < 1) contrib = L.v;
      else {
        const cosa = dot(n, d) / dist;
        if (cosa <= 0) continue;
        contrib = (L.v - dist) * (0.5 + 0.5 * cosa);
        if (contrib <= 0) continue;
        if (hits(root, p, L.p)) continue;
      }
      let t = acc.s;
      if (L.style) { t = acc.a[L.style]; if (!t) t = acc.a[L.style] = [0, 0, 0]; }
      t[0] += contrib * L.color[0]; t[1] += contrib * L.color[1]; t[2] += contrib * L.color[2];
    }
  }
  // tints: white plus each different light color, for the halos of the lights (one glow cell per color)
  const tints = [[1, 1, 1]];
  for (const L of lights) {
    if (!tints.some(t => Math.hypot(t[0] - L.color[0], t[1] - L.color[1], t[2] - L.color[2]) < 0.1)) tints.push(L.color);
  }
  const nearestTint = (c) => {
    let best = 0, bd = Infinity;
    tints.forEach((t, i) => { const d = Math.hypot(t[0] - c[0], t[1] - c[1], t[2] - c[2]); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const texIndex = new Map(names.map((s, i) => [s.toLowerCase(), i]));
  const unknown = new Set();
  const meshes = new Map();            // "zone,style" -> {tris: [], uv: [], light: [], anim: []}
  // light at a vertex of a face: sampled 1 unit off the surface and 1 unit towards the middle of the face (so
  // that a vertex in a corner does not test its shadow rays from inside the neighbouring wall). Cached: the
  // vertices are shared by the pieces of a face
  const vcache = new Map();
  const vertexLight = (q, n, mid) => {
    const key = q.map(x => x.toFixed(3)).join(',') + '|' + n.map(x => x.toFixed(4)).join(',') + '|' + mid.map(x => Math.round(x)).join(',');
    let acc = vcache.get(key);
    if (!acc) {
      const toMid = sub(mid, q), l = len(toMid);
      const p = add(add(q, mul(n, 1)), l > 1e-6 ? mul(toMid, Math.min(1, l) / l) : [0, 0, 0]);
      acc = { s: [0, 0, 0], a: {} };
      lightAt(p, n, acc);
      vcache.set(key, acc);
    }
    return acc;
  };
  // the light of a vertex as the console takes it: RGB multipliers (1 = the texture as it is), up to LMAX.
  // With an animated style, [steady, animated]: the light of that style goes apart (glMesh's k multiplies it each
  // frame) and the other styles stay in the steady part. The two together are also kept under LMAX.
  const LMAX = 1.25;
  const lightValue = (acc, style) => {
    const t = acc.s.slice();
    for (const st in acc.a) if (Number(st) !== style) for (let j = 0; j < 3; j++) t[j] += acc.a[st][j];
    const s = t.map(x => Math.min(LMAX, x / 200));
    if (!style) return [s, null];
    const a = acc.a[style] || [0, 0, 0];
    return [s, a.map((x, j) => Math.max(0, Math.min(LMAX - s[j], x / 200)))];
  };
  // a face takes the animated style that lights it most, if it gives it at least ANIM_MIN somewhere
  // (in light units of the map: 4 out of the 200 of normal light)
  const ANIM_MIN = 4;
  const zoneBox = zones.map(z => {
    const ms = z.leaves.map(i => leaves[i]);
    return { min: [0, 1, 2].map(k => Math.min(...ms.map(h => h.min[k]))), max: [0, 1, 2].map(k => Math.max(...ms.map(h => h.max[k]))) };
  });
  let triTotal = 0;
  // when going to the console: Quake's (x, y, z) (z up) -> (x, z, y) (y up, left-handed)
  const conv = (p) => [p[0], p[2], p[1]];
  for (const c of faces) {
    const tex = c.side.tex.toLowerCase();
    if (tex === 'skip' || tex === 'clip') continue;
    const glows = tex.startsWith('*');
    let ti = texIndex.get(tex);
    if (ti === undefined) { ti = 0; unknown.add(c.side.tex); }
    const E = textureAxes(c.side);
    const ls = len(E.s), lt = len(E.t);
    if (ls < 1e-9 || lt < 1e-9) continue;
    const stepS = Math.min(LSTEP, cw), stepT = Math.min(LSTEP, ch);
    // cut into strips of s and then of t
    const cut = (ws, axis, off, step, lv) => {
      const out = [];
      for (const w of ws) {
        const vals = w.map(p => dot(axis, p) + off);
        const k0 = Math.floor(Math.min(...vals) / step + 1e-6) + 1, k1 = Math.ceil(Math.max(...vals) / step - 1e-6) - 1;
        let rest = w;
        for (let k = k0; k <= k1 && rest; k++) {
          const r = split(rest, mul(axis, 1 / lv), (k * step - off) / lv, 1e-4);
          if (r.on) break;
          if (r.back) out.push(r.back);
          rest = r.front;
        }
        if (rest) out.push(rest);
      }
      return out;
    };
    const cx = (ti % columns) * cw, cy = Math.floor(ti / columns) * ch;
    const N = conv(c.n);
    const faceMid = center(c.w);
    // the animated style of the whole face (the same for all its pieces, so that it dims without seams): the
    // one that gives the most light at any of its vertices, if it reaches ANIM_MIN
    let style = 0;
    // data of a piece: zone and the light of its vertices ([steady, animated] each; null if it is hidden or on the
    // outer side)
    const pieceData = (w) => {
      if (area(w) < 0.01) return null;
      const m = center(w);
      const ih = leafOf(add(m, mul(c.n, 1)));
      if (!leaves[ih].inside) return null;
      const light = glows ? w.map(() => [[1, 1, 1], null])        // "*lava": it glows on its own
        : w.map(q => lightValue(vertexLight(q, c.n, faceMid), style));
      return { z: zoneOf[ih], light };
    };
    if (!glows) {
      const best = {};
      for (const q of c.w) {
        const acc = vertexLight(q, c.n, faceMid);
        for (const st in acc.a) best[st] = Math.max(best[st] || 0, ...acc.a[st]);
      }
      // (the corners of the face may be in shadow: the pieces' vertices count too, see below)
      for (const tw of cut(cut([c.w], E.s, E.so, stepS, ls), E.t, E.to, stepT, lt)) for (const q of tw) {
        const acc = vertexLight(q, c.n, faceMid);
        for (const st in acc.a) best[st] = Math.max(best[st] || 0, ...acc.a[st]);
      }
      let bestV = 0;
      for (const st in best) if (best[st] > bestV) { bestV = best[st]; style = Number(st); }
      if (bestV < ANIM_MIN) style = 0;
    }
    const emit = (w, d, ts, tt) => {
      // light of each vertex of the piece (a whole cell takes it from its own corners)
      const vl = d.light.length === w.length ? d.light : w.map(q => glows ? [[1, 1, 1], null] : lightValue(vertexLight(q, c.n, faceMid), style));
      const uvOf = (p) => {
        let u = dot(E.s, p) + E.so - ts * cw, v = dot(E.t, p) + E.to - tt * ch;
        u = Math.max(0.05, Math.min(cw - 0.05, u)); v = Math.max(0.05, Math.min(ch - 0.05, v));
        return [cx + u, cy + v];
      };
      const key = d.z + ',' + style;
      let M = meshes.get(key);
      if (!M) { M = { z: d.z, style, tris: [], uv: [], light: [], anim: [] }; meshes.set(key, M); }
      for (let i = 1; i + 1 < w.length; i++) {
        let a = 0, b = i, e = i + 1;
        const cr = cross(sub(conv(w[b]), conv(w[a])), sub(conv(w[e]), conv(w[a])));
        if (len(cr) < 0.01) continue;            // degenerate triangle (collinear vertices)
        // the console draws the face if (b - a) x (c - a) points towards the camera (towards the normal)
        if (dot(cr, N) < 0) { const t = b; b = e; e = t; }
        for (const k of [a, b, e]) { M.tris.push(...conv(w[k])); M.uv.push(...uvOf(w[k])); M.light.push(...vl[k][0]); if (style) M.anim.push(...vl[k][1]); }
        triTotal++;
      }
      const bz = zoneBox[d.z];
      for (const q of w) for (let k2 = 0; k2 < 3; k2++) { bz.min[k2] = Math.min(bz.min[k2], q[k2]); bz.max[k2] = Math.max(bz.max[k2], q[k2]); }
    };
    // first it is cut into texture cells; each cell, on the light grid. If the light of all the pieces of a
    // cell is (almost) the same, the cell goes whole (2 triangles instead of 8)
    for (const tw of cut(cut([c.w], E.s, E.so, cw, ls), E.t, E.to, ch, lt)) {
      if (area(tw) < 0.01) continue;
      const m = center(tw);
      const ts = Math.floor((dot(E.s, m) + E.so) / cw), tt = Math.floor((dot(E.t, m) + E.to) / ch);
      const subs = (stepS < cw || stepT < ch) ? cut(cut([tw], E.s, E.so, stepS, ls), E.t, E.to, stepT, lt) : [tw];
      const ds = subs.map(pieceData);
      const d0 = ds.find(d => d);
      if (!d0) continue;
      const flat = (d) => {
        for (const l of d.light) for (let j = 0; j < 3; j++) {
          if (Math.abs(l[0][j] - d0.light[0][0][j]) > 0.03) return false;
          if (style && Math.abs(l[1][j] - d0.light[0][1][j]) > 0.03) return false;
        }
        return true;
      };
      if (ds.every(d => d && d.z === d0.z && flat(d))) emit(tw, { z: d0.z, light: [] }, ts, tt);
      else subs.forEach((w, i) => { if (ds[i]) emit(w, ds[i], ts, tt); });
    }
  }
  for (const t of unknown) warnings.push(`texture '${t}' has no cell in "textures": the first one is used`);
  // meshes of up to 20,000 triangles
  const meshList = [];
  // sorted by zone and style
  for (const M of [...meshes.values()].sort((a, b) => a.z - b.z || a.style - b.style)) {
    const n = M.tris.length / 9;
    for (let i = 0; i < n; i += 20000) {
      meshList.push({ z: M.z, style: M.style, tris: M.tris.slice(i * 9, (i + 20000) * 9), uv: M.uv.slice(i * 6, (i + 20000) * 6),
        light: M.light.slice(i * 9, (i + 20000) * 9), anim: M.anim.slice(i * 9, (i + 20000) * 9) });
    }
  }
  if (meshList.length > 400) warnings.push(`the map needs ${meshList.length} meshes (the console allows 512): consider raising "zone"`);

  // ---------- 7. light probes: the light (color and animated styles) on a grid every PROBE units, so that
  // objects can take the light of the place where they are (like Quake samples the light under its models)
  const PROBE = Number(K.probe) || 64;
  function lightPoint(p, acc) {
    acc.s[0] += minLight; acc.s[1] += minLight; acc.s[2] += minLight;
    for (const L of lights) {
      const d = sub(L.p, p), dist = len(d);
      const contrib = dist < 1 ? L.v : (L.v - dist) * 0.75;   // no surface: the average of the angle factor
      if (contrib <= 0 || (dist >= 1 && hits(root, p, L.p))) continue;
      let t = acc.s;
      if (L.style) { t = acc.a[L.style]; if (!t) t = acc.a[L.style] = [0, 0, 0]; }
      t[0] += contrib * L.color[0]; t[1] += contrib * L.color[1]; t[2] += contrib * L.color[2];
    }
  }
  const insideLeaves = leaves.filter(h => h.inside);
  const pmin = [0, 1, 2].map(k => Math.floor(Math.min(...insideLeaves.map(h => h.min[k])) / PROBE) * PROBE);
  const pmax = [0, 1, 2].map(k => Math.ceil(Math.max(...insideLeaves.map(h => h.max[k])) / PROBE) * PROBE);
  // grid in console axes: X = map x, Y = map z (up), Z = map y
  const cmin = conv(pmin), cmax = conv(pmax);
  const pn = [0, 1, 2].map(k => Math.round((cmax[k] - cmin[k]) / PROBE) + 1);
  const probeS = [], probeA = [];
  let probeCount = 0;
  for (let iz = 0; iz < pn[2]; iz++) for (let iy = 0; iy < pn[1]; iy++) for (let ix = 0; ix < pn[0]; ix++) {
    const c = [cmin[0] + ix * PROBE, cmin[1] + iy * PROBE, cmin[2] + iz * PROBE];
    const q = [c[0], c[2], c[1]];                       // back to map axes
    if (!leaves[leafOf(q)].inside) { probeS.push(-1, 0, 0); continue; }
    const acc = { s: [0, 0, 0], a: {} };
    lightPoint(q, acc);
    probeS.push(...acc.s.map(Math.round));
    // the animated style that gives the most light at this point, if any
    let bestSt = 0, bestV = 0;
    for (const st in acc.a) { const v = Math.max(...acc.a[st]); if (v > bestV) { bestV = v; bestSt = Number(st); } }
    if (bestSt && bestV >= 1) probeA.push(probeS.length / 3, bestSt, ...acc.a[bestSt].map(Math.round));
    probeCount++;
  }

  // ---------- output
  const leafZone = leaves.map((h, i) => h.inside ? zoneOf[i] + 1 : 0);
  const nodesOut = [];
  for (const N of nodes) {
    const P = planes[N.p], n = conv(P.n);
    nodesOut.push(n[0], n[1], n[2], P.d, N.front >= 0 ? N.front + 1 : N.front, N.back >= 0 ? N.back + 1 : N.back);
  }
  // brushes for collisions, with bevel (box) planes so that box collision is exact at the corners
  const brushOut = brushes.map(b => {
    const pl = b.sides.map(l => [l.n, l.d]);
    const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    axes.forEach((e, i) => {
      const d = i % 2 === 0 ? b.max[i >> 1] : -b.min[i >> 1];
      if (!pl.some(([n, dd]) => dot(n, e) > 0.9999 && Math.abs(dd - d) < EPS)) pl.push([e, d]);
    });
    const mn = conv(b.min), mx = conv(b.max);
    const out = [mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]];
    for (const [n, d] of pl) out.push(...conv(n), d);
    // brushes whose top face is special (*lava...) carry its name, for world:touching()
    const top = b.sides.reduce((m, l) => l.n[2] > m.n[2] ? l : m, b.sides[0]);
    return { out, tex: top.tex.startsWith('*') ? top.tex : null };
  });
  const entOut = points.map(e => {
    const o = conv(origin(e));
    const r = { class: e.keys.classname, x: o[0], y: o[1], z: o[2] };
    // lights also say which cell of the halo image has their color and which animated style they use
    const L = lights[lightEnts.indexOf(e)];
    if (L) { r.tint = nearestTint(L.color) + 1; r.lstyle = L.style; }
    for (const [k, v] of Object.entries(e.keys)) if (k !== 'classname' && k !== 'origin') r[k] = v;
    return r;
  });
  const num = (x) => {
    const r = Math.round(x * 1000) / 1000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  const list = (a) => a.map(num).join(',');
  const luaStr = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
  let s = `-- Generated by tools/map.js: do not edit by hand (it is regenerated from the .map)\n`;
  s += `return {\n`;
  s += `scale = ${scale}, atlas = ${luaStr(K.atlas || 'textures')}, aw = ${aw}, ah = ${ah}, cw = ${cw}, ch = ${ch},\n`;
  s += `cells = {${names.map(luaStr).join(', ')}},\n`;
  s += `probes = {x = ${cmin[0]}, y = ${cmin[1]}, z = ${cmin[2]}, step = ${PROBE}, nx = ${pn[0]}, ny = ${pn[1]}, nz = ${pn[2]},\n` +
    `  s = {${probeS.join(',')}},\n  a = {${probeA.join(',')}}},\n`;
  s += `nodes = {${list(nodesOut)}},\n`;
  s += `leaves = {${leafZone.join(',')}},\n`;
  s += `zones = {\n${zones.map((z, i) => {
    const b = zoneBox[i], mn = conv(b.min), mx = conv(b.max);
    return `{${list([...mn, ...mx])}, pvs = {${[...pvs[i]].sort((x, y) => x - y).map(x => x + 1).join(',')}}}`;
  }).join(',\n')}},\n`;
  const atlasName = K.atlas || 'textures';
  // halos: the "glow" cell of the atlas once per light color
  const glowCell = names.findIndex(n => n.toLowerCase() === 'glow');
  const glowName = `${atlasName}_glow`;
  const haveGlows = glowCell >= 0 && !!opts.atlas;
  if (glowCell >= 0 && !opts.atlas) warnings.push('the atlas image was not given: no halo image is written');
  if (haveGlows) s += `glows = ${luaStr(glowName)},\n`;
  if (styles.size) s += `styles = {${[...styles].sort((a, b) => a[0] - b[0]).map(([id, pat]) => `[${id}] = ${luaStr(pat)}`).join(', ')}},\n`;
  const light2 = (a) => a.map(x => String(Math.round(x * 100) / 100)).join(',');
  s += `meshes = {\n${meshList.map(M => `{${M.z + 1}, function() return {${list(M.tris)}}, {${list(M.uv)}}, {${light2(M.light)}}${M.style ? ', {' + light2(M.anim) + '}' : ''} end` +
    `${M.style ? ', style = ' + M.style : ''}}`).join(',\n')}},\n`;
  s += `brushes = {\n${brushOut.map(b => `{${list(b.out)}${b.tex ? ', tex = ' + luaStr(b.tex) : ''}}`).join(',\n')}},\n`;
  s += `entities = {\n${entOut.map(e => '{' + Object.entries(e).map(([k, v]) =>
    `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : '[' + luaStr(k) + ']'} = ${typeof v === 'number' ? num(v) : luaStr(v)}`).join(', ') + '}').join(',\n')}},\n`;
  s += `}\n`;
  const pvsAvg = zones.length ? pvs.reduce((a, p) => a + p.size, 0) / zones.length : 0;
  const info = {
    brushes: brushes.length, faces: faces.length, nodes: nodes.length, leaves: leaves.length,
    zones: zones.length, pvs: +pvsAvg.toFixed(1), meshes: meshList.length, triangles: triTotal, lights: lights.length,
    tints: tints.length, styles: styles.size, probes: probeCount,
  };
  // the halo image: the glow cell tinted with each light color, side by side (alpha unchanged)
  const images = [];
  if (haveGlows) {
    const A = opts.atlas, gx = (glowCell % columns) * cw, gy = Math.floor(glowCell / columns) * ch;
    const W = cw * tints.length, rgba = new Uint8Array(W * ch * 4);
    tints.forEach((t, i) => {
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
        const s0 = ((gy + y) * A.w + gx + x) * 4, d0 = (y * W + i * cw + x) * 4;
        rgba[d0] = Math.round(A.rgba[s0] * t[0]); rgba[d0 + 1] = Math.round(A.rgba[s0 + 1] * t[1]);
        rgba[d0 + 2] = Math.round(A.rgba[s0 + 2] * t[2]); rgba[d0 + 3] = A.rgba[s0 + 3];
      }
    });
    images.push({ name: glowName, w: W, h: ch, rgba });
  }
  return { lua: s, info, warnings, images };
}

module.exports = { compile, parseMap };

if (require.main === module) {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
  const output = arg('-o'), samples = arg('--samples');
  const file = args[0];
  if (!file) { console.log('Usage: node tools/map.js level.map [-o out.lua] [--samples N]'); process.exit(1); }
  const t0 = Date.now();
  try {
    const text = fs.readFileSync(file, 'utf8');
    const { decodePNG, encodePNG } = require('../cli/png.js');
    // the atlas lives next to the .map (only needed for colored lights)
    const world = parseMap(text).find(e => e.keys.classname === 'worldspawn');
    const atlasFile = path.join(path.dirname(file), ((world && world.keys.atlas) || 'textures') + '.png');
    const atlas = fs.existsSync(atlasFile) ? decodePNG(fs.readFileSync(atlasFile)) : null;
    const r = compile(text, { samples: samples ? Number(samples) : undefined, atlas });
    for (const a of r.warnings) console.warn('WARNING: ' + a);
    const out = output || path.join(path.dirname(file), 'map.lua');
    fs.writeFileSync(out, r.lua);
    for (const im of r.images) {
      const f = path.join(path.dirname(out), im.name + '.png');
      fs.writeFileSync(f, encodePNG(im.w, im.h, im.rgba));
      console.log(`OK  ${path.relative(process.cwd(), f)}  halos of the lights`);
    }
    const i = r.info;
    console.log(`OK  ${path.relative(process.cwd(), out)}  ${i.brushes} brushes, ${i.faces} faces, ${i.nodes} nodes, ${i.leaves} leaves, ` +
      `${i.zones} zones (PVS ${i.pvs} on average), ${i.meshes} meshes, ${i.triangles} triangles, ${i.lights} lights ` +
      `(${i.tints} colors, ${i.styles} animated styles), ${i.probes} light probes, ` +
      `${(r.lua.length / 1024).toFixed(0)} KB, ${Date.now() - t0} ms`);
  } catch (e) {
    console.error('ERROR: ' + e.message);
    process.exit(1);
  }
}
