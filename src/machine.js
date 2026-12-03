// Return64 - The console: connects the Lua program with the GPU, input and audio, and runs the frame loop.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});
  const L = () => R64.Lua;
  R64.CPU_HZ = 12000000;          // R64 CPU: 200,000 cycles per frame at 60 fps (native/CPU.md)
  R64.GPU_TRIS_FRAME = 100000;    // GPU budget per frame
  const num = (v, d) => (typeof v === 'number' && v === v ? v : d);
  const truthy = v => !(v === null || v === undefined || v === false);

  function memStorage() {
    const m = new Map();
    return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  }

  // Lua <-> JSON for savedata/loaddata
  function toJSONValue(v, depth) {
    const Lua = L();
    if (v === undefined || v === null) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string' || typeof v === 'boolean') return v;
    if (v instanceof Lua.LuaTable) {
      if ((depth || 0) > 20) throw new Error('savedata: table nested too deeply (cycle?)');
      if (v.h === null || v.h.size === 0) return v.a.map(x => toJSONValue(x, depth + 1));
      const o = { '#': v.a.map(x => toJSONValue(x, depth + 1)) };
      for (const [k, x] of v.h) {
        if (typeof k === 'string') o['s' + k] = toJSONValue(x, depth + 1);
        else if (typeof k === 'number') o['n' + k] = toJSONValue(x, depth + 1);
      }
      return o;
    }
    throw new Error('savedata: cannot save a ' + Lua.type(v) + ' value');
  }
  function fromJSONValue(v) {
    const Lua = L();
    if (v === null || v === undefined) return undefined;
    if (Array.isArray(v)) return Lua.newTable(v.map(fromJSONValue));
    if (typeof v === 'object') {
      const t = Lua.newTable((v['#'] || []).map(fromJSONValue));
      for (const k of Object.keys(v)) {
        if (k === '#') continue;
        const key = k[0] === 'n' ? Number(k.slice(1)) : k.slice(1);
        t.set(key, fromJSONValue(v[k]));
      }
      return t;
    }
    return v;
  }

  class Machine {
    constructor(opts) {
      opts = opts || {};
      this.gpu = new R64.GPU(R64.SCREEN_W, R64.SCREEN_H);
      this.seed = opts.seed;               // seed of math.random (tests: the same game every time)
      this.webgl = opts.webgl !== false;   // draw the 3D with WebGL when the browser can (false: always software)
      this.input = opts.input || new R64.Input();
      this.audio = opts.audio || new R64.Audio();
      this.storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : memStorage());
      this.onLog = opts.onLog || ((s) => console.log('[R64]', s));
      this.onError = opts.onError || ((e) => console.error(String(e)));
      this.onResize = opts.onResize || null;
      this.canvas = null;
      this.ctx2d = null;
      this.imageData = null;
      this.rom = null;
      this.rt = null;
      this.running = false;
      this.error = null;
      this.frameCount = 0;
      this.measuredFps = 0;
      this.cpuBudget = opts.cpuBudget || 20000000;
      this.raf = 0;
      this.fps = 60;
      // budget control: cpuuse()/gpuuse(), warnings (at most one per second) and strict mode
      this.onWarn = opts.onWarn || null;
      this.strict = !!opts.strict;
      this.cpuAcc = 0;          // counter spent in the frame by the calls that already finished (update)
      this.callBudget = 0;      // what the current call started with
      this.lastCpu = 0; this.lastGpu = 0;   // usage of the last frame (1 = the whole budget)
      this.warnFrame = -1e9;
      this.meters = !!opts.meters;
      this.sounds = []; this.sfxId = 0;   // recorded sounds of the cartridge; last sfx handle   // CPU and GPU bars at the top right (F3 in the IDE and the player)
    }

    // Share of the CPU frame used so far. R64 (v4) cartridges count the exact cycles of the native version;
    // the ones that carry source code, an estimate made by the compiler (see charge in compiler.js).
    cpuNow() { return (this.cpuAcc + (this.callBudget - L().S.b)) / (R64.CPU_HZ / this.fps); }
    gpuNow() { return this.gpu.sent / R64.GPU_TRIS_FRAME; }

    // The screen. With WebGL (glr.js) the 3D is drawn by the real GPU; otherwise everything is drawn in software
    // and copied to a 2D canvas. The choice is made once per canvas (a canvas cannot change its kind of context).
    attachCanvas(canvas) {
      const first = this.canvas !== canvas;
      this.canvas = canvas;
      canvas.width = this.gpu.w;
      canvas.height = this.gpu.h;
      if (first) {
        this.gl = null; this.ctx2d = null;
        if (this.webgl && R64.GLR && R64.GLR.supported()) this.gl = canvas.getContext('webgl', R64.GLR.OPTIONS);
        if (this.gl) {
          // the browser can take the GPU away (phone in the background): software until it gives it back
          canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.glLost = true; this.gpu.hw = null; });
          canvas.addEventListener('webglcontextrestored', () => { this.glLost = false; this.attachGL(); this.gpu.cls(0); });
        } else this.ctx2d = canvas.getContext('2d', { alpha: false });
      }
      if (this.gl) this.attachGL();
      else this.imageData = new ImageData(this.gpu.pixels, this.gpu.w, this.gpu.h);
    }
    attachGL() {
      if (this.glGpu && this.glGpu !== this.gpu && !this.glLost) this.glGpu.detachGL();   // the GPU of the previous resolution
      this.glGpu = this.gpu;
      if (this.glLost) return;
      try { this.gpu.attachGL(this.gl); } catch (e) { this.gpu.hw = null; if (this.onWarn) this.onWarn('WebGL: ' + e.message); }
    }
    // 'WebGL - <GPU>' or 'software'
    renderer() { return this.gpu.hw ? this.gpu.hw.info : 'software'; }

    // Console functions seen by the Lua program
    natives() {
      const g = this.gpu, inp = this.input, au = this.audio, self = this, Lua = L();
      const tableArray = (t, what) => {
        if (!(t instanceof Lua.LuaTable)) throw new Error(`${what}: table expected, got ${Lua.type(t)}`);
        return t.a;
      };
      return {
        // system
        time: () => self.frameCount / self.fps,
        frame: () => self.frameCount,
        fps: () => self.measuredFps,
        cpuuse: () => self.cpuNow(),
        gpuuse: () => self.gpuNow(),
        savedata: (k, v) => {
          const json = JSON.stringify(toJSONValue(v, 0));
          try { self.storage.setItem(self.saveKey(k), json); return true; } catch (e) { return false; }
        },
        loaddata: (k) => {
          try { const s = self.storage.getItem(self.saveKey(k)); return s === null ? undefined : fromJSONValue(JSON.parse(s)); } catch (e) { return undefined; }
        },
        // 2D
        cls: (c) => { g.cls(c); },
        pset: (x, y, c) => { g.pset(x, y, c); },
        pget: (x, y) => g.pget(x, y),
        line: (a, b, c, d, e) => { g.line(a, b, c, d, e); },
        rect: (x, y, w, h, c) => { g.rect(x, y, w, h, c); },
        rectf: (x, y, w, h, c) => { g.rectf(x, y, w, h, c); },
        circ: (x, y, r, c) => { g.circ(x, y, r, c, false); },
        circf: (x, y, r, c) => { g.circ(x, y, r, c, true); },
        tri: (a, b, c, d, e, f, col) => { g.tri2d(a, b, c, d, e, f, col); },
        text: (s, x, y, c, k) => g.text(Lua.tostring(s), x, y, c, k),
        font: (im, cw, ch, first, gap, mono) => { g.setFont(im, cw, ch, first, gap, Lua.truthy(mono)); },
        rgb: (r, gg, b, a) => {
          const ch = (v, d) => Math.max(0, Math.min(255, Math.floor(num(v, d))));
          return ch(r, 0) * 16777216 + ch(gg, 0) * 65536 + ch(b, 0) * 256 + ch(a, 255);
        },
        sprdef: (id, w, data, pal) => { g.sprdef(id, w, data, pal instanceof Lua.LuaTable ? pal.a : null); },
        spr: (id, x, y, s, f) => { g.spr(id, x, y, s, truthy(f)); },
        // PNG images of the cartridge
        image: (name) => { const i = g.images.findIndex(im => im.name === name); return i < 0 ? undefined : i + 1; },
        imgsize: (ref) => { const im = g.img(ref); return new Lua.Multi([im.w, im.h]); },
        grid: (ref, cw, ch) => { g.grid(ref, cw, ch); },
        blit: (ref, x, y, s, f) => { g.blit(ref, x, y, s, truthy(f)); },
        tile: (ref, n, x, y, s, f) => { g.tile(ref, n, x, y, s, truthy(f)); },
        sspr: (ref, sx, sy, sw, sh, x, y, dw, dh, f) => { g.sspr(ref, sx, sy, sw, sh, x, y, dw, dh, truthy(f)); },
        glTile: (ref, n, x, y, z, s) => { g.tile3(ref, n, x, y, z, s); },
        // 3D
        glCam: (a, b, c, d, e, f) => { g.setCam(a, b, c, d, e, f); },
        glFov: (d) => { g.setFov(d); },
        glLight: (x, y, z) => { g.setLight(x, y, z); },
        glAmbient: (a) => { g.ambientK = Math.max(0, Math.min(1, num(a, 0.35))); },
        glLit: (on) => { g.lighting = truthy(on); },
        glSmooth: (on) => { g.smooth = truthy(on); },
        glCull: (on) => { g.culling = truthy(on); },
        glFog: (n, f, c) => { g.setFog(n, f, c); },
        glIdent: () => { g.ident(); },
        glPush: () => { g.mpush(); },
        glPop: () => { g.mpop(); },
        glMove: (x, y, z) => { g.move(x, y, z); },
        glTurn: (x, y, z) => { g.turn(x, y, z); },
        glSize: (x, y, z) => { g.size(x, y, z); },
        glCube: (c) => { g.prim('cube', c); },
        glPlane: (c) => { g.prim('plane', c); },
        glPyramid: (c) => { g.prim('pyramid', c); },
        glSphere: (c) => { g.prim('sphere', c); },
        glCyl: (c) => { g.prim('cyl', c); },
        glTri: (a, b, c, d, e, f, gg, h, i, col) => { g.tri3(num(a, 0), num(b, 0), num(c, 0), num(d, 0), num(e, 0), num(f, 0), num(gg, 0), num(h, 0), num(i, 0), col, null); },
        glTriT: (...a) => {
          const n = i => num(a[i], 0);
          g.tri3(n(0), n(1), n(2), n(5), n(6), n(7), n(10), n(11), n(12), undefined, [n(3), n(4), n(8), n(9), n(13), n(14)]);
        },
        glTexture: (ref, n) => { g.setTexture(ref, n); },
        glTexRepeat: (u, v) => { g.setTexRepeat(u, v); },
        glLine: (a, b, c, d, e, f, col) => { g.line3(a, b, c, d, e, f, col); },
        glSpr: (id, x, y, z, s) => { g.spr3(id, x, y, z, s); },
        glMkMesh: (d, uv, light, anim) => g.mkmesh(tableArray(d, 'mkmesh'), uv === undefined || uv === null ? null : tableArray(uv, 'mkmesh (uv)'),
          light === undefined || light === null ? null : tableArray(light, 'mkmesh (light)'),
          anim === undefined || anim === null ? null : tableArray(anim, 'mkmesh (animated light)')) + 1,
        glMesh: (id, c, k) => { g.mesh(num(id, 0) - 1, c, k); },
        glModel: (name, op) => {
          const o = {};
          if (op instanceof Lua.LuaTable) {
            for (const k of ['height', 'scale', 'rotate']) { const v = op.get(k); if (v !== undefined) o[k] = num(v, 0); }
            // Backward compatibility: Spanish option names from v0.2 (do not use in new code)
            for (const [old, k] of [['alto', 'height'], ['escala', 'scale'], ['girar', 'rotate']]) {
              const v = op.get(old); if (v !== undefined && o[k] === undefined) o[k] = num(v, 0);
            }
          } else if (op !== undefined) throw new Error(`glModel: the options go in a table, for example {height = 1.8}`);
          const ids = g.model(Lua.tostring(name), o);
          Lua.S.b -= 6 * g.meshes[ids[0]].t.length / 9 * ids.length;   // 2 cycles per vertex, like glMkMesh
          if (ids.length === 1) return ids[0] + 1;
          const t = new Lua.LuaTable();
          ids.forEach((id, k) => t.set(k + 1, id + 1));
          return t;
        },
        glProject: (x, y, z) => { const p = g.proj(x, y, z); return p ? new Lua.Multi(p) : undefined; },
        // input
        btn: (b, p) => inp.btn(num(b, 0), p),
        btnp: (b, p) => inp.btnp(num(b, 0), p),
        key: (n) => inp.key(n),
        keyp: (n) => inp.keyp(n),
        textin: () => inp.textCur,
        pads: () => inp.npads,
        // sound
        beep: (f, d, w, v) => { au.beep(f, d, w, v); },
        note: (n, d, w, v) => { const f = typeof n === 'number' ? n : R64.noteFreq(n); if (f > 0) au.beep(f, d, w, v); },
        sound: (name) => { const i = self.sounds.findIndex(s => s.name === name); return i < 0 ? undefined : i + 1; },
        sfx: (ref, v, sp, loop) => {
          const s = self.sound(ref);
          v = v === undefined || v === null ? 1 : Math.max(0, Math.min(1, +v || 0));
          sp = sp === undefined || sp === null ? 1 : Math.max(0.05, Math.min(8, +sp || 1));
          const id = ++self.sfxId;
          au.play(s, v, sp, !!loop, id);
          return id;
        },
        sfxstop: (h) => {
          if (h !== undefined && h !== null && typeof h !== 'number') throw new Error("bad argument #1 to 'sfxstop' (number expected)");
          au.stop(h || 0);
        },
      };
    }

    // A sound of the cartridge by id (from 1) or name
    sound(ref) {
      const s = typeof ref === 'string' ? this.sounds.find(x => x.name === ref) : typeof ref === 'number' ? this.sounds[(ref | 0) - 1] : undefined;
      if (!s && typeof ref !== 'string') throw new Error('no such sound: ' + String(ref));
      if (!s) throw new Error(`no such sound: '${ref}' ` +
        (this.sounds.length ? '(available: ' + this.sounds.map(x => x.name).join(', ') + ')' : '(this cartridge has no sounds: put .wav files in the game folder)'));
      return s;
    }

    // savedata/loaddata key: 'r64:<title>:<key>'. This format is persistent (browser localStorage): do not change it.
    saveKey(k) { return 'r64:' + (this.rom ? this.rom.title : '') + ':' + L().tostring(k); }

    // Loads a cartridge (.r64 bytes or an object returned by R64.compile)
    load(romOrBytes) {
      this.stop();
      this.error = null;
      const rom = romOrBytes instanceof Uint8Array || romOrBytes instanceof ArrayBuffer ? R64.decodeROM(romOrBytes) : romOrBytes;
      this.rom = rom;
      this.fps = rom.fps === 30 ? 30 : 60;
      const w = rom.w || R64.SCREEN_W, h = rom.h || R64.SCREEN_H;
      if (w !== this.gpu.w || h !== this.gpu.h) {
        this.gpu = new R64.GPU(w, h);
        if (this.canvas) this.attachCanvas(this.canvas);
        if (this.onResize) this.onResize(w, h);
      }
      this.gpu.setImages(rom.images || []);
      this.gpu.models = rom.models || [];
      this.sounds = rom.sounds || [];
      this.sfxId = 0;
      this.audio.stop(0);
      this.gpu.reset();
      this.gpu.cls(0);
      this.frameCount = 0;

      const Lua = L();
      const rt = Lua.createRuntime({ print: s => this.onLog(s), seed: this.seed });
      this.rt = rt;
      const G = rt.G;
      const nat = this.natives();
      // with source code, the console functions charge their cycles here (the R64 CPU charges them in SYS)
      const cost = {};
      if (!rom.r64) for (const b of Object.values(R64.R64VM.BIOS)) cost[b[0]] = b[1];
      const g = this.gpu;
      for (const k of Object.keys(nat)) {
        let f = nat[k];
        const c = cost[k], f0 = f;
        if (c && k === 'text') f = (s, ...a) => { Lua.S.b -= c + (typeof s === 'string' ? s.length : 0); return f0(s, ...a); };
        else if (c) f = (...a) => { Lua.S.b -= c; return f0(...a); };
        // strict mode: going over the GPU budget is an error at the line that drew the extra triangle
        if (this.strict && /^gl(Cube|Plane|Pyramid|Sphere|Cyl|Tri|TriT|Line|Spr|Tile|Mesh)$/.test(k)) {
          const f1 = f;
          f = (...a) => {
            const r = f1(...a);
            if (g.sent > R64.GPU_TRIS_FRAME) throw new Error(`strict mode: the frame went over the GPU budget (${g.sent} of ${R64.GPU_TRIS_FRAME} triangles)`);
            return r;
          };
        }
        G.set(k, f);
      }
      // Backward compatibility: Spanish global names from v0.2 (do not use in new code).
      // Old name -> the very same console function (see R64.API_ALIASES).
      for (const [old, name] of Object.entries(R64.API_ALIASES || {})) G.set(old, G.get(name));
      for (const k of Object.keys(R64.CONSTANTS)) G.set(k, R64.CONSTANTS[k]);
      G.set('SW', w);
      G.set('SH', h);
      this.fnInit = this.fnUpdate = this.fnDraw = undefined;
      try {
        const main = rom.r64 ? R64.R64VM.instantiate(rt, rom.r64) : Lua.instantiate(rt, rom.js);
        this.call(main, this.cpuBudget * 4);
        this.fnInit = G.get('init');
        if (typeof this.fnInit === 'function') this.call(this.fnInit, this.cpuBudget * 4);
      } catch (e) { this.fail(e); }
      return rom;
    }

    // Calls a Lua function with a CPU budget. Translates errors to RuntimeError.
    call(fn, budget, frame) {
      const Lua = L();
      let strict = false;
      if (frame && this.strict) {   // strict mode: the counter stops right where the frame would overrun
        const left = Math.ceil(R64.CPU_HZ / this.fps - this.cpuAcc);
        if (left < budget) { budget = Math.max(0, left); strict = true; }
      }
      Lua.S.b = this.callBudget = budget;
      try {
        return fn();
      } catch (e) {
        const d = Lua.describeError(e);
        if (strict && e instanceof Lua.CpuLimit) d.msg = `strict mode: the frame went over the CPU budget (${R64.CPU_HZ / this.fps} cycles per frame)`;
        throw new R64.RuntimeError(d.msg, d.line);
      } finally {
        if (frame) this.cpuAcc += this.callBudget - Lua.S.b;
        this.callBudget = Lua.S.b = 0;
      }
    }
    callGlobal(name, budget) {
      const f = this.rt && this.rt.G.get(name);
      if (typeof f === 'function') return this.call(f, budget || this.cpuBudget);
      return undefined;
    }

    fail(e) {
      if (!(e instanceof R64.RuntimeError) && !(e instanceof R64.CompileError)) {
        const d = L().describeError(e);
        e = new R64.RuntimeError(d.msg, d.line);
      }
      this.error = e;
      this.running = false;
      this.onError(e);
      this.drawError(e);
      this.present();
    }

    drawError(e) {
      const g = this.gpu;
      g.fontSel = null;                 // errors always use the console font
      const k = g.defaultScale();
      const lh = 7 * k;
      const msg = String(e && e.toString ? e.toString() : e).replace(/^\w*Error: /, '');
      const maxChars = Math.max(10, Math.floor((g.w - 8 * k) / (4 * k)));
      const lines = [];
      let cur = '';
      for (const w of msg.split(' ')) {
        if ((cur + ' ' + w).length > maxChars && cur) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
      }
      lines.push(cur);
      g.rectf(0, 0, g.w, (lines.length + 1) * lh + 6 * k, g.pcol(32));
      g.text('ERROR', 4 * k, 3 * k, g.pcol(63), k);
      lines.forEach((ln, i) => g.text(ln, 4 * k, 3 * k + (i + 1) * lh, g.pcol(63), k));
    }

    // One logic tick (update) at a fixed rate
    step() {
      if (this.error || !this.rt) return false;
      this.input.tick();
      this.cpuAcc = 0;
      this.gpu.sent = 0;
      try {
        const f = this.rt.G.get('update');
        if (typeof f === 'function') this.call(f, this.cpuBudget, true);
        this.frameCount++;
      } catch (e) { this.fail(e); return false; }
      return true;
    }

    render() {
      if (this.error || !this.rt) return false;
      try {
        this.gpu.ident();
        const f = this.rt.G.get('draw');
        if (typeof f === 'function') this.call(f, this.cpuBudget, true);
        this.endFrame();
      } catch (e) { this.fail(e); return false; }
      if (this.meters) this.drawMeters();
      this.present();
      return true;
    }

    // CPU and GPU bars of the last frame: green up to 80 %, yellow up to 100 %, red if it overran (like the native version)
    drawMeters() {
      const g = this.gpu, font = g.fontSel;
      g.fontSel = null;
      const k = g.defaultScale(), bw = 40 * k, lh = 7 * k, pad = 2 * k;
      const x0 = g.w - bw - 34 * k - pad;
      g.rectf(x0 - pad, 0, g.w - x0 + pad, 2 * lh + 2 * pad, g.pcol(0));
      [['CPU', this.lastCpu], ['GPU', this.lastGpu]].forEach(([name, v], i) => {
        const y = pad + i * lh, col = g.pcol(v > 1 ? 48 : v > 0.8 ? 60 : 12), f = Math.min(1, v);
        g.text(name, x0, y, g.pcol(63), k);
        g.rectf(x0 + 13 * k, y, bw, 5 * k, g.pcol(21));
        if (f > 0) g.rectf(x0 + 13 * k, y, Math.max(1, bw * f), 5 * k, col);
        g.text(String(Math.round(v * 100)).padStart(3) + '%', x0 + 17 * k + bw, y, col, k);
      });
      g.fontSel = font;
    }

    // Closes the frame: stores the usage and warns if it overran (in strict mode, going over the GPU budget is an error)
    endFrame() {
      this.lastCpu = this.cpuNow();
      this.lastGpu = this.gpuNow();
      this.cpuAcc = 0;
      const overCpu = this.lastCpu > 1, overGpu = this.lastGpu > 1;
      if (!overCpu && !overGpu) return;
      if (this.strict && overGpu)
        throw new R64.RuntimeError(`strict mode: the frame went over the GPU budget (${this.gpu.sent} of ${R64.GPU_TRIS_FRAME} triangles)`, 0);
      if (this.onWarn && this.frameCount - this.warnFrame >= this.fps) {
        this.warnFrame = this.frameCount;
        let m = `WARNING frame ${this.frameCount}:`;
        if (overCpu) m += ` CPU ${Math.round(this.lastCpu * 100)}%`;
        if (overGpu) m += ` GPU ${Math.round(this.lastGpu * 100)}% (${this.gpu.sent} of ${R64.GPU_TRIS_FRAME} triangles)`;
        this.onWarn(m + ': the game slows down');
      }
    }

    present() {
      if (this.gpu.hw) this.gpu.hw.present(this.canvas.width, this.canvas.height);
      else if (this.ctx2d) this.ctx2d.putImageData(this.imageData, 0, 0);
    }

    // Advances n frames without real time (tests, headless mode)
    runFrames(n) {
      for (let i = 0; i < n; i++) { if (!this.step()) return false; }
      return this.render();
    }

    start() {
      if (this.running || this.error || !this.rt) return;
      this.running = true;
      const dt = 1000 / this.fps;
      let last = performance.now(), acc = dt, fpsT = last, fpsN = 0;
      const loop = (now) => {
        if (!this.running) return;
        this.raf = requestAnimationFrame(loop);
        acc += Math.min(250, now - last);
        last = now;
        let steps = 0;
        while (acc >= dt && steps < 4) { if (!this.step()) return; acc -= dt; steps++; }
        if (acc > dt * 4) acc = 0; // very slow device: drop the backlog
        if (steps > 0) {
          if (!this.render()) return;
          fpsN++;
        }
        if (now - fpsT >= 1000) { this.measuredFps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; }
      };
      this.raf = requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
      if (this.audio) this.audio.stop(0);
      if (this.raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  R64.Machine = Machine;
})();
