// Return64 - WebGL renderer for the web console (a port of native/src/glr.c, the native OpenGL ES 2.0 renderer).
//
// It attaches to the virtual GPU (gpu.js) and draws 3D with the real GPU, using the same formulas as the
// software rasterizer (per-face light and fog, back-face culling, textures with crisp pixels):
//  - Meshes: big meshes (glMkMesh, glModel) are uploaded once; small ones (primitives, triangles) are put in a
//    batch already transformed to the world and drawn together. Each vertex carries the normal of its face and the
//    center of the triangle, so the shader computes light, fog and culling per face, like the software renderer.
//  - Textures: the whole image goes to the GPU; the shader picks the cell, repeats it and takes the nearest texel.
//  - 2D: still drawn in software into gpu.fb, which becomes a transparent layer (premultiplied alpha). It is
//    uploaded and composited over the image when new 3D arrives or when the frame ends, to respect the order
//    in which the game drew. Only the bands of rows that have something drawn are uploaded.
//  - Drawing goes to an offscreen image the size of the game; present() copies it to the canvas.
// The software renderer remains the reference: this one must give the same image, except for minimal differences.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  const NEAR = 0.05;        // the same near plane as the software renderer
  const FAR = 5000;         // software has no far plane: this one is very far back
  const BATCH_MAX_TRIS = 64;   // meshes of up to this many triangles are batched
  const BATCH_VERTS = 49152;   // vertices per batch
  const BAND = 16;             // rows per band of the 2D layer (gpu.js marks the bands it draws on)
  const VTX = 52, BVTX = 60;   // bytes per vertex: mesh (with the light per vertex, fixed and animated) / batch (with the texture cell)
  const VF = VTX / 4, BF = BVTX / 4;   // the same in floats

  const VS_3D = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aCen; attribute vec2 aUV; attribute vec4 aCol; attribute vec4 aCell; attribute vec3 aSNrm; attribute vec4 aLit; attribute vec4 aAnim;
uniform vec4 uM0, uM1, uM2; uniform vec3 uC0, uC1, uC2;
uniform vec3 uEye, uR, uU, uF; uniform vec4 uProj;
uniform vec4 uLit; uniform vec4 uFog; uniform vec4 uOpt; uniform vec4 uOver; uniform vec3 uFogCol; uniform vec2 uTexS; uniform float uTexOn; uniform vec2 uK;
varying vec4 vCol; varying vec2 vKF; varying vec2 vUV; varying vec4 vCell; varying vec3 vL;
vec3 world(vec3 p) { return vec3(dot(uM0.xyz, p) + uM0.w, dot(uM1.xyz, p) + uM1.w, dot(uM2.xyz, p) + uM2.w); }
void main() {
  vec3 w = world(aPos), c = world(aCen);
  vec3 n = vec3(dot(uC0, aNrm), dot(uC1, aNrm), dot(uC2, aNrm));
  float sg = 1.0;
  if (dot(n, uEye - c) <= 0.0) {
    if (uOpt.x > 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
    n = -n; sg = -1.0;
  }
  // glSmooth (uOpt.z): the light of this corner, from its own normal (negated with the face)
  if (uOpt.z > 0.5) n = sg * vec3(dot(uC0, aSNrm), dot(uC1, aSNrm), dot(uC2, aSNrm));
  float k = 1.0;
  if (uFog.w > 0.5) { float l = length(n); float d = l > 0.0 ? dot(n, uLit.xyz) / l : 0.0; k = uLit.w + (1.0 - uLit.w) * max(d, 0.0); }
  float ft = 0.0;
  if (uFog.z > 0.5) ft = clamp((dot(c - uEye, uF) - uFog.x) / (uFog.y - uFog.x), 0.0, 1.0);
  vec4 base = uOpt.y > 0.5 ? uOver : aCol;
  if (uTexOn < 0.5 && base.a < 0.5 / 255.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  // light per vertex (uOpt.w, glMkMesh with a light table): r, g, b of this corner (byte q: q / 127.5); uK.x
  // multiplies it and uK.y the animated light; glLit, glLight, glAmbient and glSmooth do not apply
  vec3 L = uOpt.w > 0.5 ? (aLit.rgb * uK.x + aAnim.rgb * uK.y) * (255.0 / 127.5) : vec3(k);
  // the color goes as it is and the light apart: they are multiplied (and clamped) per pixel, like the
  // software renderer does with a light above 1
  vCol = base;
  vKF = vec2(k, ft);
  vL = L;
  vUV = aUV * uTexS;
  vCell = aCell;
  vec3 d = w - uEye;
  float vz = dot(d, uF);
  gl_Position = vec4(dot(d, uR) * uProj.x, dot(d, uU) * uProj.y, vz * uProj.z + uProj.w, vz);
}`;
  const PRECISION = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
  const FS_3D = PRECISION + `
varying vec4 vCol; varying vec2 vKF; varying vec2 vUV; varying vec4 vCell; varying vec3 vL;
uniform sampler2D uTex; uniform vec2 uTexSize; uniform float uTexOn; uniform vec3 uFogCol;
void main() {
  if (uTexOn < 0.5) { vec3 b = min(vCol.rgb * vL, 1.0); gl_FragColor = vec4(b + (uFogCol - b) * vKF.y, vCol.a); return; }
  vec2 t = mod(floor(vUV), vCell.zw);
  vec4 tx = texture2D(uTex, (vCell.xy + t + 0.5) / uTexSize);
  if (tx.a < 0.5 / 255.0) discard;
  vec3 c = min(tx.rgb * vL, 1.0);
  gl_FragColor = vec4(c + (uFogCol - c) * vKF.y, tx.a);
}`;
  const VS_QUAD = 'attribute vec2 aP; attribute vec2 aT; varying vec2 vT;\nvoid main() { vT = aT; gl_Position = vec4(aP, 0.0, 1.0); }';
  // uKey 0: opaque copy; 1: 2D layer with premultiplied alpha (blended with ONE, ONE_MINUS_SRC_ALPHA)
  const FS_QUAD = PRECISION + `uniform sampler2D uTex; uniform float uKey; varying vec2 vT;
void main() {
  vec4 c = texture2D(uTex, vT);
  if (uKey > 0.5) { if (c.a < 0.5 / 255.0) discard; gl_FragColor = c; return; }
  gl_FragColor = vec4(c.rgb, 1.0);
}`;
  const VS_BILL = 'attribute vec3 aP; attribute vec2 aT; varying vec2 vT;\nvoid main() { vT = aT; gl_Position = vec4(aP, 1.0); }';
  const FS_BILL = PRECISION + `uniform sampler2D uTex; uniform vec2 uTexSize; uniform vec4 uFog; varying vec2 vT;
void main() {
  vec4 c = texture2D(uTex, (floor(vT) + 0.5) / uTexSize);
  if (c.a < 0.5 / 255.0) discard;
  gl_FragColor = vec4(c.rgb + (uFog.rgb - c.rgb) * uFog.a, c.a);
}`;
  const VS_LINE = `attribute vec3 aPos; uniform vec4 uM0, uM1, uM2; uniform vec3 uEye, uR, uU, uF; uniform vec4 uProj;
void main() {
  vec3 d = vec3(dot(uM0.xyz, aPos) + uM0.w, dot(uM1.xyz, aPos) + uM1.w, dot(uM2.xyz, aPos) + uM2.w) - uEye;
  float vz = dot(d, uF);
  gl_Position = vec4(dot(d, uR) * uProj.x, dot(d, uU) * uProj.y, vz * uProj.z + uProj.w, vz);
}`;
  const FS_LINE = PRECISION + 'uniform vec4 uColor; void main() { gl_FragColor = uColor; }';

  function program(gl, vs, fs) {
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('program: ' + gl.getProgramInfoLog(p));
    const loc = { prog: p };
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES), nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < na; i++) { const n = gl.getActiveAttrib(p, i).name; loc[n] = gl.getAttribLocation(p, n); }
    for (let i = 0; i < nu; i++) { const n = gl.getActiveUniform(p, i).name; loc[n] = gl.getUniformLocation(p, n); }
    return loc;
  }
  function newTex(gl, w, h, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data || null);
    return t;
  }
  const bytesOf = px => new Uint8Array(px.buffer, px.byteOffset, px.length * 4);

  // modes: which program and attributes are set up
  const M_NONE = 0, M_MESH = 1, M_BATCH = 2, M_QUAD = 3, M_BILL = 4, M_LINE = 5;

  class GLR {
    // Throws if WebGL cannot do it (shaders, framebuffer): the console then stays in software
    constructor(gpu, gl) {
      this.g = gpu; this.gl = gl; this.w = gpu.w; this.h = gpu.h;
      this.p3 = program(gl, VS_3D, FS_3D);
      this.pq = program(gl, VS_QUAD, FS_QUAD);
      this.pb = program(gl, VS_BILL, FS_BILL);
      this.pl = program(gl, VS_LINE, FS_LINE);
      // offscreen image with depth (DEPTH_STENCIL: 24 bits on almost every GPU; 16 makes distant surfaces flicker)
      this.texDraw = newTex(gl, this.w, this.h, null);
      this.rbDepth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.rbDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, this.w, this.h);
      this.fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texDraw, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.rbDepth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('could not create the offscreen image (framebuffer)');
      this.texOv = newTex(gl, this.w, this.h, null);   // the 2D layer
      this.texBlank = newTex(gl, 1, 1, new Uint8Array([255, 255, 255, 255]));
      this.vboStream = gl.createBuffer(); this.vboBatch = gl.createBuffer();
      // batch of small meshes
      this.bbuf = new ArrayBuffer(BVTX * BATCH_VERTS);
      this.bf = new Float32Array(this.bbuf); this.bi8 = new Int8Array(this.bbuf); this.bu = new Uint32Array(this.bbuf);
      this.bn = 0; this.bkey = new Float64Array(29); this.bkeyIm = null; this.key = new Float64Array(29);
      this.meshes = new Map();   // t (Float32Array of a mesh) -> [vbo without colors, vbo with colors]
      this.texs = new Map();     // px (Int32Array of an image or sprite) -> texture
      // OpenGL state already set (changing state is expensive on small GPUs)
      this.mode = M_NONE; this.curProg = null; this.curTex = null; this.depthF = 0; this.blend = 0; this.pqKey = -1; this.bound = false;
      this.ucache = new Map();
      gl.useProgram(this.p3.prog); gl.uniform1i(this.p3.uTex, 0);
      gl.useProgram(this.pq.prog); gl.uniform1i(this.pq.uTex, 0);
      gl.useProgram(this.pb.prog); gl.uniform1i(this.pb.uTex, 0);
      gl.useProgram(null);
      gl.activeTexture(gl.TEXTURE0);
      gl.depthMask(true); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.bindTexture(gl.TEXTURE_2D, this.texBlank); this.curTex = this.texBlank;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      this.info = 'WebGL - ' + (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      this.cls(0xFF000000);
    }

    destroy() {
      const gl = this.gl;
      for (const e of this.meshes.values()) for (const b of e) if (b) gl.deleteBuffer(b.vbo);
      for (const t of this.texs.values()) gl.deleteTexture(t);
      this.meshes.clear(); this.texs.clear();
      gl.deleteBuffer(this.vboStream); gl.deleteBuffer(this.vboBatch);
      for (const t of [this.texDraw, this.texOv, this.texBlank]) gl.deleteTexture(t);
      gl.deleteFramebuffer(this.fbo); gl.deleteRenderbuffer(this.rbDepth);
      for (const p of [this.p3, this.pq, this.pb, this.pl]) gl.deleteProgram(p.prog);
    }

    // ---- state ----
    attribs(m, on) {
      const P = this.p3, list = m === M_MESH ? [P.aPos, P.aNrm, P.aCen, P.aUV, P.aCol, P.aSNrm, P.aLit, P.aAnim] : m === M_BATCH ? [P.aPos, P.aNrm, P.aCen, P.aUV, P.aCol, P.aCell, P.aSNrm]
        : m === M_QUAD ? [this.pq.aP, this.pq.aT] : m === M_BILL ? [this.pb.aP, this.pb.aT] : m === M_LINE ? [this.pl.aPos] : [];
      for (const a of list) if (a !== undefined && a >= 0) { if (on) this.gl.enableVertexAttribArray(a); else this.gl.disableVertexAttribArray(a); }
    }
    setMode(m) {
      if (this.mode === m) return;
      this.attribs(this.mode, false);
      const p = m === M_MESH || m === M_BATCH ? this.p3 : m === M_QUAD ? this.pq : m === M_BILL ? this.pb : m === M_LINE ? this.pl : null;
      const prog = p ? p.prog : null;
      if (prog !== this.curProg) { this.gl.useProgram(prog); this.curProg = prog; }
      this.attribs(m, true);
      this.mode = m;
    }
    // blending: 0 off, 1 alpha (SRC_ALPHA, ONE_MINUS_SRC_ALPHA), 2 premultiplied (ONE, ONE_MINUS_SRC_ALPHA)
    blending(b) {
      if (this.blend === b) return;
      const gl = this.gl;
      if (!b) gl.disable(gl.BLEND);
      else { if (!this.blend) gl.enable(gl.BLEND); gl.blendFunc(b === 1 ? gl.SRC_ALPHA : gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
      this.blend = b;
    }
    depth(f) {
      if (this.depthF === f) return;
      const gl = this.gl;
      if (!f) gl.disable(gl.DEPTH_TEST);
      else { if (!this.depthF) gl.enable(gl.DEPTH_TEST); gl.depthFunc(f); }
      this.depthF = f;
    }
    bindTex(t) { if (this.curTex !== t) { this.gl.bindTexture(this.gl.TEXTURE_2D, t); this.curTex = t; } }
    // uniforms of the 3D program, only if they changed
    u(name, a, b, c, d) {
      let v = this.ucache.get(name);
      if (!v) { v = [NaN, NaN, NaN, NaN]; this.ucache.set(name, v); }
      if (v[0] === a && v[1] === b && v[2] === c && v[3] === d) return;
      v[0] = a; v[1] = b; v[2] = c; v[3] = d;
      const gl = this.gl, l = this.p3[name];
      if (d !== undefined) gl.uniform4f(l, a, b, c, d); else if (c !== undefined) gl.uniform3f(l, a, b, c);
      else if (b !== undefined) gl.uniform2f(l, a, b); else gl.uniform1f(l, a);
    }
    useTarget() {
      if (this.bound) return;
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fbo);
      this.gl.viewport(0, 0, this.w, this.h);
      this.bound = true;
    }
    proj() {
      const g = this.g;
      return [g.focal / (g.w / 2), g.focal / (g.h / 2), (FAR + NEAR) / (FAR - NEAR), -2 * FAR * NEAR / (FAR - NEAR)];
    }

    // ---- textures ----
    imageTex(im) {
      let t = this.texs.get(im.px);
      if (!t) { t = newTex(this.gl, im.w, im.h, bytesOf(im.px)); this.curTex = t; this.texs.set(im.px, t); }
      return t;
    }
    // an image or sprite changed or was freed (px = null: all of them)
    forget(px) {
      const gl = this.gl;
      for (const [k, t] of this.texs) {
        if (px && k !== px) continue;
        this.batchFlush();
        if (this.curTex === t) this.bindTex(this.texBlank);
        gl.deleteTexture(t);
        this.texs.delete(k);
      }
    }
    // the meshes of the cartridge were discarded (load, reset)
    dropMeshes() {
      for (const e of this.meshes.values()) for (const b of e) if (b) this.gl.deleteBuffer(b.vbo);
      this.meshes.clear();
    }

    // ---- 2D ----
    cls(c) {
      const gl = this.gl;
      this.bn = 0;                 // what was batched would be erased anyway
      this.useTarget();
      gl.clearColor((c & 255) / 255, ((c >>> 8) & 255) / 255, ((c >>> 16) & 255) / 255, 1);
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    // a textured quad over the whole target (copies)
    quad(tex, key) {
      const gl = this.gl;
      this.setMode(M_QUAD);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboStream);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1]), gl.STREAM_DRAW);
      gl.vertexAttribPointer(this.pq.aP, 2, gl.FLOAT, false, 16, 0);
      gl.vertexAttribPointer(this.pq.aT, 2, gl.FLOAT, false, 16, 8);
      this.bindTex(tex);
      if (this.pqKey !== key) { gl.uniform1f(this.pq.uKey, key); this.pqKey = key; }
      this.depth(0);
      this.blending(0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    // Composites the 2D layer (gpu.fb, row 0 at the top) over the image and clears it. Only the bands with
    // something drawn are uploaded: whole rows, which are contiguous in fb (WebGL 1 cannot upload part of a row)
    flush2d() {
      const g = this.g, gl = this.gl, bands = g.bands, nb = bands.length, W = this.w, H = this.h;
      this.batchFlush();
      const v = [];
      for (let b = 0; b < nb; b++) {
        if (!bands[b]) continue;
        let e = b;
        while (e + 1 < nb && bands[e + 1]) e++;
        const y0 = b * BAND, y1 = Math.min(H, (e + 1) * BAND), hh = y1 - y0;
        this.useTarget();
        this.bindTex(this.texOv);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, W, hh, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(g.buffer, y0 * W * 4, hh * W * 4));
        g.fb.fill(0, y0 * W, y1 * W);
        const Y0 = 1 - 2 * y0 / H, Y1 = 1 - 2 * y1 / H, T0 = y0 / H, T1 = y1 / H;
        v.push(-1, Y0, 0, T0, 1, Y0, 1, T0, -1, Y1, 0, T1, 1, Y0, 1, T0, 1, Y1, 1, T1, -1, Y1, 0, T1);
        for (let k = b; k <= e; k++) bands[k] = 0;
        b = e;
      }
      g.dirty2d = false;
      if (!v.length) return;
      this.setMode(M_QUAD);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboStream);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STREAM_DRAW);
      gl.vertexAttribPointer(this.pq.aP, 2, gl.FLOAT, false, 16, 0);
      gl.vertexAttribPointer(this.pq.aT, 2, gl.FLOAT, false, 16, 8);
      this.bindTex(this.texOv);
      if (this.pqKey !== 1) { gl.uniform1f(this.pq.uKey, 1); this.pqKey = 1; }
      this.depth(0);
      this.blending(2);
      gl.drawArrays(gl.TRIANGLES, 0, v.length / 4);
    }
    // the composited pixel (framebuffer format, alpha 255)
    pget(x, y) {
      const gl = this.gl, p = new Uint8Array(4);
      this.batchFlush();
      this.useTarget();
      gl.readPixels(x, this.h - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
      return p[0] | (p[1] << 8) | (p[2] << 16) | 0xFF000000;
    }

    // ---- meshes ----
    // the vertices of n triangles (model coordinates) into a mesh buffer; vn: smooth normals (gpu.vnormals) or null;
    // light: the quantized light per vertex of the mesh (9 bytes per triangle) or null
    fillVerts(t, uv, n, colors, vn, light, anim) {
      const buf = new ArrayBuffer(VTX * n * 3), f = new Float32Array(buf), i8 = new Int8Array(buf), u = new Uint32Array(buf), u8 = new Uint8Array(buf);
      const white = this.g.pal32[63] >>> 0;
      for (let i = 0; i < n; i++) {
        const o = i * 9;
        const ax = t[o], ay = t[o + 1], az = t[o + 2], bx = t[o + 3], by = t[o + 4], bz = t[o + 5], cx = t[o + 6], cy = t[o + 7], cz = t[o + 8];
        const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz); if (l > 0) { nx /= l; ny /= l; nz /= l; }
        const qx = (ax + bx + cx) / 3, qy = (ay + by + cy) / 3, qz = (az + bz + cz) / 3;
        const col = colors ? colors[i] >>> 0 : white, rnx = Math.round(nx * 127), rny = Math.round(ny * 127), rnz = Math.round(nz * 127);
        const sm = vn && !vn.flat[i];
        for (let k = 0; k < 3; k++) {
          const v = (i * 3 + k) * VF;
          f[v] = t[o + k * 3]; f[v + 1] = t[o + k * 3 + 1]; f[v + 2] = t[o + k * 3 + 2];
          const b = v * 4 + 12;
          i8[b] = rnx; i8[b + 1] = rny; i8[b + 2] = rnz;
          f[v + 4] = qx; f[v + 5] = qy; f[v + 6] = qz;
          f[v + 7] = uv ? uv[i * 6 + k * 2] : 0; f[v + 8] = uv ? uv[i * 6 + k * 2 + 1] : 0;
          u[v + 9] = col;
          const sb = v * 4 + 40, N = vn ? vn.n : null, q = o + k * 3;
          if (sm) { i8[sb] = Math.round(N[q] * 127); i8[sb + 1] = Math.round(N[q + 1] * 127); i8[sb + 2] = Math.round(N[q + 2] * 127); }
          else { i8[sb] = rnx; i8[sb + 1] = rny; i8[sb + 2] = rnz; }
          if (light) { const lb = v * 4 + 44, lq = i * 9 + k * 3; u8[lb] = light[lq]; u8[lb + 1] = light[lq + 1]; u8[lb + 2] = light[lq + 2]; }
          if (anim) { const lb = v * 4 + 48, lq = i * 9 + k * 3; u8[lb] = anim[lq]; u8[lb + 1] = anim[lq + 1]; u8[lb + 2] = anim[lq + 2]; }
        }
      }
      return buf;
    }
    // buffer of a fixed mesh (primitives, glMkMesh and glModel do not change after creation)
    // (the smooth normals are added the first time the mesh is drawn with glSmooth)
    // (a mesh with light per vertex always carries it: its light never changes)
    meshVbo(t, uv, n, colors, smooth, light, anim) {
      let e = this.meshes.get(t);
      if (!e) { e = [null, null]; this.meshes.set(t, e); }
      const k = colors ? 1 : 0;
      if (!e[k] || (smooth && !e[k].sn)) {
        const gl = this.gl, vbo = e[k] ? e[k].vbo : gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, this.fillVerts(t, uv, n, colors, smooth ? this.g.vnormals(t) : null, light, anim), gl.STATIC_DRAW);
        e[k] = { vbo, n, sn: smooth };
      }
      return e[k];
    }
    // What all the triangles of one batched draw share: camera, light, fog, culling and texture
    makeKey(tex) {
      const g = this.g, k = this.key, p = this.proj();
      k[0] = g.ex; k[1] = g.ey; k[2] = g.ez; k[3] = g.rx; k[4] = g.ry; k[5] = g.rz; k[6] = g.ux; k[7] = g.uy; k[8] = g.uz;
      k[9] = g.fx; k[10] = g.fy; k[11] = g.fz; k[12] = p[0]; k[13] = p[1]; k[14] = p[2]; k[15] = p[3];
      k[16] = g.lx; k[17] = g.ly; k[18] = g.lz; k[19] = g.ambientK; k[20] = g.fogNear; k[21] = g.fogFar; k[22] = g.fogOn ? 1 : 0; k[23] = g.lighting ? 1 : 0;
      k[24] = g.fogR / 255; k[25] = g.fogG / 255; k[26] = g.fogB / 255; k[27] = g.culling ? 1 : 0; k[28] = g.smooth && g.lighting ? 1 : 0;
      return tex ? g.tex.im : null;
    }
    keyUniforms(k, im) {
      this.u('uEye', k[0], k[1], k[2]); this.u('uR', k[3], k[4], k[5]); this.u('uU', k[6], k[7], k[8]); this.u('uF', k[9], k[10], k[11]);
      this.u('uProj', k[12], k[13], k[14], k[15]);
      this.u('uLit', k[16], k[17], k[18], k[19]);
      this.u('uFog', k[20], k[21], k[22], k[23]);
      this.u('uFogCol', k[24], k[25], k[26]);
      this.u('uTexOn', im ? 1 : 0);
      if (im) { this.gl.activeTexture(this.gl.TEXTURE0); this.bindTex(this.imageTex(im)); this.u('uTexSize', im.w, im.h); }
    }
    batchFlush() {
      if (!this.bn) return;
      const gl = this.gl, P = this.p3;
      this.useTarget();
      this.setMode(M_BATCH);
      this.keyUniforms(this.bkey, this.bkeyIm);
      this.u('uM0', 1, 0, 0, 0); this.u('uM1', 0, 1, 0, 0); this.u('uM2', 0, 0, 1, 0);
      this.u('uC0', 1, 0, 0); this.u('uC1', 0, 1, 0); this.u('uC2', 0, 0, 1);
      this.u('uOpt', this.bkey[27], 0, this.bkey[28], 0);
      this.u('uTexS', 1, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboBatch);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(this.bbuf, 0, this.bn * BVTX), gl.STREAM_DRAW);
      gl.vertexAttribPointer(P.aPos, 3, gl.FLOAT, false, BVTX, 0);
      gl.vertexAttribPointer(P.aNrm, 3, gl.BYTE, true, BVTX, 12);
      gl.vertexAttribPointer(P.aCen, 3, gl.FLOAT, false, BVTX, 16);
      gl.vertexAttribPointer(P.aUV, 2, gl.FLOAT, false, BVTX, 28);
      gl.vertexAttribPointer(P.aCol, 4, gl.UNSIGNED_BYTE, true, BVTX, 36);
      if (P.aCell !== undefined && P.aCell >= 0) gl.vertexAttribPointer(P.aCell, 4, gl.FLOAT, false, BVTX, 40);
      if (P.aSNrm !== undefined && P.aSNrm >= 0) gl.vertexAttribPointer(P.aSNrm, 3, gl.BYTE, true, BVTX, 56);
      this.depth(gl.LESS);
      this.blending(1);
      gl.drawArrays(gl.TRIANGLES, 0, this.bn);
      this.bn = 0;
    }
    sameKey(im) {
      if (im !== this.bkeyIm) return false;
      const a = this.key, b = this.bkey;
      for (let i = 0; i < 29; i++) if (a[i] !== b[i]) return false;
      return true;
    }
    // adds a small mesh to the batch, already transformed to the world (as the shader does with big meshes)
    batchAdd(im, t, uv, n, c, colors) {
      const g = this.g;
      if (this.bn && (!this.sameKey(im) || this.bn + n * 3 > BATCH_VERTS)) this.batchFlush();
      if (!this.bn) { this.bkey.set(this.key); this.bkeyIm = im; }
      const m = g.m;
      const a0 = m[0], a1 = m[1], a2 = m[2], b0 = m[4], b1 = m[5], b2 = m[6], c0 = m[8], c1 = m[9], c2 = m[10];
      const C0 = b1 * c2 - b2 * c1, C1 = b2 * c0 - b0 * c2, C2 = b0 * c1 - b1 * c0;
      const C3 = c1 * a2 - c2 * a1, C4 = c2 * a0 - c0 * a2, C5 = c0 * a1 - c1 * a0;
      const C6 = a1 * b2 - a2 * b1, C7 = a2 * b0 - a0 * b2, C8 = a0 * b1 - a1 * b0;
      const tx = im ? g.tex : null, su = tx ? tx.rw * tx.ru : 0, sv = tx ? tx.rh * tx.rv : 0;
      const f = this.bf, i8 = this.bi8, u = this.bu, vn = this.key[28] ? g.vnormals(t) : null;
      for (let i = 0; i < n; i++) {
        const o = i * 9;
        const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
        const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
        let lx = uy * vz - uz * vy, ly = uz * vx - ux * vz, lz = ux * vy - uy * vx;
        let l = Math.sqrt(lx * lx + ly * ly + lz * lz); if (l > 0) { lx /= l; ly /= l; lz /= l; }
        let nx = C0 * lx + C1 * ly + C2 * lz, ny = C3 * lx + C4 * ly + C5 * lz, nz = C6 * lx + C7 * ly + C8 * lz;
        l = Math.sqrt(nx * nx + ny * ny + nz * nz); if (l > 0) { nx /= l; ny /= l; nz /= l; }
        const v0 = (this.bn + i * 3) * BF;
        let qx = 0, qy = 0, qz = 0;
        for (let q = 0; q < 3; q++) {   // vertices to the world
          const x = t[o + q * 3], y = t[o + q * 3 + 1], z = t[o + q * 3 + 2], v = v0 + q * BF;
          qx += f[v] = m[0] * x + m[1] * y + m[2] * z + m[3];
          qy += f[v + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
          qz += f[v + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
        }
        qx = Math.fround(qx / 3); qy = Math.fround(qy / 3); qz = Math.fround(qz / 3);
        const col = (colors ? colors[i] : c) >>> 0, rnx = Math.round(nx * 127), rny = Math.round(ny * 127), rnz = Math.round(nz * 127);
        const sm = vn && !vn.flat[i], N = vn ? vn.n : null;
        for (let q = 0; q < 3; q++) {
          const v = v0 + q * BF, b = v * 4 + 12, sb = v * 4 + 56;
          if (sm) {   // smooth normal of this corner, to the world
            const x = N[o + q * 3], y = N[o + q * 3 + 1], z = N[o + q * 3 + 2];
            let sx = C0 * x + C1 * y + C2 * z, sy = C3 * x + C4 * y + C5 * z, sz = C6 * x + C7 * y + C8 * z;
            const sl = Math.sqrt(sx * sx + sy * sy + sz * sz); if (sl > 0) { sx /= sl; sy /= sl; sz /= sl; }
            i8[sb] = Math.round(sx * 127); i8[sb + 1] = Math.round(sy * 127); i8[sb + 2] = Math.round(sz * 127);
          } else { i8[sb] = rnx; i8[sb + 1] = rny; i8[sb + 2] = rnz; }
          i8[b] = rnx; i8[b + 1] = rny; i8[b + 2] = rnz; i8[b + 3] = 0;
          f[v + 4] = qx; f[v + 5] = qy; f[v + 6] = qz;
          f[v + 7] = uv ? uv[i * 6 + q * 2] * su : 0; f[v + 8] = uv ? uv[i * 6 + q * 2 + 1] * sv : 0;
          u[v + 9] = col;
          if (tx) { f[v + 10] = tx.rx; f[v + 11] = tx.ry; f[v + 12] = tx.rw; f[v + 13] = tx.rh; }
        }
      }
      this.bn += n * 3;
    }
    // n triangles in model coordinates (t: 9 numbers each), uv (6 each) if textured, color c or one per triangle.
    // light: light per vertex of the mesh (9 bytes per triangle), with brightness lk; those meshes are never batched
    // anim: its animated light (same format) or null: then the light is light + anim * lk
    tris(t, uv, n, c, colors, light, lk, anim) {
      if (n <= 0) return;
      const g = this.g, gl = this.gl, P = this.p3;
      const tex = !!(uv && g.tex);
      const im = this.makeKey(tex);
      // small meshes (floors, walls, cubes) are batched and drawn at once
      if (n <= BATCH_MAX_TRIS && !light) { this.batchAdd(im, t, uv, n, c, colors); return; }
      this.batchFlush();
      const e = this.meshVbo(t, uv, n, colors, this.key[28] === 1 && !light, light, anim);
      this.useTarget();
      this.setMode(M_MESH);
      this.keyUniforms(this.key, im);
      // model matrix and its cofactor matrix (takes the normals to the world, with the right sign)
      const m = g.m;
      const a0 = m[0], a1 = m[1], a2 = m[2], b0 = m[4], b1 = m[5], b2 = m[6], c0 = m[8], c1 = m[9], c2 = m[10];
      this.u('uM0', m[0], m[1], m[2], m[3]); this.u('uM1', m[4], m[5], m[6], m[7]); this.u('uM2', m[8], m[9], m[10], m[11]);
      this.u('uC0', b1 * c2 - b2 * c1, b2 * c0 - b0 * c2, b0 * c1 - b1 * c0);
      this.u('uC1', c1 * a2 - c2 * a1, c2 * a0 - c0 * a2, c0 * a1 - c1 * a0);
      this.u('uC2', a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0);
      this.u('uOpt', this.key[27], colors ? 0 : 1, this.key[28], light ? 1 : 0);
      if (light) this.u('uK', anim ? 1 : lk, anim ? lk : 0);
      this.u('uOver', (c & 255) / 255, ((c >>> 8) & 255) / 255, ((c >>> 16) & 255) / 255, (c >>> 24) / 255);
      if (tex) {
        const tx = g.tex;
        this.u('uTexS', tx.rw * tx.ru, tx.rh * tx.rv);
        if (P.aCell !== undefined && P.aCell >= 0) gl.vertexAttrib4f(P.aCell, tx.rx, tx.ry, tx.rw, tx.rh);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, e.vbo);
      gl.vertexAttribPointer(P.aPos, 3, gl.FLOAT, false, VTX, 0);
      gl.vertexAttribPointer(P.aNrm, 3, gl.BYTE, true, VTX, 12);
      gl.vertexAttribPointer(P.aCen, 3, gl.FLOAT, false, VTX, 16);
      gl.vertexAttribPointer(P.aUV, 2, gl.FLOAT, false, VTX, 28);
      gl.vertexAttribPointer(P.aCol, 4, gl.UNSIGNED_BYTE, true, VTX, 36);
      if (P.aSNrm !== undefined && P.aSNrm >= 0) gl.vertexAttribPointer(P.aSNrm, 3, gl.BYTE, true, VTX, 40);
      if (P.aLit !== undefined && P.aLit >= 0) gl.vertexAttribPointer(P.aLit, 4, gl.UNSIGNED_BYTE, true, VTX, 44);
      if (P.aAnim !== undefined && P.aAnim >= 0) gl.vertexAttribPointer(P.aAnim, 4, gl.UNSIGNED_BYTE, true, VTX, 48);
      this.depth(gl.LESS);
      this.blending(1);
      gl.drawArrays(gl.TRIANGLES, 0, n * 3);
    }

    line3(a, b, c) {
      const g = this.g, gl = this.gl, L = this.pl, m = g.m, p = this.proj();
      this.batchFlush();
      this.useTarget();
      this.setMode(M_LINE);
      gl.uniform4f(L.uM0, m[0], m[1], m[2], m[3]); gl.uniform4f(L.uM1, m[4], m[5], m[6], m[7]); gl.uniform4f(L.uM2, m[8], m[9], m[10], m[11]);
      gl.uniform3f(L.uEye, g.ex, g.ey, g.ez);
      gl.uniform3f(L.uR, g.rx, g.ry, g.rz); gl.uniform3f(L.uU, g.ux, g.uy, g.uz); gl.uniform3f(L.uF, g.fx, g.fy, g.fz);
      gl.uniform4f(L.uProj, p[0], p[1], p[2], p[3]);
      gl.uniform4f(L.uColor, (c & 255) / 255, ((c >>> 8) & 255) / 255, ((c >>> 16) & 255) / 255, (c >>> 24) / 255);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboStream);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([a[0], a[1], a[2], b[0], b[1], b[2]]), gl.STREAM_DRAW);
      gl.vertexAttribPointer(L.aPos, 3, gl.FLOAT, false, 12, 0);
      this.depth(gl.LEQUAL);
      this.blending(1);
      gl.drawArrays(gl.LINES, 0, 2);
    }

    // rectangle in pixels already computed by gpu.js, at depth vz, with fog ft
    billboard(im, rx, ry, rw, rh, x0, y0, x1, y1, vz, ft) {
      const g = this.g, gl = this.gl, B = this.pb, p = this.proj(), W = this.w, H = this.h;
      this.batchFlush();
      this.useTarget();
      const z = p[2] + p[3] / vz;                                     // the same depth as a mesh at vz
      const X0 = 2 * x0 / W - 1, X1 = 2 * x1 / W - 1, Y0 = 1 - 2 * y0 / H, Y1 = 1 - 2 * y1 / H;
      // like the software renderer: pixel x takes column rx + (x - x0) * rw / width (without the half pixel)
      const du = rw / (x1 - x0), dv = rh / (y1 - y0);
      const s0 = rx - 0.5 * du, s1 = rx + rw - 0.5 * du, t0 = ry - 0.5 * dv, t1 = ry + rh - 0.5 * dv;
      this.setMode(M_BILL);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboStream);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([X0, Y0, z, s0, t0, X1, Y0, z, s1, t0, X0, Y1, z, s0, t1, X1, Y1, z, s1, t1]), gl.STREAM_DRAW);
      gl.vertexAttribPointer(B.aP, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(B.aT, 2, gl.FLOAT, false, 20, 12);
      gl.activeTexture(gl.TEXTURE0); this.bindTex(this.imageTex(im));
      gl.uniform2f(B.uTexSize, im.w, im.h);
      gl.uniform4f(B.uFog, g.fogR / 255, g.fogG / 255, g.fogB / 255, ft);
      this.depth(gl.LESS);
      this.blending(1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // the frame ended: composites the 2D layer and copies the image to the canvas (width x height of the canvas)
    present(cw, ch) {
      const gl = this.gl;
      this.batchFlush();
      if (this.g.dirty2d) this.flush2d();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.bound = false;
      gl.viewport(0, 0, cw || this.w, ch || this.h);
      this.quad(this.texDraw, 0);
      // the drawing image cannot stay bound while drawing into it: WebGL drops those draws (feedback loop)
      this.bindTex(this.texBlank);
    }
    // the last image drawn (RGBA, top to bottom), for tests and captures
    read() {
      const gl = this.gl, W = this.w, H = this.h, tmp = new Uint8Array(W * H * 4), out = new Uint8Array(W * H * 4);
      this.batchFlush();
      if (this.g.dirty2d) this.flush2d();
      this.useTarget();
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
      for (let y = 0; y < H; y++) out.set(tmp.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
      return out;
    }
  }

  // Can this browser draw with WebGL? (tested once on a canvas of its own, so a failure does not spoil the real one)
  let supported;
  GLR.supported = function () {
    if (supported !== undefined) return supported;
    supported = false;
    try {
      if (typeof document === 'undefined') return supported;
      const gl = document.createElement('canvas').getContext('webgl', GLR.OPTIONS);
      if (gl) {
        const fake = { w: 16, h: 16, bands: new Uint8Array(1), pal32: new Int32Array(64) };
        new GLR(fake, gl).destroy();
        supported = !gl.isContextLost();
        const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      }
    } catch (e) { supported = false; }
    return supported;
  };
  GLR.OPTIONS = { alpha: false, depth: false, stencil: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false };
  GLR.BAND = BAND;

  R64.GLR = GLR;
})();
