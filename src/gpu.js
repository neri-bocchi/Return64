// Return64 - Virtual GPU: framebuffer (640x480 by default), 2D and 3D software rasterizer.
// Designed to be cheap: flat shading per triangle, nearest-neighbor textures,
// a 1/z z-buffer and clipping only against the near plane.
//
// Colors: the framebuffer and the images are Int32Array in canvas byte order (R, G, B, A in memory,
// i.e. 0xAABBGGRR as a little-endian int32: kept signed so V8 works with small integers). The colors of the API
// are 0xRRGGBBAA with full alpha blending. Every pixel with source alpha 0 is skipped, 255 replaces, anything else blends with
//   t = s*a + d*(255-a) + 128;  out = (t + (t >> 8)) >> 8   per channel (must match the native version).
// A translucent primitive blends each pixel at most once per call.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  const NEAR = 0.05;
  const MAX_SPRITES = 256;
  const MAX_MESHES = 512;
  const MAX_MESH_TRIS = 20000;
  const VRAM_LIMIT = 64 * 1024 * 1024;   // cartridge images + meshes (same as the native version)
  // VRAM per mesh triangle: 40 bytes, +24 with UV, +12 with light per vertex, +12 with animated light
  const meshBytes = (n, uv, light, anim) => n * (40 + (uv ? 24 : 0) + (light ? 12 : 0) + (anim ? 12 : 0));
  const MSTACK = 32;
  const TEX_TABLE = 80;   // maximum colors of an image for the indexed texture path

  function num(v, d) { return typeof v === 'number' && v === v ? v : d; }

  // Image/sprite {px} -> also solid (only alpha 0 or 255) and, with few colors,
  // idx/pal: indices into its own color list, so textures and billboards light and fog a small table
  // per triangle instead of every texel.
  function indexImage(o) {
    const px = o.px, n = px.length, seen = new Map(), idx = new Uint8Array(n);
    let few = true, solid = true;
    for (let i = 0; i < n; i++) {
      const c = px[i], a = c >>> 24;
      if (a !== 0 && a !== 255) solid = false;
      if (!few) { if (!solid) break; continue; }
      let j = seen.get(c);
      if (j === undefined) { if (seen.size >= TEX_TABLE) { few = false; continue; } j = seen.size; seen.set(c, j); }
      idx[i] = j;
    }
    o.solid = solid;
    if (few) { o.idx = idx; o.pal = Int32Array.from(seen.keys()); }
    return o;
  }

  // Blends the source color s (framebuffer format) with alpha a (1-254) over the destination d.
  // Exact rounding of /255; over the screen the result is opaque (the screen always is).
  function blend(d, s, a) {
    const ia = 255 - a;
    let t = (s & 255) * a + (d & 255) * ia + 128;
    const r = (t + (t >> 8)) >> 8;
    t = ((s >>> 8) & 255) * a + ((d >>> 8) & 255) * ia + 128;
    const g = (t + (t >> 8)) >> 8;
    t = ((s >>> 16) & 255) * a + ((d >>> 16) & 255) * ia + 128;
    const b = (t + (t >> 8)) >> 8;
    t = 255 * a + (d >>> 24) * ia + 128;     // over an opaque screen it stays 255; over the transparent 2D layer
    const al = (t + (t >> 8)) >> 8;          // of the WebGL renderer it builds premultiplied alpha (like gpu.c)
    return (al << 24) | (b << 16) | (g << 8) | r;
  }
  // alpha * alpha with the same rounding (tinted images)
  function mulA(x, y) { const t = x * y + 128; return (t + (t >> 8)) >> 8; }
  // 0xRRGGBBAA (any number: floored, modulo 2^32) -> framebuffer format
  function rgbaToFB(c) {
    const v = Math.floor(c) >>> 0;
    return (v << 24) | ((v & 0xFF00) << 8) | ((v >>> 8) & 0xFF00) | (v >>> 24);
  }
  R64.rgbaToFB = rgbaToFB;

  // ---- Primitive meshes ----
  // Each vertex is [x, y, z, u, v]. They return {t: 9 floats per triangle, uv: 6 floats per triangle}.
  function pack(tris) {
    const t = [], uv = [];
    for (const tri of tris) for (const p of tri) { t.push(p[0], p[1], p[2]); uv.push(p[3], p[4]); }
    return { t: Float32Array.from(t), uv: Float32Array.from(uv) };
  }
  function normal(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }
  // Ensures winding with the normal pointing outwards (convex solids centered at the origin)
  function convex(tris) {
    const out = [];
    for (const [a, b, c] of tris) {
      const n = normal(a, b, c);
      if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 1e-12) continue;
      const cx = a[0] + b[0] + c[0], cy = a[1] + b[1] + c[1], cz = a[2] + b[2] + c[2];
      out.push(n[0] * cx + n[1] * cy + n[2] * cz < 0 ? [a, c, b] : [a, b, c]);
    }
    return out;
  }
  // UV by projection along the face normal: each face shows the image upright from outside
  function boxUV(tris) {
    for (const tri of convex(tris)) {
      const n = normal(tri[0], tri[1], tri[2]);
      const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
      for (const p of tri) {
        if (ay >= ax && ay >= az) { p[3] = p[0] + 0.5; p[4] = n[1] > 0 ? p[2] + 0.5 : 0.5 - p[2]; }
        else if (ax >= az) { p[3] = n[0] > 0 ? p[2] + 0.5 : 0.5 - p[2]; p[4] = 0.5 - p[1]; }
        else { p[3] = n[2] > 0 ? 0.5 - p[0] : p[0] + 0.5; p[4] = 0.5 - p[1]; }
      }
    }
    return tris;
  }
  function makeMeshes() {
    const h = 0.5;
    const V = (x, y, z) => [x * h, y * h, z * h, 0, 0];
    const quad = (a, b, c, d) => [[a, b, c], [a.slice(), c.slice(), d]];
    const box = (q) => q.map(tri => tri.map(p => p.slice()));

    const cube = [];
    cube.push(...box(quad(V(-1, -1, 1), V(1, -1, 1), V(1, 1, 1), V(-1, 1, 1))));
    cube.push(...box(quad(V(-1, -1, -1), V(-1, 1, -1), V(1, 1, -1), V(1, -1, -1))));
    cube.push(...box(quad(V(1, -1, -1), V(1, 1, -1), V(1, 1, 1), V(1, -1, 1))));
    cube.push(...box(quad(V(-1, -1, -1), V(-1, -1, 1), V(-1, 1, 1), V(-1, 1, -1))));
    cube.push(...box(quad(V(-1, 1, -1), V(-1, 1, 1), V(1, 1, 1), V(1, 1, -1))));
    cube.push(...box(quad(V(-1, -1, -1), V(1, -1, -1), V(1, -1, 1), V(-1, -1, 1))));

    boxUV(cube);

    const pyr = [];
    const B = [V(-1, -1, -1), V(1, -1, -1), V(1, -1, 1), V(-1, -1, 1)];
    for (let i = 0; i < 4; i++) {
      // side face: base at the bottom of the image, apex at the top center
      const a = B[i].slice(), b = B[(i + 1) % 4].slice();
      pyr.push([a, b, [0, h, 0, 0.5, 0]]);
    }
    pyr.push(...box(quad(B[0].slice(), B[1].slice(), B[2].slice(), B[3].slice())));
    const pyrT = convex(pyr);
    // UV of the sides: projection along the dominant horizontal normal, keeping the apex at (0.5, 0)
    for (const tri of pyrT) {
      const n = normal(tri[0], tri[1], tri[2]);
      if (n[1] < -0.5) { for (const p of tri) { p[3] = p[0] + 0.5; p[4] = 0.5 - p[2]; } continue; }
      for (const p of tri) {
        if (p[1] > 0.4) { p[3] = 0.5; p[4] = 0; continue; }
        p[3] = Math.abs(n[0]) > Math.abs(n[2]) ? (n[0] > 0 ? p[2] + 0.5 : 0.5 - p[2]) : (n[2] > 0 ? 0.5 - p[0] : p[0] + 0.5);
        p[4] = 1;
      }
    }

    const sph = [];
    const RINGS = 6, SEGS = 10;
    const sp = (r, s) => {
      const th = Math.PI * r / RINGS, ph = 2 * Math.PI * s / SEGS;
      return [h * Math.sin(th) * Math.cos(ph), h * Math.cos(th), h * Math.sin(th) * Math.sin(ph), 1 - s / SEGS, r / RINGS];
    };
    for (let r = 0; r < RINGS; r++) {
      for (let s = 0; s < SEGS; s++) {
        const a = sp(r, s), b = sp(r, s + 1), c = sp(r + 1, s + 1), d = sp(r + 1, s);
        if (r === 0) sph.push([a, c, d]);
        else if (r === RINGS - 1) sph.push([a, b, c]);
        else sph.push(...quad(a, b, c, d));
      }
    }

    const cyl = [];
    const CS = 12;
    const cp = (s, y, u, v) => [h * Math.cos(2 * Math.PI * s / CS), y, h * Math.sin(2 * Math.PI * s / CS), u, v];
    const cap = (s, y) => { const p = cp(s, y, 0, 0); p[3] = p[0] + 0.5; p[4] = y > 0 ? p[2] + 0.5 : 0.5 - p[2]; return p; };
    for (let s = 0; s < CS; s++) {
      const u0 = 1 - s / CS, u1 = 1 - (s + 1) / CS;
      cyl.push(...quad(cp(s, -h, u0, 1), cp(s + 1, -h, u1, 1), cp(s + 1, h, u1, 0), cp(s, h, u0, 0)));
      cyl.push([[0, h, 0, 0.5, 0.5], cap(s, h), cap(s + 1, h)]);
      cyl.push([[0, -h, 0, 0.5, 0.5], cap(s + 1, -h), cap(s, -h)]);
    }

    // plane: normal +Y (single-sided)
    const plane = [[[-h, 0, -h, 0, 0], [-h, 0, h, 0, 1], [h, 0, h, 1, 1]], [[-h, 0, -h, 0, 0], [h, 0, h, 1, 1], [h, 0, -h, 1, 0]]];
    return { cube: pack(convex(cube)), pyramid: pack(pyrT), sphere: pack(convex(sph)), cyl: pack(convex(cyl)), plane: pack(plane) };
  }

  class GPU {
    constructor(w, h) {
      this.w = w || R64.SCREEN_W;
      this.h = h || R64.SCREEN_H;
      const n = this.w * this.h;
      this.buffer = new ArrayBuffer(n * 4);
      this.fb = new Int32Array(this.buffer);
      this.pixels = new Uint8ClampedArray(this.buffer);
      this.zb = new Float32Array(n);
      this.palRGB = R64.makePalette();
      this.pal32 = new Int32Array(64);
      for (let i = 0; i < 64; i++) this.pal32[i] = this.pack(this.palRGB[i * 3], this.palRGB[i * 3 + 1], this.palRGB[i * 3 + 2]);
      this.sprites = new Array(MAX_SPRITES).fill(null);
      this.meshes = [];
      this.prims = makeMeshes();
      this.font = R64.FONT;
      this.tris = 0; // statistics
      this.sent = 0; // triangles sent in the frame, like the native version (cls does not reset it): the GPU budget
      // per-triangle cache of lit/fogged texels: key = texel, valid while gen matches
      this.tcK = new Int32Array(256); this.tcV = new Int32Array(256); this.tcG = new Uint32Array(256); this.tcGen = 0;
      this.texTbl = new Int32Array(TEX_TABLE);
      this.vnCache = new WeakMap();   // mesh triangles (Float32Array) -> smooth vertex normals (see vnormals)
      this.vn = new Float64Array(9);
      this.vl = new Float64Array(9);  // light of the 3 corners (r, g, b each) of the triangle being drawn with light per vertex  // world normals of the 3 corners of the triangle being drawn smooth   // colors of an indexed texture, lit and fogged for the current triangle
      this.tex = null;
      // WebGL renderer (glr.js): when attached, fb is a transparent 2D layer and bands marks its rows with something drawn
      this.hw = null; this.dirty2d = false;
      this.bands = new Uint8Array(Math.ceil(this.h / 16));
      this.setImages([]);
      this.reset();
    }

    pack(r, g, b) { return 0xff000000 | (b << 16) | (g << 8) | r; }
    // Color of the API (0xRRGGBBAA) -> framebuffer format (with alpha). d: palette index of the solid color
    // used when c is not a number
    col(c, d) {
      if (typeof c !== 'number' || c !== c) return this.pal32[d || 0];
      return rgbaToFB(c);
    }
    // Color value of the API for palette index i (console overlays: errors, meters)
    pcol(i) {
      const p = this.palRGB;
      return p[i * 3] * 16777216 + p[i * 3 + 1] * 65536 + p[i * 3 + 2] * 256 + 255;
    }
    // Next generation of the texel cache (call once per triangle / billboard that shades texels)
    nextGen() {
      if (++this.tcGen >= 0x40000000) { this.tcG.fill(0); this.tcGen = 1; }
      return this.tcGen;
    }

    reset() {
      this.m = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
      this.mstack = [];
      this.ambientK = 0.35;
      this.lighting = true;
      this.smooth = false;   // glSmooth: Gouraud (light per vertex)
      this.culling = true;
      this.setLight(-0.5, 1, -0.6);
      this.fogOn = false; this.fogNear = 10; this.fogFar = 40; this.fogR = 0; this.fogG = 0; this.fogB = 0;
      this.setFov(60);
      this.setCam(0, 2, -6, 0, 0, 0);
      this.meshes.length = 0;
      if (this.hw) this.hw.dropMeshes();
      this.vramUsed = this.imageVram || 0;
      this.sprites.fill(null);
      this.tex = null;
      if (this.images) for (const im of this.images) { im.cw = im.w; im.ch = im.h; }
    }

    // ======================= WebGL =======================
    // Attaches the WebGL renderer (glr.js) to a context: 3D goes to the real GPU, 2D is still drawn here
    attachGL(gl) {
      const hw = new R64.GLR(this, gl);
      this.hw = hw;
      this.fb.fill(0); this.bands.fill(0); this.dirty2d = false;
      return hw;
    }
    detachGL() { if (this.hw) { this.hw.destroy(); this.hw = null; } }
    // with WebGL: the rows y0..y1 of the 2D layer have something drawn (they are uploaded when the 3D or the frame needs it)
    mark(y0, y1) {
      if (!this.hw) return;
      if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
      y0 = Math.max(0, Math.floor(y0)); y1 = Math.min(this.h - 1, Math.ceil(y1));
      if (!(y0 <= y1)) return;
      for (let b = y0 >> 4, e = y1 >> 4; b <= e; b++) this.bands[b] = 1;
      this.dirty2d = true;
    }
    // before 3D with WebGL: the 2D drawn until now goes under it
    flush2d() { if (this.dirty2d) this.hw.flush2d(); }
    // the last image (RGBA bytes, top to bottom): the framebuffer, or what WebGL drew
    image() { return this.hw ? this.hw.read() : this.pixels; }

    // ======================= 2D =======================
    // cls: only the RGB of the color (the screen is always opaque)
    cls(c) {
      this.tris = 0;
      if (this.hw) {
        this.hw.cls(this.col(c) | 0xFF000000);
        for (let b = 0; b < this.bands.length; b++) if (this.bands[b]) { this.fb.fill(0, b * 16 * this.w, Math.min(this.h, (b + 1) * 16) * this.w); this.bands[b] = 0; }
        this.dirty2d = false;
        return;
      }
      this.fb.fill(this.col(c) | 0xFF000000); this.zb.fill(0);
    }

    // one pixel of color col (framebuffer format) at index i, with blending
    plot(i, col) {
      const a = col >>> 24;
      if (a === 255) this.fb[i] = col;
      else if (a) this.fb[i] = blend(this.fb[i], col, a);
    }

    pset(x, y, c) {
      x = Math.floor(num(x, 0)); y = Math.floor(num(y, 0));
      if (x >= 0 && y >= 0 && x < this.w && y < this.h) { this.mark(y, y); this.plot(y * this.w + x, this.col(c)); }
    }

    pget(x, y) {
      x = Math.floor(num(x, 0)); y = Math.floor(num(y, 0));
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
      if (this.hw) this.flush2d();
      const v = this.hw ? this.hw.pget(x, y) : this.fb[y * this.w + x];
      const r = v & 255, g = (v >> 8) & 255, b = (v >> 16) & 255;
      return r * 16777216 + g * 65536 + b * 256 + 255;
    }

    hspan(x0, x1, y, col) {
      if (y < 0 || y >= this.h) return;
      if (x0 > x1) { const t = x0; x0 = x1; x1 = t; }
      if (x0 < 0) x0 = 0; if (x1 >= this.w) x1 = this.w - 1;
      if (x0 > x1) return;
      const o = y * this.w;
      const fb = this.fb, a = col >>> 24;
      if (a === 255) { fb.fill(col, o + x0, o + x1 + 1); return; }
      if (!a) return;
      for (let i = o + x0, e = o + x1; i <= e; i++) fb[i] = blend(fb[i], col, a);
    }

    line(x0, y0, x1, y1, c) {
      x0 = num(x0, 0); y0 = num(y0, 0); x1 = num(x1, 0); y1 = num(y1, 0);
      // Liang-Barsky clipping against the screen
      const W = this.w - 0.001, H = this.h - 0.001;
      let t0 = 0, t1 = 1;
      const dx = x1 - x0, dy = y1 - y0;
      const clip = (p, q) => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
      };
      if (!clip(-dx, x0) || !clip(dx, W - x0) || !clip(-dy, y0) || !clip(dy, H - y0)) return;
      let ax = Math.floor(x0 + dx * t0), ay = Math.floor(y0 + dy * t0);
      const bx = Math.floor(x0 + dx * t1), by = Math.floor(y0 + dy * t1);
      this.mark(ay, by);
      const col = this.col(c), fb = this.fb, w = this.w;
      const a = col >>> 24, opaque = a === 255;
      if (!a) return;
      const sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
      const ddx = Math.abs(bx - ax), ddy = -Math.abs(by - ay);
      let err = ddx + ddy;
      for (;;) {
        const i = ay * w + ax;
        fb[i] = opaque ? col : blend(fb[i], col, a);
        if (ax === bx && ay === by) break;
        const e2 = 2 * err;
        if (e2 >= ddy) { err += ddy; ax += sx; }
        if (e2 <= ddx) { err += ddx; ay += sy; }
      }
    }

    rectf(x, y, w, h, c) {
      x = Math.floor(num(x, 0)); y = Math.floor(num(y, 0)); w = Math.floor(num(w, 0)); h = Math.floor(num(h, 0));
      let x0 = Math.max(0, x), y0 = Math.max(0, y);
      const x1 = Math.min(this.w, x + w), y1 = Math.min(this.h, y + h);
      if (x0 >= x1 || y0 >= y1) return;
      this.mark(y0, y1 - 1);
      const col = this.col(c);
      if ((col >>> 24) === 255) { for (let yy = y0; yy < y1; yy++) this.fb.fill(col, yy * this.w + x0, yy * this.w + x1); return; }
      for (let yy = y0; yy < y1; yy++) this.hspan(x0, x1 - 1, yy, col);
    }

    rect(x, y, w, h, c) {
      x = Math.floor(num(x, 0)); y = Math.floor(num(y, 0)); w = Math.floor(num(w, 0)); h = Math.floor(num(h, 0));
      if (w <= 0 || h <= 0) return;
      this.mark(y, y + h - 1);
      const col = this.col(c);
      this.hspan(x, x + w - 1, y, col);
      if (h > 1) this.hspan(x, x + w - 1, y + h - 1, col);
      for (let yy = Math.max(0, y + 1); yy < Math.min(this.h, y + h - 1); yy++) {
        if (x >= 0 && x < this.w) this.plot(yy * this.w + x, col);
        const xr = x + w - 1;
        if (w > 1 && xr >= 0 && xr < this.w) this.plot(yy * this.w + xr, col);
      }
    }

    circ(cx, cy, r, c, fill) {
      cx = Math.floor(num(cx, 0)); cy = Math.floor(num(cy, 0)); r = Math.floor(Math.abs(num(r, 0)));
      if (r > 4096) r = 4096;
      this.mark(cy - r, cy + r);
      const col = this.col(c);
      if (!(col >>> 24)) return;
      const opaque = (col >>> 24) === 255;
      let x = r, y = 0, d = 1 - r;
      // translucent: each pixel only once (filled: the widest span of each row; outline: no repeated points)
      const ext = fill && !opaque ? new Int32Array(2 * r + 1).fill(-1) : null;
      const seen = !fill && !opaque ? new Set() : null;
      const plot = (px, py) => {
        if (px >= 0 && py >= 0 && px < this.w && py < this.h) {
          const i = py * this.w + px;
          if (opaque) this.fb[i] = col;
          else if (!seen.has(i)) { seen.add(i); this.fb[i] = blend(this.fb[i], col, col >>> 24); }
        }
      };
      while (x >= y) {
        if (ext) {
          if (ext[r + y] < x) ext[r + y] = x;
          if (ext[r - y] < x) ext[r - y] = x;
          if (ext[r + x] < y) ext[r + x] = y;
          if (ext[r - x] < y) ext[r - x] = y;
        } else if (fill) {
          this.hspan(cx - x, cx + x, cy + y, col); this.hspan(cx - x, cx + x, cy - y, col);
          this.hspan(cx - y, cx + y, cy + x, col); this.hspan(cx - y, cx + y, cy - x, col);
        } else {
          plot(cx + x, cy + y); plot(cx - x, cy + y); plot(cx + x, cy - y); plot(cx - x, cy - y);
          plot(cx + y, cy + x); plot(cx - y, cy + x); plot(cx + y, cy - x); plot(cx - y, cy - x);
        }
        y++;
        if (d < 0) d += 2 * y + 1; else { x--; d += 2 * (y - x) + 1; }
      }
      if (ext) for (let k = 0; k <= 2 * r; k++) if (ext[k] >= 0) this.hspan(cx - ext[k], cx + ext[k], cy - r + k, col);
    }

    tri2d(x0, y0, x1, y1, x2, y2, c) {
      // Reuses the 3D rasterizer with no effective depth test (w = +inf)
      const col = this.col(c);
      this.mark(Math.min(num(y0, 0), num(y1, 0), num(y2, 0)), Math.max(num(y0, 0), num(y1, 0), num(y2, 0)) + 1);
      if (col >>> 24) this.raster(num(x0, 0), num(y0, 0), Infinity, num(x1, 0), num(y1, 0), Infinity, num(x2, 0), num(y2, 0), Infinity, col, true);
    }

    // Default text scale: 2 at 640x480, 1 at low resolutions
    defaultScale() { return Math.max(1, Math.round(this.h / 300)); }

    // Text. Without a color: a custom font uses the colors of the image (the console font, white)
    text(s, x, y, c, scale) {
      s = String(s);
      const fo = this.fontSel;
      const sc = Math.max(1, Math.min(16, num(scale, fo ? 1 : this.defaultScale()) | 0));
      x = Math.floor(num(x, 0)); y = Math.floor(num(y, 0));
      // tint: the color of the text (framebuffer format), or null to use the colors of a custom font
      const tint = c === undefined || c === null ? null : this.col(c, 63);
      const col = tint === null ? this.pal32[63] : tint;
      const F = this.font, fb = this.fb, W = this.w, H = this.h;
      const ca = col >>> 24, opaque = ca === 255;
      const line = fo ? (fo.ch + fo.gap) * sc : F.line * sc;
      let cx = x, maxw = 0;
      if (this.hw) { let nl = 0; for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) nl++; this.mark(y, y + (nl + 1) * line + (fo ? fo.ch * sc : 6 * sc)); }
      for (const chr of s) {
        const code = chr.codePointAt(0);
        if (code === 10) { maxw = Math.max(maxw, cx - x); cx = x; y += line; continue; }
        if (fo) { cx += this.fontGlyph(fo, code, cx, y, tint, sc); continue; }
        let bits = code < 128 ? F.table[code] : -1;
        if (bits < 0) bits = F.unknown;
        if (bits && cx > -4 * sc && cx < W && y > -6 * sc && y < H) {
          for (let r = 0; r < 5 * sc; r++) {
            const py = y + r;
            if (py < 0 || py >= H) continue;
            const row = (bits >> ((4 - ((r / sc) | 0)) * 3)) & 7;
            if (!row) continue;
            for (let k = 0; k < 3 * sc; k++) {
              if (row & (4 >> ((k / sc) | 0))) {
                const px = cx + k;
                if (px >= 0 && px < W && ca) { const i = py * W + px; fb[i] = opaque ? col : blend(fb[i], col, ca); }
              }
            }
          }
        }
        cx += F.adv * sc;
      }
      return Math.max(maxw, cx - x);
    }

    // Custom font: an image with a grid of cw x ch letters, in order starting at character 'first'.
    // Without an image it goes back to the 3x5 console font.
    setFont(ref, cw, ch, first, gap, mono) {
      if (ref === undefined || ref === null) { this.fontSel = null; return; }
      const im = this.img(ref);
      cw = num(cw, 8) | 0; ch = num(ch, 8) | 0; first = num(first, 32) | 0; gap = num(gap, 1) | 0;
      if (cw < 1 || ch < 1 || cw > 64 || ch > 64 || cw > im.w || ch > im.h)
        throw new Error(`font: each letter must be between 1x1 and 64x64 and fit in the image (${im.w}x${im.h})`);
      if (first < 0 || first > 255) throw new Error('font: the first character must be from 0 to 255');
      const cols = Math.floor(im.w / cw), n = Math.min(cols * Math.floor(im.h / ch), 256 - first), widths = new Uint8Array(n);
      for (let i = 0; i < n; i++) {           // actual width of each letter: up to its last painted column
        const ox = (i % cols) * cw, oy = Math.floor(i / cols) * ch;
        let w = 0;
        for (let yy = 0; yy < ch; yy++) for (let xx = cw - 1; xx >= w; xx--) if (im.px[(oy + yy) * im.w + ox + xx] >>> 24) { w = xx + 1; break; }
        widths[i] = w;
      }
      this.fontSel = { im, cw, ch, first, gap: Math.max(0, Math.min(16, gap)), mono: !!mono, n, cols, widths };
    }
    fontGlyph(fo, code, x, y, tint, sc) {
      let i = code - fo.first;
      if (i < 0 || i >= fo.n || (!fo.widths[i] && code !== 32)) {
        i = 63 - fo.first;
        if (i < 0 || i >= fo.n || !fo.widths[i]) return (fo.cw + fo.gap) * sc;
      }
      const { im, cw, ch } = fo, ox = (i % fo.cols) * cw, oy = Math.floor(i / fo.cols) * ch;
      let adv = fo.mono || code === 32 ? cw : fo.widths[i];
      if (code === 32 && !fo.mono && !fo.widths[i]) adv = (cw + 1) >> 1;
      // tint (framebuffer format) or null: RGB of the tint, alpha = texel alpha * tint alpha
      const tinted = tint !== null, W = this.w, H = this.h, fb = this.fb, trgb = tinted ? tint & 0xFFFFFF : 0, ta = tinted ? tint >>> 24 : 255;
      if (x < W && y < H && x + cw * sc > 0 && y + ch * sc > 0 && ta) {
        for (let py = 0; py < ch * sc; py++) {
          const yy = y + py;
          if (yy < 0 || yy >= H) continue;
          const row = (oy + ((py / sc) | 0)) * im.w + ox;
          for (let px = 0; px < cw * sc; px++) {
            let v = im.px[row + ((px / sc) | 0)];
            const xx = x + px;
            let a = v >>> 24;
            if (!a || xx < 0 || xx >= W) continue;
            if (tinted) { if (ta !== 255) { a = mulA(a, ta); if (!a) continue; } v = trgb | (a << 24); }
            const i = yy * W + xx;
            fb[i] = a === 255 ? v : blend(fb[i], v, a);
          }
        }
      }
      return (adv + fo.gap) * sc;
    }

    // ---- Sprites and images ----
    // They all use the same format: {w, h, px: Int32Array in framebuffer format (with alpha, 0 = transparent)}
    sprdef(id, w, data, pal) {
      id = num(id, -1) | 0;
      if (id < 0 || id >= MAX_SPRITES) throw new Error('sprite id out of range (0-' + (MAX_SPRITES - 1) + ')');
      w = num(w, 8) | 0;
      if (w < 1 || w > 128) throw new Error('invalid sprite width');
      if (typeof data !== 'string') throw new Error('sprdef: the data must be a string');
      data = data.replace(/\s+/g, '');
      if (data.length % w !== 0) throw new Error(`sprdef: ${data.length} pixels is not a multiple of the width ${w}`);
      const h = data.length / w;
      if (h > 128) throw new Error('sprite too tall');
      const px = new Int32Array(data.length);
      for (let i = 0; i < data.length; i++) {
        const ch = data[i];
        if (ch === '.') continue;
        const k = parseInt(ch, 16);
        if (isNaN(k)) throw new Error(`sprdef: invalid character '${ch}' (use 0-9, a-f or .)`);
        const c = Array.isArray(pal) ? pal[k] : k;
        const v = typeof c === 'number' ? this.col(c) : 0;
        px[i] = v >>> 24 ? v : 0;   // fully transparent pixels are always 0
      }
      if (this.hw && this.sprites[id]) this.hw.forget(this.sprites[id].px);
      this.sprites[id] = indexImage({ w, h, px, cw: w, ch: h });
    }

    spr(id, x, y, scale, flip) {
      const s = this.sprites[num(id, -1) | 0];
      if (!s) return;
      const sc = Math.max(1, Math.min(16, num(scale, 1) | 0));
      this.blitRegion(s, 0, 0, s.w, s.h, x, y, s.w * sc, s.h * sc, flip);
    }

    // Cartridge images: {name, w, h, rgba} (bytes). VRAM: 4 bytes per pixel.
    setImages(list) {
      if (this.hw) this.hw.forget(null);
      this.fontSel = null;
      this.images = [];
      this.imageByName = new Map();
      let total = 0;
      for (const im of list || []) total += im.w * im.h * 4;
      if (total > VRAM_LIMIT) throw new Error(`the images do not fit in VRAM (${(total / 1048576).toFixed(1)} of 64 MB)`);
      this.imageVram = this.vramUsed = total;
      for (const im of list || []) {
        const n = im.w * im.h, px = new Int32Array(n);
        const b = im.rgba;
        for (let i = 0, j = 0; i < n; i++, j += 4) if (b[j + 3]) px[i] = b[j] | (b[j + 1] << 8) | (b[j + 2] << 16) | (b[j + 3] << 24);
        const o = indexImage({ name: im.name, w: im.w, h: im.h, px, cw: im.w, ch: im.h });
        this.images.push(o);
        this.imageByName.set(im.name, o);
      }
    }
    // Finds an image by name or by id (1, 2, ...)
    img(ref) {
      const im = typeof ref === 'string' ? this.imageByName.get(ref) : typeof ref === 'number' ? this.images[(ref | 0) - 1] : undefined;
      if (!im) throw new Error('no such image: ' + (typeof ref === 'string' ? `'${ref}'` : String(ref)) +
        (this.images.length ? ' (available: ' + this.images.map(i => i.name).join(', ') + ')' : ' (this cartridge has no images)'));
      return im;
    }
    grid(ref, cw, ch) {
      const im = this.img(ref);
      cw = num(cw, im.w) | 0; ch = num(ch, cw) | 0;
      if (cw < 1 || ch < 1 || cw > im.w || ch > im.h) throw new Error(`grid: ${cw}x${ch} cells do not fit in '${im.name}' (${im.w}x${im.h})`);
      im.cw = cw; im.ch = ch;
    }
    // Rectangle of cell n (from 1) of a sprite sheet
    cell(im, n) {
      const cols = Math.floor(im.w / im.cw), rows = Math.floor(im.h / im.ch);
      const i = (num(n, 1) | 0) - 1;
      if (i < 0 || i >= cols * rows) throw new Error(`cell ${n} out of range in '${im.name}' (there are ${cols * rows})`);
      return [(i % cols) * im.cw, Math.floor(i / cols) * im.ch];
    }
    blit(ref, x, y, scale, flip) {
      const im = this.img(ref);
      const sc = Math.max(1, Math.min(16, num(scale, 1) | 0));
      this.blitRegion(im, 0, 0, im.w, im.h, x, y, im.w * sc, im.h * sc, flip);
    }
    tile(ref, n, x, y, scale, flip) {
      const im = this.img(ref);
      const [sx, sy] = this.cell(im, n);
      const sc = Math.max(1, Math.min(16, num(scale, 1) | 0));
      this.blitRegion(im, sx, sy, im.cw, im.ch, x, y, im.cw * sc, im.ch * sc, flip);
    }
    sspr(ref, sx, sy, sw, sh, x, y, dw, dh, flip) {
      const im = this.img(ref);
      sw = num(sw, im.w); sh = num(sh, im.h);
      this.blitRegion(im, num(sx, 0) | 0, num(sy, 0) | 0, sw | 0, sh | 0, x, y, num(dw, sw), num(dh, num(dw, sw) === sw ? sh : sh * num(dw, sw) / sw), flip);
    }

    // Copies a region of an image scaling with nearest neighbor. Clips against the screen.
    blitRegion(im, sx, sy, sw, sh, dx, dy, dw, dh, flip) {
      dx = Math.floor(num(dx, 0)); dy = Math.floor(num(dy, 0));
      dw = Math.round(dw); dh = Math.round(dh);
      if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 || dw > 8192 || dh > 8192) return;
      const W = this.w, H = this.h, fb = this.fb, px = im.px, iw = im.w, ih = im.h;
      const x0 = Math.max(0, dx), x1 = Math.min(W, dx + dw), y0 = Math.max(0, dy), y1 = Math.min(H, dy + dh);
      if (x0 >= x1 || y0 >= y1) return;
      this.mark(y0, y1 - 1);
      const fl = !!flip && flip !== 0;
      // table of source columns (only once per call)
      const n = x1 - x0;
      const cols = this.colTmp && this.colTmp.length >= n ? this.colTmp : (this.colTmp = new Int32Array(Math.max(n, 1024)));
      for (let x = x0; x < x1; x++) {
        let u = ((x - dx) * sw / dw) | 0;
        if (fl) u = sw - 1 - u;
        u += sx;
        cols[x - x0] = u >= 0 && u < iw ? u : -1;
      }
      for (let y = y0; y < y1; y++) {
        const v = sy + (((y - dy) * sh / dh) | 0);
        if (v < 0 || v >= ih) continue;
        const row = v * iw, o = y * W;
        if (im.solid) {           // only opaque or fully transparent (0) pixels
          for (let x = x0; x < x1; x++) {
            const u = cols[x - x0];
            if (u < 0) continue;
            const c = px[row + u];
            if (c !== 0) fb[o + x] = c;
          }
          continue;
        }
        for (let x = x0; x < x1; x++) {
          const u = cols[x - x0];
          if (u < 0) continue;
          const c = px[row + u];
          const a = c >>> 24;
          if (a === 255) fb[o + x] = c;
          else if (a) fb[o + x] = blend(fb[o + x], c, a);
        }
      }
    }

    // ======================= 3D =======================
    setFov(deg) {
      deg = Math.max(10, Math.min(150, num(deg, 60)));
      this.focal = (this.h / 2) / Math.tan(deg * Math.PI / 360);
    }

    setCam(ex, ey, ez, tx, ty, tz) {
      ex = num(ex, 0); ey = num(ey, 0); ez = num(ez, 0);
      tx = num(tx, 0); ty = num(ty, 0); tz = num(tz, 1);
      let fx = tx - ex, fy = ty - ey, fz = tz - ez;
      let l = Math.hypot(fx, fy, fz);
      if (l < 1e-9) { fx = 0; fy = 0; fz = 1; l = 1; }
      fx /= l; fy /= l; fz /= l;
      // right = up x f
      let ux = 0, uy = 1, uz = 0;
      if (Math.abs(fy) > 0.999) { ux = 0; uy = 0; uz = 1; }
      let rx = uy * fz - uz * fy, ry = uz * fx - ux * fz, rz = ux * fy - uy * fx;
      l = Math.hypot(rx, ry, rz); rx /= l; ry /= l; rz /= l;
      // up = f x right
      const vx = fy * rz - fz * ry, vy = fz * rx - fx * rz, vz = fx * ry - fy * rx;
      this.ex = ex; this.ey = ey; this.ez = ez;
      this.rx = rx; this.ry = ry; this.rz = rz;
      this.ux = vx; this.uy = vy; this.uz = vz;
      this.fx = fx; this.fy = fy; this.fz = fz;
    }

    setLight(x, y, z) {
      x = num(x, 0); y = num(y, 1); z = num(z, 0);
      const l = Math.hypot(x, y, z) || 1;
      this.lx = x / l; this.ly = y / l; this.lz = z / l;
    }

    setFog(near, far, c) {
      c = num(c, -1);
      if (c < 0) { this.fogOn = false; return; }
      this.fogOn = true;
      this.fogNear = num(near, 10);
      this.fogFar = Math.max(this.fogNear + 0.001, num(far, 40));
      const v = Math.floor(c) >>> 0;
      this.fogR = v >>> 24; this.fogG = (v >>> 16) & 255; this.fogB = (v >>> 8) & 255;
    }

    // ---- model matrix (3x4 affine, row-major) ----
    ident() { this.m.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]); }
    mpush() { if (this.mstack.length >= MSTACK) throw new Error('matrix stack full (too many glPush without glPop)'); this.mstack.push(Float64Array.from(this.m)); }
    mpop() { const t = this.mstack.pop(); if (t) this.m.set(t); }
    move(x, y, z) {
      x = num(x, 0); y = num(y, 0); z = num(z, 0);
      const m = this.m;
      m[3] += m[0] * x + m[1] * y + m[2] * z;
      m[7] += m[4] * x + m[5] * y + m[6] * z;
      m[11] += m[8] * x + m[9] * y + m[10] * z;
    }
    mul3(a00, a01, a02, a10, a11, a12, a20, a21, a22) {
      const m = this.m;
      for (let r = 0; r < 3; r++) {
        const o = r * 4, b0 = m[o], b1 = m[o + 1], b2 = m[o + 2];
        m[o] = b0 * a00 + b1 * a10 + b2 * a20;
        m[o + 1] = b0 * a01 + b1 * a11 + b2 * a21;
        m[o + 2] = b0 * a02 + b1 * a12 + b2 * a22;
      }
    }
    turn(ax, ay, az) {
      ax = num(ax, 0); ay = num(ay, 0); az = num(az, 0);
      if (ay) { const c = Math.cos(ay), s = Math.sin(ay); this.mul3(c, 0, s, 0, 1, 0, -s, 0, c); }
      if (ax) { const c = Math.cos(ax), s = Math.sin(ax); this.mul3(1, 0, 0, 0, c, -s, 0, s, c); }
      if (az) { const c = Math.cos(az), s = Math.sin(az); this.mul3(c, -s, 0, s, c, 0, 0, 0, 1); }
    }
    size(sx, sy, sz) {
      sx = num(sx, 1); sy = num(sy, sx); sz = num(sz, sx);
      this.mul3(sx, 0, 0, 0, sy, 0, 0, 0, sz);
    }

    // ---- textures ----
    // texture(img, [cell]): the following primitives and meshes use that image (or one cell of its grid)
    setTexture(ref, n) {
      if (ref === undefined || ref === null || ref === false) { this.tex = null; return; }
      const im = this.img(ref);
      let rx = 0, ry = 0, rw = im.w, rh = im.h;
      if (n !== undefined && n !== null) { [rx, ry] = this.cell(im, n); rw = im.cw; rh = im.ch; }
      const pw = (rw & (rw - 1)) === 0 && (rh & (rh - 1)) === 0;
      this.tex = { im, px: im.px, idx: im.idx || null, pal: im.pal || null, iw: im.w, rx, ry, rw, rh, pow2: pw, ru: 1, rv: 1 };
    }
    setTexRepeat(ru, rv) {
      if (!this.tex) return;
      this.tex.ru = num(ru, 1);
      this.tex.rv = num(rv, this.tex.ru);
    }

    // Triangle in model coordinates (optional u, v in 0..1 of the texture). c: color of the API (white by default)
    tri3(ax, ay, az, bx, by, bz, cx, cy, cz, c, uv) {
      this.sent++;
      c = this.col(c, 63);
      if (this.hw) {
        this.flush2d();
        this.tris++;
        this.hw.tris(Float32Array.of(ax, ay, az, bx, by, bz, cx, cy, cz), this.tex ? uv : null, 1, c, null);
        return;
      }
      const m = this.m;
      this.triWorld(
        m[0] * ax + m[1] * ay + m[2] * az + m[3], m[4] * ax + m[5] * ay + m[6] * az + m[7], m[8] * ax + m[9] * ay + m[10] * az + m[11],
        m[0] * bx + m[1] * by + m[2] * bz + m[3], m[4] * bx + m[5] * by + m[6] * bz + m[7], m[8] * bx + m[9] * by + m[10] * bz + m[11],
        m[0] * cx + m[1] * cy + m[2] * cz + m[3], m[4] * cx + m[5] * cy + m[6] * cz + m[7], m[8] * cx + m[9] * cy + m[10] * cz + m[11],
        c, uv, 0);
    }

    // c: color in framebuffer format, or colors: one per triangle (Int32Array in framebuffer format).
    // light (meshes with light per vertex): Uint8Array with 9 quantized values per triangle (q / 127.5 = light),
    // multiplied by lk; then glLit, glLight, glAmbient and glSmooth do not apply. anim (animated light, same format):
    // if there is one, the light is light + anim * lk instead.
    drawTris(t, c, colors, uv, light, lk, anim) {
      this.sent += t.length / 9;
      if (this.hw) {
        this.flush2d();
        this.tris += t.length / 9;
        this.hw.tris(t, this.tex ? uv : null, t.length / 9, c, colors, light, lk, anim);
        return;
      }
      const m = this.m;
      const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7], m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
      const tuv = this.tex ? uv : null;
      if (light) {
        const L = this.vl, ks = (anim ? 1 : lk) / 127.5, ka = lk / 127.5;
        for (let i = 0, k = 0; i < t.length; i += 9, k++) {
          if (anim) for (let q = 0; q < 9; q++) L[q] = light[k * 9 + q] * ks + anim[k * 9 + q] * ka;
          else for (let q = 0; q < 9; q++) L[q] = light[k * 9 + q] * ks;
          const ax = t[i], ay = t[i + 1], az = t[i + 2], bx = t[i + 3], by = t[i + 4], bz = t[i + 5], cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
          this.triWorld(
            m0 * ax + m1 * ay + m2 * az + m3, m4 * ax + m5 * ay + m6 * az + m7, m8 * ax + m9 * ay + m10 * az + m11,
            m0 * bx + m1 * by + m2 * bz + m3, m4 * bx + m5 * by + m6 * bz + m7, m8 * bx + m9 * by + m10 * bz + m11,
            m0 * cx + m1 * cy + m2 * cz + m3, m4 * cx + m5 * cy + m6 * cz + m7, m8 * cx + m9 * cy + m10 * cz + m11,
            colors ? colors[k] : c, tuv, k * 6, null, L);
        }
        return;
      }
      if (this.smooth && this.lighting) { this.drawSmooth(t, c, colors, tuv); return; }
      for (let i = 0, k = 0; i < t.length; i += 9, k++) {
        const ax = t[i], ay = t[i + 1], az = t[i + 2], bx = t[i + 3], by = t[i + 4], bz = t[i + 5], cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
        this.triWorld(
          m0 * ax + m1 * ay + m2 * az + m3, m4 * ax + m5 * ay + m6 * az + m7, m8 * ax + m9 * ay + m10 * az + m11,
          m0 * bx + m1 * by + m2 * bz + m3, m4 * bx + m5 * by + m6 * bz + m7, m8 * bx + m9 * by + m10 * bz + m11,
          m0 * cx + m1 * cy + m2 * cz + m3, m4 * cx + m5 * cy + m6 * cz + m7, m8 * cx + m9 * cy + m10 * cz + m11,
          colors ? colors[k] : c, tuv, k * 6);
      }
    }

    // Smooth vertex normals of a mesh (model space), computed once per mesh. For each corner: the normalized sum of the
    // face normals of the triangles that share its exact position and whose normal is within 60° of its own
    // (dot >= 0.5), so sharp edges stay hard. A corner within 1e-6 of its face normal takes the face normal itself, and
    // flat[i] marks the triangles whose 3 corners all did: those are drawn exactly as with flat shading.
    vnormals(t) {
      let v = this.vnCache.get(t);
      if (v) return v;
      const n = t.length / 9, fn = new Float64Array(n * 3), out = new Float32Array(n * 9), flat = new Uint8Array(n);
      const groups = new Map();
      for (let i = 0; i < n; i++) {
        const o = i * 9;
        const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
        const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l > 0) { nx /= l; ny /= l; nz /= l; } else { nx = ny = nz = 0; }
        fn[i * 3] = nx; fn[i * 3 + 1] = ny; fn[i * 3 + 2] = nz;
        for (let k = 0; k < 3; k++) {
          const key = t[o + k * 3] + ',' + t[o + k * 3 + 1] + ',' + t[o + k * 3 + 2];
          const g = groups.get(key);
          if (g) g.push(i); else groups.set(key, [i]);
        }
      }
      for (let i = 0; i < n; i++) {
        const o = i * 9, ax = fn[i * 3], ay = fn[i * 3 + 1], az = fn[i * 3 + 2];
        let same = 0;
        for (let k = 0; k < 3; k++) {
          const g = groups.get(t[o + k * 3] + ',' + t[o + k * 3 + 1] + ',' + t[o + k * 3 + 2]);
          let sx = 0, sy = 0, sz = 0;
          for (const j of g) {
            const bx = fn[j * 3], by = fn[j * 3 + 1], bz = fn[j * 3 + 2];
            if (ax * bx + ay * by + az * bz >= 0.5) { sx += bx; sy += by; sz += bz; }
          }
          const l = Math.sqrt(sx * sx + sy * sy + sz * sz);
          if (l > 0) { sx /= l; sy /= l; sz /= l; } else { sx = ax; sy = ay; sz = az; }
          if (sx * ax + sy * ay + sz * az > 0.999999 || l === 0) { sx = ax; sy = ay; sz = az; same++; }
          out[o + k * 3] = sx; out[o + k * 3 + 1] = sy; out[o + k * 3 + 2] = sz;
        }
        flat[i] = same === 3 ? 1 : 0;
      }
      v = { n: out, flat };
      this.vnCache.set(t, v);
      return v;
    }

    // drawTris with glSmooth and the light on: the corner normals go to the world with the cofactor matrix of the model
    drawSmooth(t, c, colors, tuv) {
      const m = this.m, vn = this.vnormals(t), N = vn.n, flat = vn.flat, W = this.vn;
      const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7], m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
      const C0 = m5 * m10 - m6 * m9, C1 = m6 * m8 - m4 * m10, C2 = m4 * m9 - m5 * m8;
      const C3 = m9 * m2 - m10 * m1, C4 = m10 * m0 - m8 * m2, C5 = m8 * m1 - m9 * m0;
      const C6 = m1 * m6 - m2 * m5, C7 = m2 * m4 - m0 * m6, C8 = m0 * m5 - m1 * m4;
      for (let i = 0, k = 0; i < t.length; i += 9, k++) {
        const ax = t[i], ay = t[i + 1], az = t[i + 2], bx = t[i + 3], by = t[i + 4], bz = t[i + 5], cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
        let sn = null;
        if (!flat[k]) {
          for (let q = 0; q < 3; q++) {
            const x = N[i + q * 3], y = N[i + q * 3 + 1], z = N[i + q * 3 + 2];
            let nx = C0 * x + C1 * y + C2 * z, ny = C3 * x + C4 * y + C5 * z, nz = C6 * x + C7 * y + C8 * z;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (l > 0) { nx /= l; ny /= l; nz /= l; }
            W[q * 3] = nx; W[q * 3 + 1] = ny; W[q * 3 + 2] = nz;
          }
          sn = W;
        }
        this.triWorld(
          m0 * ax + m1 * ay + m2 * az + m3, m4 * ax + m5 * ay + m6 * az + m7, m8 * ax + m9 * ay + m10 * az + m11,
          m0 * bx + m1 * by + m2 * bz + m3, m4 * bx + m5 * by + m6 * bz + m7, m8 * bx + m9 * by + m10 * bz + m11,
          m0 * cx + m1 * cy + m2 * cz + m3, m4 * cx + m5 * cy + m6 * cz + m7, m8 * cx + m9 * cy + m10 * cz + m11,
          colors ? colors[k] : c, tuv, k * 6, sn);
      }
    }

    prim(name, c) { const p = this.prims[name]; this.drawTris(p.t, this.col(c, 63), null, p.uv); }

    // light (optional): 9 numbers per triangle, the r, g, b light of each corner (0 to 2), stored quantized (q / 127.5)
    // anim (optional, needs light): the same for the light of an animated source, which glMesh's k multiplies
    mkmesh(data, uvdata, lightdata, animdata) {
      if (!Array.isArray(data) || data.length % 10 !== 0 || data.length === 0) throw new Error('glMkMesh: expected groups of 10 numbers (x1,y1,z1,x2,y2,z2,x3,y3,z3,c)');
      const n = data.length / 10;
      if (n > MAX_MESH_TRIS) throw new Error('glMkMesh: too many triangles (max ' + MAX_MESH_TRIS + ')');
      if (this.meshes.length >= MAX_MESHES) throw new Error('glMkMesh: too many meshes (max ' + MAX_MESHES + ')');
      if (lightdata && lightdata.length !== n * 9) throw new Error(`glMkMesh: the light table must have 9 numbers per triangle (${n * 9}), it has ${lightdata.length}`);
      if (animdata && !lightdata) throw new Error('glMkMesh: the animated light table needs a light table');
      if (animdata && animdata.length !== n * 9) throw new Error(`glMkMesh: the animated light table must have 9 numbers per triangle (${n * 9}), it has ${animdata.length}`);
      const bytes = meshBytes(n, !!uvdata, !!lightdata, !!animdata);
      if (this.vramUsed + bytes > VRAM_LIMIT) throw new Error(`glMkMesh: out of VRAM (${(this.vramUsed / 1048576).toFixed(1)} of 64 MB used, the mesh needs ${(bytes / 1048576).toFixed(1)} MB)`);
      const t = new Float32Array(n * 9), cols = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < 9; j++) t[i * 9 + j] = num(data[i * 10 + j], 0);
        cols[i] = this.col(data[i * 10 + 9], 63);
      }
      let uv = null;
      if (uvdata) {
        if (uvdata.length !== n * 6) throw new Error(`glMkMesh: the UV table must have 6 numbers per triangle (${n * 6}), it has ${uvdata.length}`);
        uv = Float32Array.from(uvdata, v => num(v, 0));
      }
      const quant = (d) => d ? Uint8Array.from(d, v => Math.floor(Math.min(2, Math.max(0, num(v, 0))) * 127.5 + 0.5)) : null;
      const light = quant(lightdata), anim = quant(animdata);
      this.meshes.push({ t, cols, uv, light, anim });
      this.vramUsed += bytes;
      return this.meshes.length - 1;
    }

    // k: brightness of a mesh with light per vertex (0 to 4, 1 by default), or of its animated light if it has one;
    // other meshes ignore it
    mesh(id, c, k) {
      const ms = this.meshes[num(id, -1) | 0];
      if (!ms) throw new Error('no such mesh: ' + id);
      // glModel meshes with a texture always use it (and then the previous one is restored)
      const prevTex = this.tex;
      if (ms.img) this.setTexture(ms.img);
      const lk = ms.light ? Math.max(0, Math.min(4, num(k, 1))) : 1;
      if (typeof c === 'number') this.drawTris(ms.t, this.col(c, 63), null, ms.uv, ms.light, lk, ms.anim);
      else this.drawTris(ms.t, 0, ms.cols, ms.uv, ms.light, lk, ms.anim);
      this.tex = prevTex;
    }

    // glModel: builds the meshes of a cartridge model (one per frame). Returns their indices.
    model(name, op) {
      const m = (this.models || []).find(x => x.name === name);
      if (!m) throw new Error(`no such model: '${name}'` + (this.models && this.models.length ? ' (available: ' + this.models.map(x => x.name).join(', ') + ')' : ' (this cartridge has no models)'));
      if (this.meshes.length + m.frames > MAX_MESHES) throw new Error('glModel: too many meshes (max ' + MAX_MESHES + ')');
      const bytes = meshBytes(m.nt, !!m.uv) * m.frames;
      if (this.vramUsed + bytes > VRAM_LIMIT) throw new Error(`glModel: out of VRAM (${(this.vramUsed / 1048576).toFixed(1)} of 64 MB used, the model needs ${(bytes / 1048576).toFixed(1)} MB)`);
      const img = m.image ? this.images.findIndex(im => im.name === m.image) + 1 : 0;
      const ids = [], conv = new Map();
      for (const fr of R64.buildModel(m, op)) {
        // per-triangle palette colors of the model -> framebuffer format
        let cols = conv.get(fr.cols);
        if (!cols) { cols = Int32Array.from(fr.cols, i => this.pal32[i & 63]); conv.set(fr.cols, cols); }
        this.meshes.push({ t: fr.t, cols, uv: fr.uv, img: img || 0 });
        ids.push(this.meshes.length - 1);
      }
      this.vramUsed += bytes;
      return ids;
    }

    // Triangle in world coordinates: lighting, camera, clipping and raster.
    // uv (optional): array with u,v in 0..1 of the three vertices starting at uo.
    // sn (glSmooth): world normals of the 3 corners (9 numbers), or nothing for flat shading.
    // lt (light per vertex): r, g, b light of the 3 corners (9 numbers); glLit, glLight, glAmbient and sn do not apply.
    triWorld(ax, ay, az, bx, by, bz, cx, cy, cz, c, uv, uo, sn, lt) {
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const ex = this.ex, ey = this.ey, ez = this.ez;
      const facing = nx * (ex - ax) + ny * (ey - ay) + nz * (ez - az);
      const back = facing <= 0;
      if (back) {
        if (this.culling) return;
        nx = -nx; ny = -ny; nz = -nz;
      }
      // to view space
      const rx = this.rx, ry = this.ry, rz = this.rz, qx = this.ux, qy = this.uy, qz = this.uz, fx = this.fx, fy = this.fy, fz = this.fz;
      let dx = ax - ex, dy = ay - ey, dz = az - ez;
      const vax = dx * rx + dy * ry + dz * rz, vay = dx * qx + dy * qy + dz * qz, vaz = dx * fx + dy * fy + dz * fz;
      dx = bx - ex; dy = by - ey; dz = bz - ez;
      const vbx = dx * rx + dy * ry + dz * rz, vby = dx * qx + dy * qy + dz * qz, vbz = dx * fx + dy * fy + dz * fz;
      dx = cx - ex; dy = cy - ey; dz = cz - ez;
      const vcx = dx * rx + dy * ry + dz * rz, vcy = dx * qx + dy * qy + dz * qz, vcz = dx * fx + dy * fy + dz * fz;
      if (vaz < NEAR && vbz < NEAR && vcz < NEAR) return;
      if (this.fogOn && vaz > this.fogFar && vbz > this.fogFar && vcz > this.fogFar) return;

      if (lt) { this.triLight(c, uv, uo, lt, vax, vay, vaz, vbx, vby, vbz, vcx, vcy, vcz); return; }
      if (sn && this.lighting) { this.triSmooth(ax, ay, az, bx, by, bz, cx, cy, cz, c, uv, uo, sn, back, vax, vay, vaz, vbx, vby, vbz, vcx, vcy, vcz); return; }
      // light and fog of the triangle
      let k = 1, ft = 0;
      if (this.lighting) {
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        let d = (nx * this.lx + ny * this.ly + nz * this.lz) / nl;
        if (d < 0) d = 0;
        k = this.ambientK + (1 - this.ambientK) * d;
      }
      if (this.fogOn) {
        ft = ((vaz + vbz + vcz) / 3 - this.fogNear) / (this.fogFar - this.fogNear);
        ft = ft < 0 ? 0 : ft > 1 ? 1 : ft;
      }
      const tex = uv ? this.tex : null;
      let col = 0;
      if (tex) {
        // texels are lit and fogged as they are drawn (cached per triangle): k and ft go to rasterTex
        this.shK = k; this.shFt = ft;
        if (k !== 1 || ft !== 0) {
          if (tex.idx) {
            // indexed texture: its whole color list lit and fogged, one lookup per texel
            const pal = tex.pal, tbl = this.texTbl, fr = this.fogR, fg = this.fogG, fb = this.fogB;
            for (let i = 0; i < pal.length; i++) {
              const c = pal[i], r = (c & 255) * k, g = ((c >>> 8) & 255) * k, b = ((c >>> 16) & 255) * k;
              tbl[i] = ((c & 0xFF000000) | (((b + (fb - b) * ft) | 0) << 16) | (((g + (fg - g) * ft) | 0) << 8) | ((r + (fr - r) * ft) | 0));
            }
          } else this.nextGen();
        }
      } else {
        // c: color in framebuffer format; lighting and fog change only the RGB
        let r = (c & 255) * k, g = ((c >>> 8) & 255) * k, b = ((c >>> 16) & 255) * k;
        r += (this.fogR - r) * ft; g += (this.fogG - g) * ft; b += (this.fogB - b) * ft;
        col = (c & 0xFF000000) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
      }
      this.tris++;
      if (!tex && !(col >>> 24)) return;   // fully transparent: nothing is drawn

      // texture coordinates in texels (includes repetition)
      let ua = 0, va = 0, ub = 0, vb = 0, uc = 0, vc = 0;
      if (tex) {
        const su = tex.rw * tex.ru, sv = tex.rh * tex.rv;
        ua = uv[uo] * su; va = uv[uo + 1] * sv; ub = uv[uo + 2] * su; vb = uv[uo + 3] * sv; uc = uv[uo + 4] * su; vc = uv[uo + 5] * sv;
      }

      const f = this.focal, hw = this.w / 2, hh = this.h / 2;
      if (vaz >= NEAR && vbz >= NEAR && vcz >= NEAR) {
        const wa = 1 / vaz, wb = 1 / vbz, wc = 1 / vcz;
        if (tex) {
          this.rasterTex(
            hw + vax * f * wa, hh - vay * f * wa, wa, ua * wa, va * wa,
            hw + vbx * f * wb, hh - vby * f * wb, wb, ub * wb, vb * wb,
            hw + vcx * f * wc, hh - vcy * f * wc, wc, uc * wc, vc * wc, tex);
        } else {
          this.raster(hw + vax * f * wa, hh - vay * f * wa, wa, hw + vbx * f * wb, hh - vby * f * wb, wb, hw + vcx * f * wc, hh - vcy * f * wc, wc, col, false);
        }
        return;
      }
      // Clipping against the near plane (Sutherland-Hodgman, 1 plane), also interpolating u, v
      const inV = [[vax, vay, vaz, ua, va], [vbx, vby, vbz, ub, vb], [vcx, vcy, vcz, uc, vc]];
      const out = [];
      for (let i = 0; i < 3; i++) {
        const A = inV[i], B = inV[(i + 1) % 3];
        const ain = A[2] >= NEAR, bin = B[2] >= NEAR;
        if (ain) out.push(A);
        if (ain !== bin) {
          const t = (NEAR - A[2]) / (B[2] - A[2]);
          out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, NEAR, A[3] + (B[3] - A[3]) * t, A[4] + (B[4] - A[4]) * t]);
        }
      }
      const P = out.map(v => { const w = 1 / v[2]; return [hw + v[0] * f * w, hh - v[1] * f * w, w, v[3] * w, v[4] * w]; });
      for (let i = 1; i + 1 < P.length; i++) {
        const A = P[0], B = P[i], C = P[i + 1];
        if (tex) this.rasterTex(A[0], A[1], A[2], A[3], A[4], B[0], B[1], B[2], B[3], B[4], C[0], C[1], C[2], C[3], C[4], tex);
        else this.raster(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], col, false);
      }
    }

    // Gouraud triangle (glSmooth): light per corner, k = ambient + (1 - ambient) * max(0, n·L), with the corner normals
    // negated when the face is seen from behind; fog per face, as in flat shading. Untextured: k is interpolated in screen
    // space; textured: with the same perspective correction as u, v.
    triSmooth(ax, ay, az, bx, by, bz, cx, cy, cz, c, uv, uo, sn, back, vax, vay, vaz, vbx, vby, vbz, vcx, vcy, vcz) {
      const amb = this.ambientK, lx = this.lx, ly = this.ly, lz = this.lz, sg = back ? -1 : 1;
      let d = sg * (sn[0] * lx + sn[1] * ly + sn[2] * lz);
      const ka = amb + (1 - amb) * (d > 0 ? d : 0);
      d = sg * (sn[3] * lx + sn[4] * ly + sn[5] * lz);
      const kb = amb + (1 - amb) * (d > 0 ? d : 0);
      d = sg * (sn[6] * lx + sn[7] * ly + sn[8] * lz);
      const kc = amb + (1 - amb) * (d > 0 ? d : 0);
      let ft = 0;
      if (this.fogOn) {
        ft = ((vaz + vbz + vcz) / 3 - this.fogNear) / (this.fogFar - this.fogNear);
        ft = ft < 0 ? 0 : ft > 1 ? 1 : ft;
      }
      const tex = uv ? this.tex : null;
      this.tris++;
      if (!tex && !(c >>> 24)) return;   // fully transparent: nothing is drawn
      let ua = 0, va = 0, ub = 0, vb = 0, uc = 0, vc = 0;
      if (tex) {
        const su = tex.rw * tex.ru, sv = tex.rh * tex.rv;
        ua = uv[uo] * su; va = uv[uo + 1] * sv; ub = uv[uo + 2] * su; vb = uv[uo + 3] * sv; uc = uv[uo + 4] * su; vc = uv[uo + 5] * sv;
      }
      const f = this.focal, hw = this.w / 2, hh = this.h / 2;
      if (vaz >= NEAR && vbz >= NEAR && vcz >= NEAR) {
        const wa = 1 / vaz, wb = 1 / vbz, wc = 1 / vcz;
        if (tex) this.rasterTexSmooth(
          hw + vax * f * wa, hh - vay * f * wa, wa, ua * wa, va * wa, ka * wa,
          hw + vbx * f * wb, hh - vby * f * wb, wb, ub * wb, vb * wb, kb * wb,
          hw + vcx * f * wc, hh - vcy * f * wc, wc, uc * wc, vc * wc, kc * wc, tex, ft);
        else this.rasterSmooth(hw + vax * f * wa, hh - vay * f * wa, wa, ka, hw + vbx * f * wb, hh - vby * f * wb, wb, kb,
          hw + vcx * f * wc, hh - vcy * f * wc, wc, kc, c, ft);
        return;
      }
      // near-plane clipping, also interpolating u, v and k (in view space, like u, v)
      const inV = [[vax, vay, vaz, ua, va, ka], [vbx, vby, vbz, ub, vb, kb], [vcx, vcy, vcz, uc, vc, kc]];
      const out = [];
      for (let i = 0; i < 3; i++) {
        const A = inV[i], B = inV[(i + 1) % 3];
        const ain = A[2] >= NEAR, bin = B[2] >= NEAR;
        if (ain) out.push(A);
        if (ain !== bin) {
          const t = (NEAR - A[2]) / (B[2] - A[2]);
          out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, NEAR, A[3] + (B[3] - A[3]) * t, A[4] + (B[4] - A[4]) * t, A[5] + (B[5] - A[5]) * t]);
        }
      }
      const P = out.map(v => { const w = 1 / v[2]; return [hw + v[0] * f * w, hh - v[1] * f * w, w, v[3] * w, v[4] * w, v[5]]; });
      for (let i = 1; i + 1 < P.length; i++) {
        const A = P[0], B = P[i], C = P[i + 1];
        if (tex) this.rasterTexSmooth(A[0], A[1], A[2], A[3], A[4], A[5] * A[2], B[0], B[1], B[2], B[3], B[4], B[5] * B[2], C[0], C[1], C[2], C[3], C[4], C[5] * C[2], tex, ft);
        else this.rasterSmooth(A[0], A[1], A[2], A[5], B[0], B[1], B[2], B[5], C[0], C[1], C[2], C[5], c, ft);
      }
    }

    // Untextured Gouraud: like raster, with k (the light) interpolated in screen space exactly like w.
    // Each pixel: r = (c & 255) * k; r += (fog - r) * ft; then truncated (as the flat color of a triangle).
    rasterSmooth(x0, y0, w0, k0, x1, y1, w1, k1, x2, y2, w2, k2, c, ft) {
      let t;
      if (y1 < y0) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = w0; w0 = w1; w1 = t; t = k0; k0 = k1; k1 = t; }
      if (y2 < y0) { t = x0; x0 = x2; x2 = t; t = y0; y0 = y2; y2 = t; t = w0; w0 = w2; w2 = t; t = k0; k0 = k2; k2 = t; }
      if (y2 < y1) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = w1; w1 = w2; w2 = t; t = k1; k1 = k2; k2 = t; }
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      if (Math.max(x0, x1, x2) < 0 || Math.min(x0, x1, x2) >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const fb = this.fb, zb = this.zb, a = c >>> 24, opaque = a === 255, A = c & 0xFF000000;
      const cr = c & 255, cg = (c >>> 8) & 255, cb = (c >>> 16) & 255, fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, ka = k0 + (k2 - k0) * ta;
        let xb, wb, kb;
        if (yc < y1) { const s = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * s; wb = w0 + (w1 - w0) * s; kb = k0 + (k1 - k0) * s; }
        else { const s = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * s; wb = w1 + (w2 - w1) * s; kb = k1 + (k2 - k1) * s; }
        if (xa > xb) { t = xa; xa = xb; xb = t; t = wa; wa = wb; wb = t; t = ka; ka = kb; kb = t; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        let i = y * W + xs;
        const iend = y * W + xe;
        const span = xb - xa;
        const dw = span > 0 ? (wb - wa) / span : 0, dk = span > 0 ? (kb - ka) / span : 0;
        const off = xs + 0.5 - xa;
        let w = wa + off * dw, k = ka + off * dk;
        for (; i < iend; i++, w += dw, k += dk) {
          if (w > zb[i]) {
            zb[i] = w;
            let r = cr * k, g = cg * k, b = cb * k;
            r += (fr - r) * ft; g += (fg - g) * ft; b += (fbl - b) * ft;
            const col = A | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
            fb[i] = opaque ? col : blend(fb[i], col, a);
          }
        }
      }
    }

    // Textured Gouraud: like rasterTex, with p = k*w interpolated like s, t; k = p / w at the ends of each 16-pixel
    // stretch and linear in between (like u, v). Each texel: r = (c & 255) * k; r += (fog - r) * ft; truncated.
    rasterTexSmooth(x0, y0, w0, s0, t0, p0, x1, y1, w1, s1, t1, p1, x2, y2, w2, s2, t2, p2, tex, FT) {
      let q;
      if (y1 < y0) { q = x0; x0 = x1; x1 = q; q = y0; y0 = y1; y1 = q; q = w0; w0 = w1; w1 = q; q = s0; s0 = s1; s1 = q; q = t0; t0 = t1; t1 = q; q = p0; p0 = p1; p1 = q; }
      if (y2 < y0) { q = x0; x0 = x2; x2 = q; q = y0; y0 = y2; y2 = q; q = w0; w0 = w2; w2 = q; q = s0; s0 = s2; s2 = q; q = t0; t0 = t2; t2 = q; q = p0; p0 = p2; p2 = q; }
      if (y2 < y1) { q = x1; x1 = x2; x2 = q; q = y1; y1 = y2; y2 = q; q = w1; w1 = w2; w2 = q; q = s1; s1 = s2; s2 = q; q = t1; t1 = t2; t2 = q; q = p1; p1 = p2; p2 = q; }
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      if (Math.max(x0, x1, x2) < 0 || Math.min(x0, x1, x2) >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const fb = this.fb, zb = this.zb;
      const px = tex.px, iw = tex.iw, rx = tex.rx, ry = tex.ry, rw = tex.rw, rh = tex.rh, pow2 = tex.pow2;
      const fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const mw = rw - 1, mh = rh - 1;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, sa = s0 + (s2 - s0) * ta, qa = t0 + (t2 - t0) * ta, pa = p0 + (p2 - p0) * ta;
        let xb, wb, sb, qb, pb;
        if (yc < y1) {
          const k = dy01 > 0 ? (yc - y0) / dy01 : 0;
          xb = x0 + (x1 - x0) * k; wb = w0 + (w1 - w0) * k; sb = s0 + (s1 - s0) * k; qb = t0 + (t1 - t0) * k; pb = p0 + (p1 - p0) * k;
        } else {
          const k = dy12 > 0 ? (yc - y1) / dy12 : 1;
          xb = x1 + (x2 - x1) * k; wb = w1 + (w2 - w1) * k; sb = s1 + (s2 - s1) * k; qb = t1 + (t2 - t1) * k; pb = p1 + (p2 - p1) * k;
        }
        if (xa > xb) { q = xa; xa = xb; xb = q; q = wa; wa = wb; wb = q; q = sa; sa = sb; sb = q; q = qa; qa = qb; qb = q; q = pa; pa = pb; pb = q; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        const span = xb - xa;
        const inv = span > 0 ? 1 / span : 0;
        const dw = (wb - wa) * inv, ds = (sb - sa) * inv, dq = (qb - qa) * inv, dp = (pb - pa) * inv;
        const off = xs + 0.5 - xa;
        let w = wa + off * dw, ss = sa + off * ds, tt = qa + off * dq, pp = pa + off * dp;
        let i = y * W + xs;
        let u0 = ss / w, v0 = tt / w, k0 = pp / w;
        for (let x = xs; x < xe;) {
          const n = Math.min(16, xe - x);
          const w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n, p1n = pp + dp * n;
          const u1 = s1n / w1n, v1 = t1n / w1n, k1 = p1n / w1n;
          const du = (u1 - u0) / n, dv = (v1 - v0) / n, dk = (k1 - k0) / n;
          let u = u0, v = v0, k = k0, ww = w;
          for (let e = i + n; i < e; i++, u += du, v += dv, k += dk, ww += dw) {
            if (ww > zb[i]) {
              let tu = Math.floor(u), tv = Math.floor(v);
              if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
              const c = px[(ry + tv) * iw + rx + tu];
              const a = c >>> 24;
              if (!a) continue;
              let r = (c & 255) * k, g = ((c >>> 8) & 255) * k, b = ((c >>> 16) & 255) * k;
              r += (fr - r) * FT; g += (fg - g) * FT; b += (fbl - b) * FT;
              const lit = (c & 0xFF000000) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
              zb[i] = ww;
              fb[i] = a === 255 ? lit : blend(fb[i], lit, a);
            }
          }
          x += n; w = w1n; ss = s1n; tt = t1n; pp = p1n; u0 = u1; v0 = v1; k0 = k1;
        }
      }
    }

    // Triangle with light per vertex (glMkMesh with a light table): like triSmooth, with three lights (r, g, b) per corner
    // instead of one k. Fog per face. Untextured: the lights are interpolated in screen space; textured: with the same
    // perspective correction as u, v.
    triLight(c, uv, uo, lt, vax, vay, vaz, vbx, vby, vbz, vcx, vcy, vcz) {
      let ft = 0;
      if (this.fogOn) {
        ft = ((vaz + vbz + vcz) / 3 - this.fogNear) / (this.fogFar - this.fogNear);
        ft = ft < 0 ? 0 : ft > 1 ? 1 : ft;
      }
      const tex = uv ? this.tex : null;
      this.tris++;
      if (!tex && !(c >>> 24)) return;   // fully transparent: nothing is drawn
      let ua = 0, va = 0, ub = 0, vb = 0, uc = 0, vc = 0;
      if (tex) {
        const su = tex.rw * tex.ru, sv = tex.rh * tex.rv;
        ua = uv[uo] * su; va = uv[uo + 1] * sv; ub = uv[uo + 2] * su; vb = uv[uo + 3] * sv; uc = uv[uo + 4] * su; vc = uv[uo + 5] * sv;
      }
      const f = this.focal, hw = this.w / 2, hh = this.h / 2;
      // vertices: x, y, w, then u*w, v*w, r*w, g*w, b*w (textured) or r, g, b (untextured)
      const A = this.lvA || (this.lvA = new Float64Array(8)), B = this.lvB || (this.lvB = new Float64Array(8)), C = this.lvC || (this.lvC = new Float64Array(8));
      const vtx = (o, x, y, z, u, v, r, g, b) => {
        const w = 1 / z;
        o[0] = hw + x * f * w; o[1] = hh - y * f * w; o[2] = w;
        if (tex) { o[3] = u * w; o[4] = v * w; o[5] = r * w; o[6] = g * w; o[7] = b * w; } else { o[5] = r; o[6] = g; o[7] = b; }
      };
      if (vaz >= NEAR && vbz >= NEAR && vcz >= NEAR) {
        vtx(A, vax, vay, vaz, ua, va, lt[0], lt[1], lt[2]);
        vtx(B, vbx, vby, vbz, ub, vb, lt[3], lt[4], lt[5]);
        vtx(C, vcx, vcy, vcz, uc, vc, lt[6], lt[7], lt[8]);
        if (tex) this.rasterTexLight(A, B, C, tex, ft); else this.rasterLight(A, B, C, c, ft);
        return;
      }
      // near-plane clipping, also interpolating u, v and the lights (in view space, like u, v)
      const inV = [[vax, vay, vaz, ua, va, lt[0], lt[1], lt[2]], [vbx, vby, vbz, ub, vb, lt[3], lt[4], lt[5]], [vcx, vcy, vcz, uc, vc, lt[6], lt[7], lt[8]]];
      const out = [];
      for (let i = 0; i < 3; i++) {
        const P = inV[i], Q = inV[(i + 1) % 3];
        const ain = P[2] >= NEAR, bin = Q[2] >= NEAR;
        if (ain) out.push(P);
        if (ain !== bin) {
          const t = (NEAR - P[2]) / (Q[2] - P[2]);
          const o = []; for (let j = 0; j < 8; j++) o.push(P[j] + (Q[j] - P[j]) * t);
          o[2] = NEAR;
          out.push(o);
        }
      }
      for (let i = 1; i + 1 < out.length; i++) {
        const P = out[0], Q = out[i], S = out[i + 1];
        vtx(A, P[0], P[1], P[2], P[3], P[4], P[5], P[6], P[7]);
        vtx(B, Q[0], Q[1], Q[2], Q[3], Q[4], Q[5], Q[6], Q[7]);
        vtx(C, S[0], S[1], S[2], S[3], S[4], S[5], S[6], S[7]);
        if (tex) this.rasterTexLight(A, B, C, tex, ft); else this.rasterLight(A, B, C, c, ft);
      }
    }

    // sorts 3 vertices (arrays) by y
    static by3(a, b, c) {
      let t;
      if (b[1] < a[1]) { t = a; a = b; b = t; }
      if (c[1] < a[1]) { t = a; a = c; c = t; }
      if (c[1] < b[1]) { t = b; b = c; c = t; }
      return [a, b, c];
    }

    // Untextured light per vertex: like rasterSmooth with three lights. Each pixel, per channel:
    // v = base * L; v = min(255, v); v += (fog - v) * ft; truncated.
    rasterLight(P0, P1, P2, c, ft) {
      const [V0, V1, V2] = GPU.by3(P0, P1, P2);
      const x0 = V0[0], y0 = V0[1], w0 = V0[2], x1 = V1[0], y1 = V1[1], w1 = V1[2], x2 = V2[0], y2 = V2[1], w2 = V2[2];
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      if (Math.max(x0, x1, x2) < 0 || Math.min(x0, x1, x2) >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const r0 = V0[5], g0 = V0[6], b0 = V0[7], r1 = V1[5], g1 = V1[6], b1 = V1[7], r2 = V2[5], g2 = V2[6], b2 = V2[7];
      const fb = this.fb, zb = this.zb, a = c >>> 24, opaque = a === 255, A = c & 0xFF000000;
      const cr = c & 255, cg = (c >>> 8) & 255, cb = (c >>> 16) & 255, fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      let t;
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, ra = r0 + (r2 - r0) * ta, ga = g0 + (g2 - g0) * ta, ba = b0 + (b2 - b0) * ta;
        let xb, wb, rb, gb, bb;
        if (yc < y1) { const s = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * s; wb = w0 + (w1 - w0) * s; rb = r0 + (r1 - r0) * s; gb = g0 + (g1 - g0) * s; bb = b0 + (b1 - b0) * s; }
        else { const s = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * s; wb = w1 + (w2 - w1) * s; rb = r1 + (r2 - r1) * s; gb = g1 + (g2 - g1) * s; bb = b1 + (b2 - b1) * s; }
        if (xa > xb) { t = xa; xa = xb; xb = t; t = wa; wa = wb; wb = t; t = ra; ra = rb; rb = t; t = ga; ga = gb; gb = t; t = ba; ba = bb; bb = t; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        let i = y * W + xs;
        const iend = y * W + xe;
        const span = xb - xa;
        const dw = span > 0 ? (wb - wa) / span : 0, dr = span > 0 ? (rb - ra) / span : 0, dg = span > 0 ? (gb - ga) / span : 0, db = span > 0 ? (bb - ba) / span : 0;
        const off = xs + 0.5 - xa;
        let w = wa + off * dw, kr = ra + off * dr, kg = ga + off * dg, kb = ba + off * db;
        for (; i < iend; i++, w += dw, kr += dr, kg += dg, kb += db) {
          if (w > zb[i]) {
            zb[i] = w;
            let r = cr * kr, g = cg * kg, b = cb * kb;
            if (r > 255) r = 255; if (g > 255) g = 255; if (b > 255) b = 255;
            r += (fr - r) * ft; g += (fg - g) * ft; b += (fbl - b) * ft;
            const col = A | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
            fb[i] = opaque ? col : blend(fb[i], col, a);
          }
        }
      }
    }

    // Textured light per vertex: like rasterTexSmooth with three lights, each carried as L*w and divided by w at the
    // ends of each 16-pixel stretch. Each texel, per channel: v = texel * L; v = min(255, v); v += (fog - v) * ft; truncated.
    rasterTexLight(P0, P1, P2, tex, FT) {
      const [V0, V1, V2] = GPU.by3(P0, P1, P2);
      const x0 = V0[0], y0 = V0[1], w0 = V0[2], x1 = V1[0], y1 = V1[1], w1 = V1[2], x2 = V2[0], y2 = V2[1], w2 = V2[2];
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      if (Math.max(x0, x1, x2) < 0 || Math.min(x0, x1, x2) >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const fb = this.fb, zb = this.zb;
      const px = tex.px, iw = tex.iw, rx = tex.rx, ry = tex.ry, rw = tex.rw, rh = tex.rh, pow2 = tex.pow2;
      const fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const mw = rw - 1, mh = rh - 1;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      // per vertex: s, t, r, g, b (all already multiplied by w)
      const E = this.ltE || (this.ltE = new Float64Array(6)), F = this.ltF || (this.ltF = new Float64Array(6));
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta;
        E[0] = w0 + (w2 - w0) * ta;
        for (let j = 1; j < 6; j++) E[j] = V0[2 + j] + (V2[2 + j] - V0[2 + j]) * ta;
        let xb;
        if (yc < y1) {
          const k = dy01 > 0 ? (yc - y0) / dy01 : 0;
          xb = x0 + (x1 - x0) * k; F[0] = w0 + (w1 - w0) * k;
          for (let j = 1; j < 6; j++) F[j] = V0[2 + j] + (V1[2 + j] - V0[2 + j]) * k;
        } else {
          const k = dy12 > 0 ? (yc - y1) / dy12 : 1;
          xb = x1 + (x2 - x1) * k; F[0] = w1 + (w2 - w1) * k;
          for (let j = 1; j < 6; j++) F[j] = V1[2 + j] + (V2[2 + j] - V1[2 + j]) * k;
        }
        let L = E, Rr = F;
        if (xa > xb) { const q = xa; xa = xb; xb = q; L = F; Rr = E; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        const span = xb - xa;
        const inv = span > 0 ? 1 / span : 0;
        const dw = (Rr[0] - L[0]) * inv, ds = (Rr[1] - L[1]) * inv, dq = (Rr[2] - L[2]) * inv;
        const dpr = (Rr[3] - L[3]) * inv, dpg = (Rr[4] - L[4]) * inv, dpb = (Rr[5] - L[5]) * inv;
        const off = xs + 0.5 - xa;
        let w = L[0] + off * dw, ss = L[1] + off * ds, tt = L[2] + off * dq;
        let pr = L[3] + off * dpr, pg = L[4] + off * dpg, pb = L[5] + off * dpb;
        let i = y * W + xs;
        let u0 = ss / w, v0 = tt / w, kr0 = pr / w, kg0 = pg / w, kb0 = pb / w;
        for (let x = xs; x < xe;) {
          const n = Math.min(16, xe - x);
          const w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n, r1n = pr + dpr * n, g1n = pg + dpg * n, b1n = pb + dpb * n;
          const u1 = s1n / w1n, v1 = t1n / w1n, kr1 = r1n / w1n, kg1 = g1n / w1n, kb1 = b1n / w1n;
          const du = (u1 - u0) / n, dv = (v1 - v0) / n, dkr = (kr1 - kr0) / n, dkg = (kg1 - kg0) / n, dkb = (kb1 - kb0) / n;
          let u = u0, v = v0, kr = kr0, kg = kg0, kb = kb0, ww = w;
          for (let e = i + n; i < e; i++, u += du, v += dv, kr += dkr, kg += dkg, kb += dkb, ww += dw) {
            if (ww > zb[i]) {
              let tu = Math.floor(u), tv = Math.floor(v);
              if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
              const c = px[(ry + tv) * iw + rx + tu];
              const a = c >>> 24;
              if (!a) continue;
              let r = (c & 255) * kr, g = ((c >>> 8) & 255) * kg, b = ((c >>> 16) & 255) * kb;
              if (r > 255) r = 255; if (g > 255) g = 255; if (b > 255) b = 255;
              r += (fr - r) * FT; g += (fg - g) * FT; b += (fbl - b) * FT;
              const lit = (c & 0xFF000000) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
              zb[i] = ww;
              fb[i] = a === 255 ? lit : blend(fb[i], lit, a);
            }
          }
          x += n; w = w1n; ss = s1n; tt = t1n; pr = r1n; pg = g1n; pb = b1n; u0 = u1; v0 = v1; kr0 = kr1; kg0 = kg1; kb0 = kb1;
        }
      }
    }

    // Scanline rasterizer with z-buffer (w = 1/z, larger = closer)
    raster(x0, y0, w0, x1, y1, w1, x2, y2, w2, col, noZ) {
      let t;
      if (y1 < y0) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = w0; w0 = w1; w1 = t; }
      if (y2 < y0) { t = x0; x0 = x2; x2 = t; t = y0; y0 = y2; y2 = t; t = w0; w0 = w2; w2 = t; }
      if (y2 < y1) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = w1; w1 = w2; w2 = t; }
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      const minx = Math.min(x0, x1, x2), maxx = Math.max(x0, x1, x2);
      if (maxx < 0 || minx >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const fb = this.fb, zb = this.zb, a = col >>> 24, opaque = a === 255;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta;
        let xb, wb;
        if (yc < y1) { const s = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * s; wb = w0 + (w1 - w0) * s; }
        else { const s = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * s; wb = w1 + (w2 - w1) * s; }
        if (xa > xb) { t = xa; xa = xb; xb = t; t = wa; wa = wb; wb = t; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        let i = y * W + xs;
        const iend = y * W + xe;
        if (noZ) {
          if (opaque) fb.fill(col, i, iend);
          else for (; i < iend; i++) fb[i] = blend(fb[i], col, a);
          continue;
        }
        const span = xb - xa;
        const dw = span > 0 ? (wb - wa) / span : 0;
        let w = wa + (xs + 0.5 - xa) * dw;
        if (opaque) {
          for (; i < iend; i++, w += dw) {
            if (w > zb[i]) { zb[i] = w; fb[i] = col; }
          }
        } else {
          for (; i < iend; i++, w += dw) {
            if (w > zb[i]) { zb[i] = w; fb[i] = blend(fb[i], col, a); }
          }
        }
      }
    }

    // Textured rasterizer. Each vertex: x, y, w (=1/z), u*w, v*w.
    // Perspective-correct every 16 pixels with linear interpolation in between (like Quake).
    rasterTex(x0, y0, w0, s0, t0, x1, y1, w1, s1, t1, x2, y2, w2, s2, t2, tex) {
      let q;
      if (y1 < y0) { q = x0; x0 = x1; x1 = q; q = y0; y0 = y1; y1 = q; q = w0; w0 = w1; w1 = q; q = s0; s0 = s1; s1 = q; q = t0; t0 = t1; t1 = q; }
      if (y2 < y0) { q = x0; x0 = x2; x2 = q; q = y0; y0 = y2; y2 = q; q = w0; w0 = w2; w2 = q; q = s0; s0 = s2; s2 = q; q = t0; t0 = t2; t2 = q; }
      if (y2 < y1) { q = x1; x1 = x2; x2 = q; q = y1; y1 = y2; y2 = q; q = w1; w1 = w2; w2 = q; q = s1; s1 = s2; s2 = q; q = t1; t1 = t2; t2 = q; }
      const W = this.w, H = this.h;
      if (y2 < 0 || y0 >= H) return;
      if (Math.max(x0, x1, x2) < 0 || Math.min(x0, x1, x2) >= W) return;
      const dy02 = y2 - y0;
      if (!(dy02 > 0)) return;
      const fb = this.fb, zb = this.zb;
      const px = tex.px, iw = tex.iw, rx = tex.rx, ry = tex.ry, rw = tex.rw, rh = tex.rh, pow2 = tex.pow2;
      // light and fog of the texels: out = (int)(c*k + (fog - c*k)*ft) per channel, cached by texel value
      const K = this.shK, FT = this.shFt, shade = K !== 1 || FT !== 0;
      const tidx = shade ? tex.idx : null, tbl = this.texTbl;
      const fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const cK = this.tcK, cV = this.tcV, cG = this.tcG, gen = this.tcGen;
      const mw = rw - 1, mh = rh - 1;
      const ys = Math.max(0, Math.ceil(y0 - 0.5)), ye = Math.min(H, Math.ceil(y2 - 0.5));
      const dy01 = y1 - y0, dy12 = y2 - y1;
      for (let y = ys; y < ye; y++) {
        const yc = y + 0.5;
        const ta = (yc - y0) / dy02;
        let xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, sa = s0 + (s2 - s0) * ta, qa = t0 + (t2 - t0) * ta;
        let xb, wb, sb, qb;
        if (yc < y1) {
          const k = dy01 > 0 ? (yc - y0) / dy01 : 0;
          xb = x0 + (x1 - x0) * k; wb = w0 + (w1 - w0) * k; sb = s0 + (s1 - s0) * k; qb = t0 + (t1 - t0) * k;
        } else {
          const k = dy12 > 0 ? (yc - y1) / dy12 : 1;
          xb = x1 + (x2 - x1) * k; wb = w1 + (w2 - w1) * k; sb = s1 + (s2 - s1) * k; qb = t1 + (t2 - t1) * k;
        }
        if (xa > xb) { q = xa; xa = xb; xb = q; q = wa; wa = wb; wb = q; q = sa; sa = sb; sb = q; q = qa; qa = qb; qb = q; }
        let xs = Math.ceil(xa - 0.5), xe = Math.ceil(xb - 0.5);
        if (xs < 0) xs = 0;
        if (xe > W) xe = W;
        if (xs >= xe) continue;
        const span = xb - xa;
        const inv = span > 0 ? 1 / span : 0;
        const dw = (wb - wa) * inv, ds = (sb - sa) * inv, dq = (qb - qa) * inv;
        const off = xs + 0.5 - xa;
        let w = wa + off * dw, ss = sa + off * ds, tt = qa + off * dq;
        let i = y * W + xs;
        let u0 = ss / w, v0 = tt / w;
        for (let x = xs; x < xe;) {
          const n = Math.min(16, xe - x);
          const w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n;
          const u1 = s1n / w1n, v1 = t1n / w1n;
          const du = (u1 - u0) / n, dv = (v1 - v0) / n;
          let u = u0, v = v0, ww = w;
          for (let e = i + n; i < e; i++, u += du, v += dv, ww += dw) {
            if (ww > zb[i]) {
              let tu = Math.floor(u), tv = Math.floor(v);
              if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
              let c;
              if (tidx) {
                c = tbl[tidx[(ry + tv) * iw + rx + tu]];
              } else {
                c = px[(ry + tv) * iw + rx + tu];
              }
              const a = c >>> 24;
              if (!a) continue;
              if (shade && !tidx) {
                const h = Math.imul(c, -1640531535) >>> 24;
                if (cG[h] === gen && cK[h] === c) c = cV[h];
                else {
                  const r = (c & 255) * K, g = ((c >>> 8) & 255) * K, b = ((c >>> 16) & 255) * K;
                  const lit = ((c & 0xFF000000) | (((b + (fbl - b) * FT) | 0) << 16) | (((g + (fg - g) * FT) | 0) << 8) | ((r + (fr - r) * FT) | 0));
                  cK[h] = c; cV[h] = lit; cG[h] = gen; c = lit;
                }
              }
              zb[i] = ww;
              fb[i] = a === 255 ? c : blend(fb[i], c, a);
            }
          }
          x += n; w = w1n; ss = s1n; tt = t1n; u0 = u1; v0 = v1;
        }
      }
    }

    toView(x, y, z) {
      const m = this.m;
      const wx = m[0] * x + m[1] * y + m[2] * z + m[3];
      const wy = m[4] * x + m[5] * y + m[6] * z + m[7];
      const wz = m[8] * x + m[9] * y + m[10] * z + m[11];
      const dx = wx - this.ex, dy = wy - this.ey, dz = wz - this.ez;
      return [dx * this.rx + dy * this.ry + dz * this.rz, dx * this.ux + dy * this.uy + dz * this.uz, dx * this.fx + dy * this.fy + dz * this.fz];
    }

    proj(x, y, z) {
      const v = this.toView(num(x, 0), num(y, 0), num(z, 0));
      if (v[2] < NEAR) return null;
      return [this.w / 2 + v[0] * this.focal / v[2], this.h / 2 - v[1] * this.focal / v[2], v[2]];
    }

    line3(x0, y0, z0, x1, y1, z1, c) {
      this.sent++;
      let a = this.toView(num(x0, 0), num(y0, 0), num(z0, 0));
      let b = this.toView(num(x1, 0), num(y1, 0), num(z1, 0));
      if (a[2] < NEAR && b[2] < NEAR) return;
      if (a[2] < NEAR || b[2] < NEAR) {
        if (a[2] < NEAR) { const t = a; a = b; b = t; }
        const t = (NEAR - a[2]) / (b[2] - a[2]);
        b = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR];
      }
      const f = this.focal, hw = this.w / 2, hh = this.h / 2;
      const ax = hw + a[0] * f / a[2], ay = hh - a[1] * f / a[2], aw = 1 / a[2];
      const bx = hw + b[0] * f / b[2], by = hh - b[1] * f / b[2], bw = 1 / b[2];
      const steps = Math.min(2048, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))) + 1);
      const col = this.col(c), W = this.w, H = this.h, fb = this.fb, zb = this.zb;
      const al = col >>> 24, opaque = al === 255;
      if (!al) return;
      if (this.hw) {
        this.flush2d();
        this.hw.line3([num(x0, 0), num(y0, 0), num(z0, 0)], [num(x1, 0), num(y1, 0), num(z1, 0)], col);
        return;
      }
      let last = -1;
      for (let i = 0; i < steps; i++) {
        const t = steps > 1 ? i / (steps - 1) : 0;
        const px = Math.floor(ax + (bx - ax) * t), py = Math.floor(ay + (by - ay) * t);
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const w = aw + (bw - aw) * t, k = py * W + px;
        if (opaque) { if (w >= zb[k]) { zb[k] = w; fb[k] = col; } continue; }
        if (k === last) continue;   // translucent: each pixel once (the first sample)
        last = k;
        if (w >= zb[k]) { zb[k] = w; fb[k] = blend(fb[k], col, al); }
      }
    }

    spr3(id, x, y, z, size) {
      const s = this.sprites[num(id, -1) | 0];
      if (!s) return;
      this.bill(s, 0, 0, s.w, s.h, x, y, z, size);
    }
    tile3(ref, n, x, y, z, size) {
      const im = this.img(ref);
      const [sx, sy] = this.cell(im, n);
      this.bill(im, sx, sy, im.cw, im.ch, x, y, z, size);
    }

    // Billboard: image region that always faces the camera, with z-buffer and fog
    bill(s, rx, ry, rw, rh, x, y, z, size) {
      this.sent += 2;
      const v = this.toView(num(x, 0), num(y, 0), num(z, 0));
      if (v[2] < NEAR) return;
      if (this.fogOn && v[2] > this.fogFar) return;
      const f = this.focal / v[2];
      const sw = num(size, 1) * f, sh = sw * rh / rw;
      if (sw < 0.5 || sw > 4096) return;
      const cx = this.w / 2 + v[0] * f, cy = this.h / 2 - v[1] * f;
      const x0 = Math.round(cx - sw / 2), y0 = Math.round(cy - sh / 2);
      const x1 = Math.round(cx + sw / 2), y1 = Math.round(cy + sh / 2);
      if (x1 <= x0 || y1 <= y0) return;
      const w = 1 / v[2], W = this.w, H = this.h, fb = this.fb, zb = this.zb;
      let fogT = 0;
      if (this.fogOn) fogT = Math.max(0, Math.min(1, (v[2] - this.fogNear) / (this.fogFar - this.fogNear)));
      if (this.hw) { this.flush2d(); this.hw.billboard(s, rx, ry, rw, rh, x0, y0, x1, y1, v[2], fogT); return; }
      // fog per texel: out = (int)(c + (fog - c)*fogT); a table for images with few colors, otherwise cached by texel value
      const fr = this.fogR, fg = this.fogG, fbl = this.fogB;
      const tidx = fogT > 0 ? s.idx : null, tbl = this.texTbl;
      if (tidx) {
        const pal = s.pal;
        for (let i = 0; i < pal.length; i++) {
          const c = pal[i], r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
          tbl[i] = (c & 0xFF000000) | (((b + (fbl - b) * fogT) | 0) << 16) | (((g + (fg - g) * fogT) | 0) << 8) | ((r + (fr - r) * fogT) | 0);
        }
      }
      const fog = fogT > 0 && !tidx, gen = fog ? this.nextGen() : 0, cK = this.tcK, cV = this.tcV, cG = this.tcG;
      const px = s.px, iw = s.w;
      if (s.solid && !fog) {     // fast path: only opaque or transparent texels, without fog or fogged by the table
        const src = tidx ? tidx : px, map = tidx ? tbl : null;
        for (let py = Math.max(0, y0); py < Math.min(H, y1); py++) {
          const sy = ry + Math.min(rh - 1, ((py - y0) * rh / (y1 - y0)) | 0);
          for (let qx = Math.max(0, x0); qx < Math.min(W, x1); qx++) {
            const sx = rx + Math.min(rw - 1, ((qx - x0) * rw / (x1 - x0)) | 0);
            const c = map ? map[src[sy * iw + sx]] : src[sy * iw + sx];
            if (!(c >>> 24)) continue;
            const k = py * W + qx;
            if (w > zb[k]) { zb[k] = w; fb[k] = c; }
          }
        }
        return;
      }
      for (let py = Math.max(0, y0); py < Math.min(H, y1); py++) {
        const sy = ry + Math.min(rh - 1, ((py - y0) * rh / (y1 - y0)) | 0);
        for (let qx = Math.max(0, x0); qx < Math.min(W, x1); qx++) {
          const sx = rx + Math.min(rw - 1, ((qx - x0) * rw / (x1 - x0)) | 0);
          let c = tidx ? tbl[tidx[sy * iw + sx]] : px[sy * iw + sx];
          const a = c >>> 24;
          if (!a) continue;
          const k = py * W + qx;
          if (w > zb[k]) {
            if (fog) {
              const h = Math.imul(c, -1640531535) >>> 24;
              if (cG[h] === gen && cK[h] === c) c = cV[h];
              else {
                const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
                const lit = ((c & 0xFF000000) | (((b + (fbl - b) * fogT) | 0) << 16) | (((g + (fg - g) * fogT) | 0) << 8) | ((r + (fr - r) * fogT) | 0));
                cK[h] = c; cV[h] = lit; cG[h] = gen; c = lit;
              }
            }
            zb[k] = w;
            fb[k] = a === 255 ? c : blend(fb[k], c, a);
          }
        }
      }
    }
  }

  R64.GPU = GPU;
})();
