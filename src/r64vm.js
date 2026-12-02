// Return64 - R64 CPU on the web: reads the R64 ASM of v4 cartridges and interprets it.
// Uses the same values, tables, metatables and library as the rest of the web version (runtime.js).
// The format and the instructions are in native/CPU.md; the original C version is native/src/r64asm.c.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  // ------------------------------------------------------------ instructions
  const OPS = ['MOV', 'LDK', 'LDKX', 'LDB', 'LDN', 'LDU', 'STU', 'LDG', 'STG', 'LDT', 'STT', 'NEWT', 'SELF', 'SETL',
    'ADD', 'SUB', 'MUL', 'DIV', 'IDIV', 'MOD', 'POW', 'NEG', 'AND', 'OR', 'XOR', 'SHL', 'SHR', 'BNOT', 'NOT', 'LEN', 'CAT',
    'JMP', 'CEQ', 'CLT', 'CLE', 'TST', 'TSTS', 'CALL', 'TCALL', 'RET', 'CLOS', 'VARG', 'FORP', 'FORL', 'TFC', 'TFL',
    'BIOS', 'SYS', 'EXT'];
  const O = {};
  OPS.forEach((m, i) => { O[m] = i; });
  // cycles of each instruction (CPU.md)
  const CYC = [1, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 10, 4, 1, 1, 1, 1, 4, 4, 4, 20, 1, 1, 1, 1, 1, 1, 1, 1, 2, 5,
    1, 2, 2, 2, 1, 1, 10, 8, 4, 15, 2, 2, 2, 10, 1, 1, 5, 0];
  const BIOS = {
    0x00: ['time', 2], 0x01: ['frame', 2], 0x02: ['fps', 2], 0x03: ['print', 10], 0x04: ['savedata', 100], 0x05: ['loaddata', 100],
    0x06: ['load', 100], 0x07: ['cpuuse', 2], 0x08: ['gpuuse', 2], 0x10: ['cls', 5], 0x11: ['pset', 3], 0x12: ['pget', 3], 0x13: ['line', 10], 0x14: ['rect', 10],
    0x15: ['rectf', 10], 0x16: ['circ', 10], 0x17: ['circf', 10], 0x18: ['tri', 10], 0x19: ['text', 10], 0x1A: ['rgb', 2], 0x1B: ['font', 10],
    0x20: ['sprdef', 20], 0x21: ['spr', 10], 0x22: ['image', 10], 0x23: ['imgsize', 2], 0x24: ['grid', 10], 0x25: ['blit', 10],
    0x26: ['tile', 10], 0x27: ['sspr', 10], 0x40: ['glCam', 10], 0x41: ['glFov', 5], 0x42: ['glLight', 5], 0x43: ['glAmbient', 5],
    0x44: ['glLit', 5], 0x45: ['glCull', 5], 0x46: ['glFog', 5], 0x47: ['glTexture', 5], 0x48: ['glTexRepeat', 5], 0x49: ['glSmooth', 5],
    0x50: ['glIdent', 5], 0x51: ['glPush', 5], 0x52: ['glPop', 5], 0x53: ['glMove', 5], 0x54: ['glTurn', 8], 0x55: ['glSize', 5],
    0x60: ['glCube', 20], 0x61: ['glPlane', 20], 0x62: ['glPyramid', 20], 0x63: ['glSphere', 20], 0x64: ['glCyl', 20],
    0x65: ['glTri', 15], 0x66: ['glTriT', 15], 0x67: ['glLine', 15], 0x68: ['glSpr', 15], 0x69: ['glTile', 15],
    0x6A: ['glMkMesh', 20], 0x6B: ['glMesh', 20], 0x6C: ['glProject', 15], 0x6D: ['glModel', 20],
    0x80: ['btn', 2], 0x81: ['btnp', 2], 0x82: ['key', 2], 0x83: ['keyp', 2], 0x84: ['textin', 5], 0x85: ['pads', 2], 0x90: ['beep', 10], 0x91: ['note', 10],
    0x92: ['sound', 10], 0x93: ['sfx', 10], 0x94: ['sfxstop', 5],
  };
  // name -> BIOS service number (the canonical names above are the English ones)
  const BIOS_NUM = {};
  for (const k of Object.keys(BIOS)) BIOS_NUM[BIOS[k][0]] = +k;
  // Backward compatibility: Spanish names from v0.2 (do not use in new code). Same service numbers.
  BIOS_NUM.usocpu = 0x07;
  BIOS_NUM.usogpu = 0x08;
  const BIAS = 131071, ISK = 256, MAXREGS = 250;
  const K_NIL = 0, K_BOOL = 1, K_FLT = 3, K_STR = 4, K_INT = 0x13;

  // ------------------------------------------------------------ reading the code (v4 section of the cartridge)
  const dec = new TextDecoder();
  function bad(msg) { return new Error('invalid ROM: bad R64 code (' + msg + ')'); }

  function readProgram(bytes) {
    if (bytes.length < 5 || bytes[0] !== 0x52 || bytes[1] !== 0x36 || bytes[2] !== 0x34 || bytes[3] !== 0x41 || bytes[4] !== 1)
      throw new Error('invalid ROM: the code is not R64 ASM');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let p = 5, nfun = 0;
    const need = n => { if (p + n > bytes.length) throw new Error('corrupt ROM (R64 code)'); };
    const u8 = () => { need(1); return bytes[p++]; };
    const u32 = () => { need(4); const v = dv.getUint32(p, true); p += 4; return v; };
    const varint = () => {
      let v = 0, mul = 1;
      for (let i = 0; i < 8; i++) {
        const x = u8();
        v += (x & 0x7F) * mul;
        if (!(x & 0x80)) return v;
        mul *= 128;
      }
      throw new Error('corrupt ROM (R64 code)');
    };
    const unzz = u => (u % 2 ? -(u + 1) / 2 : u / 2);
    function fn(depth) {
      if (depth > 100) throw new Error('corrupt ROM (R64 code)');
      const f = { id: nfun++ };
      f.line0 = varint(); f.line1 = varint();
      f.nparams = u8(); f.vararg = u8(); f.maxstack = u8(); f.envup = u8();
      const n = varint();
      if (n > (1 << 20)) throw new Error('corrupt ROM (R64 code)');
      need(n * 4);
      f.code = new Uint32Array(n);
      for (let i = 0; i < n; i++) f.code[i] = u32();
      const nk = varint();
      f.k = new Array(nk);
      for (let i = 0; i < nk; i++) {
        const t = u8();
        if (t === K_NIL) f.k[i] = undefined;
        else if (t === K_BOOL) f.k[i] = u8() !== 0;
        else if (t === K_FLT) { need(8); f.k[i] = dv.getFloat64(p, true); p += 8; }
        else if (t === K_INT) { need(8); f.k[i] = Number(dv.getBigInt64(p, true)); p += 8; }
        else if (t === K_STR) {
          const l = varint();
          need(l);
          const s = new Uint8Array(l);
          for (let j = 0; j < l; j++) s[j] = bytes[p + j] ^ ((0xA5 + 31 * j) & 0xFF);
          p += l;
          f.k[i] = dec.decode(s);
        } else throw new Error('corrupt ROM (R64 code)');
      }
      const nu = varint();
      if (nu > 255) throw new Error('corrupt ROM (R64 code)');
      f.upin = []; f.upidx = [];
      for (let i = 0; i < nu; i++) { f.upin.push(u8()); f.upidx.push(u8()); }
      f.nup = nu;
      const np = varint();
      f.p = [];
      for (let i = 0; i < np; i++) f.p.push(fn(depth + 1));
      const hasl = u8();
      if (hasl === 1) {
        f.lines = new Int32Array(n);
        let prev = f.line0;
        for (let i = 0; i < n; i++) { prev += unzz(varint()); f.lines[i] = prev; }
      }
      return f;
    }
    const main = fn(0);
    if (p !== bytes.length) throw new Error('corrupt ROM (R64 code)');
    verify(main);
    return main;
  }

  // Checks what the interpreter takes for granted (in JS nothing can corrupt memory, but an
  // out-of-range index would do meaningless things instead of giving a clear error).
  function verify(f) {
    const n = f.code.length, ms = f.maxstack, nk = f.k.length;
    if (ms < 2 || ms > MAXREGS || f.nparams > ms || n < 1 || (f.code[n - 1] >>> 26) !== O.RET) throw bad(`function ${f.id}`);
    if (f.envup !== 0xFF && f.envup >= f.nup) throw bad(`function ${f.id}: environment`);
    for (const ch of f.p)
      for (let u = 0; u < ch.nup; u++)
        if (ch.upin[u] ? ch.upidx[u] >= ms : ch.upidx[u] >= f.nup) throw bad(`function ${f.id}: invalid capture`);
    for (let pc = 0; pc < n; pc++) {
      const i = f.code[pc], op = i >>> 26, a = (i >>> 18) & 0xFF, b = (i >>> 9) & 0x1FF, c = i & 0x1FF, bx = i & 0x3FFFF;
      const reg = x => x < ms, rk = x => (x & ISK ? (x & 255) < nk : x < ms), jt = () => pc + 1 + bx - BIAS;
      let ok = true;
      switch (op) {
        case O.MOV: case O.NEG: case O.BNOT: case O.NOT: case O.LEN: ok = reg(a) && reg(b); break;
        case O.LDK: ok = reg(a) && bx < nk; break;
        case O.LDKX: ok = reg(a) && pc + 1 < n && (f.code[pc + 1] >>> 26) === O.EXT && (f.code[pc + 1] & 0x3FFFFFF) < nk; break;
        case O.LDB: ok = reg(a) && (!c || pc + 2 < n); break;
        case O.LDN: ok = a + b < ms; break;
        case O.LDU: case O.STU: ok = reg(a) && b < f.nup; break;
        case O.LDG: ok = reg(a) && b < f.nup && rk(c); break;
        case O.STG: ok = a < f.nup && rk(b) && rk(c); break;
        case O.LDT: ok = reg(a) && reg(b) && rk(c); break;
        case O.STT: ok = reg(a) && rk(b) && rk(c); break;
        case O.NEWT: ok = reg(a); break;
        case O.SELF: ok = a + 1 < ms && reg(b) && rk(c); break;
        case O.SETL: ok = reg(a) && a + b < ms && (c || (pc + 1 < n && (f.code[pc + 1] >>> 26) === O.EXT)); break;
        case O.CAT: ok = reg(a) && b < c && c < ms; break;
        case O.JMP: case O.TFL: ok = jt() >= 0 && jt() < n && a <= ms; break;
        case O.CEQ: case O.CLT: case O.CLE: ok = rk(b) && rk(c) && pc + 1 < n && (f.code[pc + 1] >>> 26) === O.JMP; break;
        case O.TST: case O.TSTS: ok = reg(a) && reg(b & 0xFF) && pc + 1 < n && (f.code[pc + 1] >>> 26) === O.JMP; break;
        case O.CALL: case O.TCALL: ok = reg(a) && (!b || a + b <= ms) && (!c || a + c - 1 <= ms); break;
        case O.RET: ok = reg(a) && (!b || a + b - 1 <= ms); break;
        case O.CLOS: ok = reg(a) && bx < f.p.length; break;
        case O.VARG: ok = reg(a) && f.vararg && (!b || a + b - 2 < ms); break;
        case O.FORP: case O.FORL: ok = a + 3 < ms && jt() >= 0 && jt() < n; break;
        case O.TFC: ok = c >= 1 && a + 2 + c < ms; break;
        case O.BIOS: ok = reg(a) && BIOS[bx] !== undefined && f.envup < f.nup; break;
        case O.SYS: ok = reg(a) && BIOS[(i >>> 10) & 0xFF] !== undefined && f.envup < f.nup &&
          (((i >>> 5) & 31) === 0 || a + ((i >>> 5) & 31) <= ms); break;
        case O.EXT: ok = pc > 0; break;
        default:
          if (op >= O.ADD && op <= O.SHR) ok = reg(a) && rk(b) && rk(c);
          else ok = false;
      }
      if (!ok) throw bad(`function ${f.id}, instruction ${pc}: ${OPS[op] || op}`);
    }
    f.p.forEach(verify);
  }

  // ------------------------------------------------------------ interpreter
  class UpVal {
    constructor(R, i) { this.R = R; this.i = i; this.open = true; this.v = undefined; }
    get() { return this.open ? this.R[this.i] : this.v; }
    set(v) { if (this.open) this.R[this.i] = v; else this.v = v; }
    close() { this.v = this.R[this.i]; this.open = false; this.R = null; }
  }

  function instantiate(rt, main) {
    const L = R64.Lua, H = L.HELPERS, S = H.S;
    const { LuaTable, Multi, EMPTY, first, mr, truthy, call, idx, setidx, cpu } = H;
    const { add, sub, mul, div, mod, idiv, pow, unm, band, bor, bxor, shl, shr, bnot, cat, len, eq, lt, le, fornum } = H;

    // how a register was loaded (for error messages: "global 'x'", "field 'a'")
    function describe(P, pc, reg) {
      for (let q = pc - 1; q >= 0 && q >= pc - 64; q--) {
        const i = P.code[q], op = i >>> 26, a = (i >>> 18) & 0xFF, c = i & 0x1FF;
        if (a !== reg) continue;
        const name = (c & ISK) && typeof P.k[c & 255] === 'string' ? P.k[c & 255] : null;
        if (op === O.LDG) return name ? ((((i >>> 9) & 0x1FF) === P.envup ? 'global' : 'field') + ` '${name}'`) : undefined;
        if (op === O.LDT) return name ? `field '${name}'` : undefined;
        if (op === O.SELF) return name ? `method '${name}'` : undefined;
        if (op === O.BIOS) return `global '${BIOS[i & 0x3FFFF][0]}'`;
        if (op !== O.JMP && op !== O.CEQ && op !== O.CLT && op !== O.CLE && op !== O.TST && op !== O.STG && op !== O.STT && op !== O.STU) return undefined;
      }
      return undefined;
    }

    function closure(P, U) {
      const f = function (...args) { return run(P, U, args); };
      return f;
    }

    function run(P, U, args) {
      const code = P.code, K = P.k, lines = P.lines, R = new Array(P.maxstack);
      const np = P.nparams;
      for (let j = 0; j < np; j++) R[j] = args[j];
      const va = P.vararg ? args.slice(np) : null;
      let open = null;          // open upvalues of this frame, by register
      let pc = 0, top = 0;
      const rk = x => (x & ISK ? K[x & 255] : R[x]);
      const closeFrom = lvl => {
        if (!open) return;
        for (const k of Object.keys(open)) if (+k >= lvl) { open[k].close(); delete open[k]; }
      };
      const env = () => U[P.envup].get();
      // call: arguments in R[a+1..], results from R[a]
      const doCall = (f, a, b, c, pcNow) => {
        const nargs = b ? b - 1 : top - a - 1;
        const fargs = new Array(nargs);
        for (let j = 0; j < nargs; j++) fargs[j] = R[a + 1 + j];
        const fn = typeof f === 'function' ? f : call(f, describe(P, pcNow, a));
        const r = fn(...fargs);
        S.l = lines ? lines[pcNow] : 0;
        if (c === 2) R[a] = r instanceof Multi ? r.v[0] : r;
        else if (c === 0) { const v = mr(r); for (let j = 0; j < v.length; j++) R[a + j] = v[j]; top = a + v.length; }
        else if (c > 2) { const v = mr(r); for (let j = 0; j < c - 1; j++) R[a + j] = v[j]; }
      };
      for (;;) {
        const i = code[pc], op = i >>> 26, a = (i >>> 18) & 0xFF;
        if (lines) S.l = lines[pc];
        if ((S.b -= CYC[op]) < 0) cpu();
        pc++;
        switch (op) {
          case O.MOV: R[a] = R[(i >>> 9) & 0x1FF]; break;
          case O.LDK: R[a] = K[i & 0x3FFFF]; break;
          case O.LDKX: R[a] = K[code[pc] & 0x3FFFFFF]; pc++; break;
          case O.LDB: R[a] = ((i >>> 9) & 0x1FF) !== 0; if (i & 0x1FF) pc++; break;
          case O.LDN: { const b = (i >>> 9) & 0x1FF; for (let j = a; j <= a + b; j++) R[j] = undefined; break; }
          case O.LDU: R[a] = U[(i >>> 9) & 0x1FF].get(); break;
          case O.STU: U[(i >>> 9) & 0x1FF].set(R[a]); break;
          case O.LDG: {
            const t = U[(i >>> 9) & 0x1FF].get(), k = rk(i & 0x1FF);
            R[a] = t instanceof LuaTable && t.mt === undefined ? t.get(k) : idx(t, k, describe(P, pc - 1, -1));
            break;
          }
          case O.STG: setidx(U[a].get(), rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.LDT: {
            const b = (i >>> 9) & 0x1FF, o = R[b], k = rk(i & 0x1FF);
            if (o instanceof LuaTable) { const v = o.get(k); R[a] = v !== undefined || o.mt === undefined ? v : idx(o, k); }
            else R[a] = idx(o, k, describe(P, pc - 1, b));
            break;
          }
          case O.STT: {
            const o = R[a];
            if (!(o instanceof LuaTable) && typeof o !== 'string') setidx(o, rk((i >>> 9) & 0x1FF), rk(i & 0x1FF), describe(P, pc - 1, a));
            else setidx(o, rk((i >>> 9) & 0x1FF), rk(i & 0x1FF));
            break;
          }
          case O.NEWT: R[a] = new LuaTable(); break;
          case O.SELF: {
            const b = (i >>> 9) & 0x1FF, o = R[b];
            R[a + 1] = o;
            R[a] = idx(o, rk(i & 0x1FF), o instanceof LuaTable || typeof o === 'string' ? undefined : describe(P, pc - 1, b));
            break;
          }
          case O.SETL: {
            const b = (i >>> 9) & 0x1FF;
            let c = i & 0x1FF;
            if (c === 0) { c = code[pc] & 0x3FFFFFF; pc++; }
            const n = b ? b : top - a - 1, t = R[a], base = (c - 1) * 50;
            for (let j = 1; j <= n; j++) t.set(base + j, R[a + j]);
            break;
          }
          case O.ADD: R[a] = add(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.SUB: R[a] = sub(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.MUL: R[a] = mul(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.DIV: R[a] = div(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.IDIV: R[a] = idiv(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.MOD: R[a] = mod(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.POW: R[a] = pow(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.NEG: R[a] = unm(R[(i >>> 9) & 0x1FF]); break;
          case O.AND: R[a] = band(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.OR: R[a] = bor(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.XOR: R[a] = bxor(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.SHL: R[a] = shl(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.SHR: R[a] = shr(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)); break;
          case O.BNOT: R[a] = bnot(R[(i >>> 9) & 0x1FF]); break;
          case O.NOT: R[a] = !truthy(R[(i >>> 9) & 0x1FF]); break;
          case O.LEN: R[a] = len(R[(i >>> 9) & 0x1FF]); break;
          case O.CAT: {
            const b = (i >>> 9) & 0x1FF;
            let v = R[i & 0x1FF];
            for (let j = (i & 0x1FF) - 1; j >= b; j--) v = cat(R[j], v);
            R[a] = v;
            break;
          }
          case O.JMP: if (a) closeFrom(a - 1); pc += (i & 0x3FFFF) - BIAS; break;
          case O.CEQ: if (eq(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)) !== (a !== 0)) pc++; break;
          case O.CLT: if (lt(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)) !== (a !== 0)) pc++; break;
          case O.CLE: if (le(rk((i >>> 9) & 0x1FF), rk(i & 0x1FF)) !== (a !== 0)) pc++; break;
          case O.TST: if (truthy(R[a]) !== ((i & 0x1FF) !== 0)) pc++; break;
          case O.TSTS: { const v = R[(i >>> 9) & 0x1FF]; if (truthy(v) === ((i & 0x1FF) !== 0)) R[a] = v; else pc++; break; }
          case O.CALL: doCall(R[a], a, (i >>> 9) & 0x1FF, i & 0x1FF, pc - 1); break;
          case O.TCALL: {
            const b = (i >>> 9) & 0x1FF, nargs = b ? b - 1 : top - a - 1, fargs = new Array(nargs);
            for (let j = 0; j < nargs; j++) fargs[j] = R[a + 1 + j];
            const f = R[a], fn = typeof f === 'function' ? f : call(f, describe(P, pc - 1, a));
            if (open) closeFrom(0);
            return fn(...fargs);
          }
          case O.RET: {
            const b = (i >>> 9) & 0x1FF;
            if (open) closeFrom(0);
            const n = b ? b - 1 : top - a;
            if (n === 0) return EMPTY;
            if (n === 1) return R[a];
            return new Multi(R.slice(a, a + n));
          }
          case O.CLOS: {
            const ch = P.p[i & 0x3FFFF], ups = new Array(ch.nup);
            for (let u = 0; u < ch.nup; u++) {
              const r = ch.upidx[u];
              if (ch.upin[u]) {
                if (!open) open = {};
                ups[u] = open[r] || (open[r] = new UpVal(R, r));
              } else ups[u] = U[r];
            }
            R[a] = closure(ch, ups);
            break;
          }
          case O.VARG: {
            const b = (i >>> 9) & 0x1FF, n = b ? b - 1 : va.length;
            for (let j = 0; j < n; j++) R[a + j] = va[j];
            if (!b) top = a + n;
            break;
          }
          case O.FORP: {
            const init = fornum(R[a], 'initial value'), lim = fornum(R[a + 1], 'limit'), step = fornum(R[a + 2], 'step');
            R[a] = init - step; R[a + 1] = lim; R[a + 2] = step;
            pc += (i & 0x3FFFF) - BIAS;
            break;
          }
          case O.FORL: {
            const step = R[a + 2], v = R[a] + step;
            if (step > 0 ? v <= R[a + 1] : R[a + 1] <= v) { pc += (i & 0x3FFFF) - BIAS; R[a] = v; R[a + 3] = v; }
            break;
          }
          case O.TFC: {
            const c = i & 0x1FF, f = R[a];
            const r = (typeof f === 'function' ? f : call(f, "'for' iterator"))(R[a + 1], R[a + 2]);
            if (c === 1) R[a + 3] = r instanceof Multi ? r.v[0] : r;
            else { const v = mr(r); for (let j = 0; j < c; j++) R[a + 3 + j] = v[j]; }
            break;
          }
          case O.TFL: if (R[a + 1] !== undefined) { R[a] = R[a + 1]; pc += (i & 0x3FFFF) - BIAS; } break;
          case O.BIOS: R[a] = idx(env(), BIOS[i & 0x3FFFF][0]); break;
          case O.SYS: {
            const s = BIOS[(i >>> 10) & 0xFF];
            if ((S.b -= s[1]) < 0) cpu();
            const e = env(), f = e instanceof LuaTable ? e.get(s[0]) : idx(e, s[0]);
            const fn = typeof f === 'function' ? f : call(f, `global '${s[0]}'`);
            doCall(fn, a, (i >>> 5) & 31, i & 31, pc - 1);
            break;
          }
          case O.EXT: break;
          default: throw L.rterr('unknown R64 instruction');
        }
      }
    }

    // the main function receives _ENV (the globals) as its first upvalue
    const ups = [];
    for (let u = 0; u < main.nup; u++) ups.push({ v: u === 0 ? rt.G : undefined, get() { return this.v; }, set(v) { this.v = v; } });
    return closure(main, ups);
  }

  R64.R64VM = { readProgram, instantiate, OPS, BIOS, BIOS_NUM };
})();
