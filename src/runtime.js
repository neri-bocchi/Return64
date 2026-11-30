// Return64 - Lua 5.3 runtime: tables, metatables, multiple values and standard library.
// Lua code is translated to JavaScript (see compiler.js) and uses these helper functions.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  // State shared with the generated code: current line and CPU budget.
  const S = { l: 0, b: 1e9 };
  const CHUNK = 'main';

  class LuaError extends Error {
    // value: Lua error value. positioned: whether the text already includes "main:N:"
    constructor(value, line, positioned) {
      super(typeof value === 'string' ? value : (value === undefined ? 'nil' : '(error object is a ' + type(value) + ' value)'));
      this.name = 'LuaError';
      this.value = value;
      this.line = line;
      this.positioned = !!positioned;
    }
  }
  class CpuLimit extends Error {
    constructor() { super('CPU limit exceeded in this frame (infinite loop?)'); this.name = 'CpuLimit'; }
  }
  function rterr(msg) { return new LuaError(msg, S.l, false); }
  function cpu() { S.b = 0; throw new CpuLimit(); }

  // ------------------------------------------------------------ tables
  let nextId = 1;
  class LuaTable {
    constructor() { this.a = []; this.h = null; this.mt = undefined; this.id = 0; }
    get(k) {
      if (typeof k === 'number') {
        const a = this.a;
        if (k > 0 && k <= a.length && (k | 0) === k) return a[k - 1];
      }
      return this.h === null ? undefined : this.h.get(k);
    }
    set(k, v) {
      if (typeof k === 'number') {
        if ((k | 0) === k && k > 0) {
          const a = this.a;
          if (k <= a.length) {
            if (v === undefined && k === a.length) {
              a.pop();
              while (a.length > 0 && a[a.length - 1] === undefined) a.pop();
            } else a[k - 1] = v;
            return;
          }
          if (k === a.length + 1) {
            if (v === undefined) return;
            a.push(v);
            if (this.h !== null && this.h.size > 0) this.migrate();
            return;
          }
        } else if (k !== k) throw rterr('table index is NaN');
      } else if (k === undefined) throw rterr('table index is nil');
      if (v === undefined) { if (this.h !== null) this.h.delete(k); }
      else (this.h || (this.h = new Map())).set(k, v);
    }
    migrate() {
      const h = this.h, a = this.a;
      let k = a.length + 1, v;
      while ((v = h.get(k)) !== undefined) { a.push(v); h.delete(k); k++; }
    }
    length() { return this.a.length; }
  }
  function newTable(arr, kv) {
    const t = new LuaTable();
    if (kv !== undefined && kv.length) {
      for (let i = 0; i < kv.length; i += 2) {
        if (kv[i] === undefined) throw rterr('table index is nil');
        t.set(kv[i], kv[i + 1]);
      }
      if (arr) for (let i = 0; i < arr.length; i++) t.set(i + 1, arr[i]);
      return t;
    }
    if (arr) {
      let n = arr.length;
      while (n > 0 && arr[n - 1] === undefined) n--;
      if (n !== arr.length) arr.length = n;
      t.a = arr;
    }
    return t;
  }
  function tableFromArray(arr) { return newTable(arr.slice()); }

  // ------------------------------------------------------------ multiple values
  class Multi { constructor(v) { this.v = v; } }
  const EMPTY = new Multi([]);
  function first(r) { return r instanceof Multi ? r.v[0] : r; }
  function mr(r) { return r instanceof Multi ? r.v : [r]; }
  function mk(arr) { return arr.length === 1 ? arr[0] : new Multi(arr); }

  // ------------------------------------------------------------ types and strings
  function type(v) {
    switch (typeof v) {
      case 'undefined': return 'nil';
      case 'number': return 'number';
      case 'string': return 'string';
      case 'boolean': return 'boolean';
      case 'function': return 'function';
    }
    if (v instanceof LuaTable) return 'table';
    return 'userdata';
  }

  function fmtG(n, prec) {
    if (n === 0) return 1 / n < 0 ? '-0' : '0';
    if (!isFinite(n)) return n !== n ? (Object.is(n, NaN) ? 'nan' : 'nan') : (n > 0 ? 'inf' : '-inf');
    if (prec === 0) prec = 1;
    const ex = n.toExponential(prec - 1);
    const e = parseInt(ex.slice(ex.indexOf('e') + 1), 10);
    if (e < -4 || e >= prec) {
      let m = ex.slice(0, ex.indexOf('e'));
      if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '');
      return m + 'e' + (e < 0 ? '-' : '+') + (Math.abs(e) < 10 ? '0' : '') + Math.abs(e);
    }
    let f = n.toFixed(Math.max(0, prec - 1 - e));
    if (f.includes('.')) f = f.replace(/0+$/, '').replace(/\.$/, '');
    return f;
  }
  function n2s(n) {
    if (Number.isInteger(n) && Math.abs(n) < 1e16) return String(n);
    return fmtG(n, 14);
  }

  const fnIds = new WeakMap();
  function addr(o) {
    let id;
    if (o instanceof LuaTable) { if (!o.id) o.id = nextId++; id = o.id; }
    else { id = fnIds.get(o); if (!id) { id = nextId++; fnIds.set(o, id); } }
    return '0x' + (0x10000 + id * 16).toString(16).padStart(8, '0');
  }
  function tostring(v) {
    switch (typeof v) {
      case 'undefined': return 'nil';
      case 'string': return v;
      case 'number': return n2s(v);
      case 'boolean': return v ? 'true' : 'false';
      case 'function': return 'function: ' + addr(v);
    }
    if (v instanceof LuaTable) {
      if (v.mt !== undefined) {
        const h = v.mt.get('__tostring');
        if (h !== undefined) {
          const r = first(call(h, "metamethod '__tostring'")(v));
          if (typeof r !== 'string') throw rterr("'__tostring' must return a string");
          return r;
        }
        const nm = v.mt.get('__name');
        if (typeof nm === 'string') return nm + ': ' + addr(v);
      }
      return 'table: ' + addr(v);
    }
    return String(v);
  }

  const NUM_RE = /^[ \t\n\r\f\v]*(-)?(?:0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))[ \t\n\r\f\v]*$/;
  function str2num(s) {
    const m = NUM_RE.exec(s);
    if (!m) return undefined;
    let v;
    if (m[5] !== undefined) v = parseFloat(m[5]);
    else {
      const ip = m[2] || '', fp = m[3] || '';
      if (!ip && !fp) return undefined;
      v = 0;
      for (const ch of ip) v = v * 16 + parseInt(ch, 16);
      let e = 0;
      for (const ch of fp) { v = v * 16 + parseInt(ch, 16); e -= 4; }
      if (m[4]) e += parseInt(m[4], 10);
      v *= Math.pow(2, e);
    }
    return m[1] ? -v : v;
  }
  function tonum(v) { return typeof v === 'number' ? v : typeof v === 'string' ? str2num(v) : undefined; }

  // ------------------------------------------------------------ metatables
  let stringMeta = null; // table with __index = string
  function getmt(v) {
    if (v instanceof LuaTable) return v.mt;
    if (typeof v === 'string') return stringMeta;
    return undefined;
  }
  function getMeta(v, ev) {
    const mt = getmt(v);
    return mt === undefined || mt === null ? undefined : mt.get(ev);
  }

  function truthy(v) { return v !== undefined && v !== false; }

  function call(f, d) {
    if (typeof f === 'function') return f;
    const h = getMeta(f, '__call');
    if (typeof h === 'function') return (...args) => h(f, ...args);
    throw rterr(`attempt to call a ${type(f)} value` + (d ? ` (${d})` : ''));
  }

  function idx(o, k, d) {
    if (o instanceof LuaTable) {
      const v = o.get(k);
      if (v !== undefined || o.mt === undefined) return v;
      return idxMeta(o, k, d);
    }
    if (typeof o === 'string') return stringMeta.get('__index').get(k);
    throw rterr(`attempt to index a ${type(o)} value` + (d ? ` (${d})` : ''));
  }
  function idxMeta(o, k, d) {
    for (let loop = 0; loop < 100; loop++) {
      let h;
      if (o instanceof LuaTable) {
        const v = o.get(k);
        if (v !== undefined) return v;
        if (o.mt === undefined) return undefined;
        h = o.mt.get('__index');
        if (h === undefined) return undefined;
      } else {
        h = getMeta(o, '__index');
        if (h === undefined) throw rterr(`attempt to index a ${type(o)} value` + (d ? ` (${d})` : ''));
      }
      if (typeof h === 'function') return first(h(o, k));
      o = h;
    }
    throw rterr("'__index' chain too long; possible loop");
  }
  function setidx(o, k, v, d) {
    if (o instanceof LuaTable) {
      if (o.mt === undefined) { o.set(k, v); return; }
      for (let loop = 0; loop < 100; loop++) {
        if (o instanceof LuaTable) {
          if (o.mt === undefined || o.get(k) !== undefined) { o.set(k, v); return; }
          const h = o.mt.get('__newindex');
          if (h === undefined) { o.set(k, v); return; }
          if (typeof h === 'function') { h(o, k, v); return; }
          o = h;
        } else {
          const h = getMeta(o, '__newindex');
          if (h === undefined) break;
          if (typeof h === 'function') { h(o, k, v); return; }
          o = h;
        }
      }
    }
    throw rterr(`attempt to index a ${type(o)} value` + (d ? ` (${d})` : ''));
  }
  function rawget(t, k) { return t.get(k); }

  // ------------------------------------------------------------ operators
  function arithMeta(ev, a, b, opName) {
    let h = getMeta(a, ev);
    if (h === undefined) h = getMeta(b, ev);
    if (h !== undefined) return first(call(h, 'metamethod ' + ev)(a, b));
    const bad = tonum(a) === undefined ? a : b;
    if (ev === '__concat') throw rterr(`attempt to concatenate a ${type(bad)} value`);
    if (opName === 'bit') throw rterr(`attempt to perform bitwise operation on a ${type(bad)} value`);
    throw rterr(`attempt to perform arithmetic on a ${type(bad)} value`);
  }
  function arith(ev, a, b, f) {
    if (typeof a !== 'object' && typeof b !== 'object' && typeof a !== 'function' && typeof b !== 'function') {
      const x = tonum(a), y = tonum(b);
      if (x !== undefined && y !== undefined) return f(x, y);
    }
    return arithMeta(ev, a, b);
  }
  const fAdd = (x, y) => x + y, fSub = (x, y) => x - y, fMul = (x, y) => x * y, fDiv = (x, y) => x / y;
  const fMod = (x, y) => { let r = x % y; if (r !== 0 && (r < 0) !== (y < 0)) r += y; return r; };
  const fIdiv = (x, y) => Math.floor(x / y);
  const fPow = (x, y) => Math.pow(x, y);
  function add(a, b) { return typeof a === 'number' && typeof b === 'number' ? a + b : arith('__add', a, b, fAdd); }
  function sub(a, b) { return typeof a === 'number' && typeof b === 'number' ? a - b : arith('__sub', a, b, fSub); }
  function mul(a, b) { return typeof a === 'number' && typeof b === 'number' ? a * b : arith('__mul', a, b, fMul); }
  function div(a, b) { return typeof a === 'number' && typeof b === 'number' ? a / b : arith('__div', a, b, fDiv); }
  function mod(a, b) {
    if (typeof a === 'number' && typeof b === 'number') { let r = a % b; if (r !== 0 && (r < 0) !== (b < 0)) r += b; return r; }
    return arith('__mod', a, b, fMod);
  }
  function idiv(a, b) { return typeof a === 'number' && typeof b === 'number' ? Math.floor(a / b) : arith('__idiv', a, b, fIdiv); }
  function pow(a, b) { return typeof a === 'number' && typeof b === 'number' ? Math.pow(a, b) : arith('__pow', a, b, fPow); }
  function unm(a) {
    if (typeof a === 'number') return -a;
    const h = getMeta(a, '__unm');
    if (h !== undefined) return first(call(h)(a, a));
    const x = tonum(a);
    if (x !== undefined) return -x;
    throw rterr(`attempt to perform arithmetic on a ${type(a)} value`);
  }
  function toint(v, ev, other) {
    const x = tonum(v);
    if (x === undefined) return undefined;
    if (!Number.isInteger(x)) throw rterr('number has no integer representation');
    return x;
  }
  function bitop(ev, a, b, f) {
    if (typeof a === 'number' && typeof b === 'number' && Number.isInteger(a) && Number.isInteger(b)) return f(a, b);
    const ha = getMeta(a, ev) || getMeta(b, ev);
    if (ha !== undefined) return first(call(ha)(a, b));
    const x = toint(a), y = toint(b);
    if (x === undefined || y === undefined) return arithMeta(ev, a, b, 'bit');
    return f(x, y);
  }
  const band = (a, b) => bitop('__band', a, b, (x, y) => x & y);
  const bor = (a, b) => bitop('__bor', a, b, (x, y) => x | y);
  const bxor = (a, b) => bitop('__bxor', a, b, (x, y) => x ^ y);
  const shl = (a, b) => bitop('__shl', a, b, (x, y) => (y >= 32 || y <= -32 ? 0 : y >= 0 ? x << y : x >>> -y));
  const shr = (a, b) => bitop('__shr', a, b, (x, y) => (y >= 32 || y <= -32 ? 0 : y >= 0 ? x >>> y : x << -y));
  function bnot(a) {
    if (typeof a === 'number' && Number.isInteger(a)) return ~a;
    const h = getMeta(a, '__bnot');
    if (h !== undefined) return first(call(h)(a, a));
    const x = toint(a);
    if (x === undefined) throw rterr(`attempt to perform bitwise operation on a ${type(a)} value`);
    return ~x;
  }

  const MAX_STR = 1 << 24;
  function cat(a, b) {
    const ta = typeof a, tb = typeof b;
    if ((ta === 'string' || ta === 'number') && (tb === 'string' || tb === 'number')) {
      const r = (ta === 'string' ? a : n2s(a)) + (tb === 'string' ? b : n2s(b));
      if (r.length > MAX_STR) throw rterr('string too long');
      return r;
    }
    return arithMeta('__concat', a, b);
  }
  function len(v) {
    if (typeof v === 'string') return v.length;
    if (v instanceof LuaTable) {
      if (v.mt !== undefined) { const h = v.mt.get('__len'); if (h !== undefined) return first(call(h)(v)); }
      return v.a.length;
    }
    const h = getMeta(v, '__len');
    if (h !== undefined) return first(call(h)(v));
    throw rterr(`attempt to get length of a ${type(v)} value`);
  }
  function eq(a, b) {
    if (a === b) return true;
    if (a instanceof LuaTable && b instanceof LuaTable) {
      let h = getMeta(a, '__eq');
      if (h === undefined) h = getMeta(b, '__eq');
      if (h !== undefined) return truthy(first(call(h)(a, b)));
    }
    return false;
  }
  function cmpErr(a, b) {
    const ta = type(a), tb = type(b);
    return rterr(ta === tb ? `attempt to compare two ${ta} values` : `attempt to compare ${ta} with ${tb}`);
  }
  function lt(a, b) {
    const ta = typeof a;
    if (ta === typeof b && (ta === 'number' || ta === 'string')) return a < b;
    let h = getMeta(a, '__lt');
    if (h === undefined) h = getMeta(b, '__lt');
    if (h !== undefined) return truthy(first(call(h)(a, b)));
    throw cmpErr(a, b);
  }
  function le(a, b) {
    const ta = typeof a;
    if (ta === typeof b && (ta === 'number' || ta === 'string')) return a <= b;
    let h = getMeta(a, '__le');
    if (h === undefined) h = getMeta(b, '__le');
    if (h !== undefined) return truthy(first(call(h)(a, b)));
    h = getMeta(a, '__lt');
    if (h === undefined) h = getMeta(b, '__lt');
    if (h !== undefined) return !truthy(first(call(h)(b, a)));
    throw cmpErr(a, b);
  }
  function gt(a, b) { return lt(b, a); }
  function ge(a, b) { return le(b, a); }

  function fornum(v, what) {
    if (typeof v === 'number') return v;
    const x = tonum(v);
    if (x === undefined) throw rterr(`'for' ${what} must be a number`);
    return x;
  }

  // ------------------------------------------------------------ iteration
  function next(t, k) {
    if (!(t instanceof LuaTable)) throw argErr(1, 'next', `table expected, got ${type(t)}`);
    const a = t.a;
    let i = -1;
    if (k === undefined) i = 0;
    else if (typeof k === 'number' && (k | 0) === k && k >= 1 && k <= a.length) i = k;
    if (i >= 0) {
      for (; i < a.length; i++) if (a[i] !== undefined) return new Multi([i + 1, a[i]]);
      if (t.h !== null) for (const e of t.h) return new Multi([e[0], e[1]]);
      return undefined;
    }
    if (t.h !== null) {
      let found = false;
      for (const e of t.h) {
        if (found) return new Multi([e[0], e[1]]);
        if (e[0] === k) found = true;
      }
      if (found) return undefined;
    }
    throw rterr("invalid key to 'next'");
  }
  function ipairsAux(t, i) {
    i = i + 1;
    const v = idx(t, i);
    return v === undefined ? undefined : new Multi([i, v]);
  }

  class Iter {
    constructor(r) {
      const f = r[0], s = r[1], c = r[2];
      this.f = f; this.s = s; this.c = c; this.k = undefined; this.v = undefined; this.r = null; this.i = 0; this.mi = null;
      if (f === next && s instanceof LuaTable && c === undefined) this.m = 1;
      else if (f === ipairsAux && s instanceof LuaTable && s.mt === undefined && c === 0) this.m = 2;
      else { this.m = 0; this.f = call(f, "'for' iterator"); }
    }
    step() {
      if (this.m === 1) {
        const a = this.s.a;
        while (this.i < a.length) {
          const v = a[this.i++];
          if (v !== undefined) { this.k = this.i; this.v = v; return true; }
        }
        if (this.mi === null) { if (this.s.h === null) return false; this.mi = this.s.h.entries(); }
        const n = this.mi.next();
        if (n.done) return false;
        this.k = n.value[0]; this.v = n.value[1];
        return true;
      }
      if (this.m === 2) {
        const a = this.s.a, i = this.i;
        if (i < a.length && a[i] !== undefined) { this.i = i + 1; this.k = i + 1; this.v = a[i]; return true; }
        return false;
      }
      const r = this.f(this.s, this.c);
      if (r instanceof Multi) { this.r = r.v; this.k = r.v[0]; this.v = r.v[1]; } else { this.r = null; this.k = r; this.v = undefined; }
      if (this.k === undefined) return false;
      this.c = this.k;
      return true;
    }
    x(n) { return this.r === null ? undefined : this.r[n]; }
  }
  function iter(r) { return new Iter(r); }

  // ------------------------------------------------------------ errors
  // Turns any exception into the error value that pcall will see.
  function errValue(e) {
    if (e instanceof LuaError) {
      if (!e.positioned && typeof e.value === 'string') { e.value = `${CHUNK}:${e.line}: ${e.value}`; e.positioned = true; }
      return e.value;
    }
    if (e instanceof RangeError && /call stack|recursion/i.test(e.message)) return `${CHUNK}:${S.l}: stack overflow (infinite recursion?)`;
    return `${CHUNK}:${S.l}: ` + (e && e.message ? e.message : String(e));
  }
  // Message and line to show an uncaught error.
  function describeError(e) {
    if (e instanceof CpuLimit) return { msg: e.message, line: S.l };
    if (e instanceof LuaError) {
      let msg = typeof e.value === 'string' ? e.value : tostringSafe(e.value);
      msg = msg.replace(new RegExp('^' + CHUNK + ':\\d+: '), '');
      return { msg, line: e.line };
    }
    if (e instanceof RangeError && /call stack|recursion/i.test(e.message)) return { msg: 'stack overflow (infinite recursion?)', line: S.l };
    return { msg: e && e.message ? e.message : String(e), line: S.l };
  }
  function tostringSafe(v) { try { return tostring(v); } catch (e) { return type(v); } }

  // ------------------------------------------------------------ argument helpers
  function argErr(n, fname, msg) { return rterr(`bad argument #${n} to '${fname}' (${msg})`); }
  function checkTable(v, n, fname) {
    if (!(v instanceof LuaTable)) throw argErr(n, fname, `table expected, got ${type(v)}`);
    return v;
  }
  function checkNum(v, n, fname) {
    const x = tonum(v);
    if (x === undefined) throw argErr(n, fname, `number expected, got ${type(v)}`);
    return x;
  }
  function optNum(v, n, fname, d) { return v === undefined ? d : checkNum(v, n, fname); }
  function checkInt(v, n, fname) {
    const x = checkNum(v, n, fname);
    if (!Number.isInteger(x)) {
      if (!isFinite(x)) throw argErr(n, fname, 'number has no integer representation');
      return Math.floor(x);
    }
    return x;
  }
  function optInt(v, n, fname, d) { return v === undefined ? d : checkInt(v, n, fname); }
  function checkStr(v, n, fname) {
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return n2s(v);
    throw argErr(n, fname, `string expected, got ${type(v)}`);
  }

  // ------------------------------------------------------------ Lua patterns (port of lstrlib.c)
  const CAP_UNF = -1, CAP_POS = -2, MAXCCALLS = 200;
  const SPECIALS = /[\^$*+?.()[\]%-]/;
  function patErr(m) { return rterr('malformed pattern (' + m + ')'); }

  function classEnd(ms, p) {
    const pat = ms.p;
    if (p >= pat.length) throw patErr('ends with an escape character');
    const c = pat[p++];
    if (c === '%') {
      if (p >= pat.length) throw patErr("ends with '%'");
      return p + 1;
    }
    if (c === '[') {
      if (pat[p] === '^') p++;
      do {
        if (p >= pat.length) throw patErr("missing ']'");
        const cc = pat[p++];
        if (cc === '%' && p < pat.length) p++;
      } while (pat[p] !== ']');
      return p + 1;
    }
    return p;
  }
  function matchClass(c, cl) {
    let res;
    switch (cl.toLowerCase()) {
      case 'a': res = (c >= 65 && c <= 90) || (c >= 97 && c <= 122); break;
      case 'c': res = c < 32 || c === 127; break;
      case 'd': res = c >= 48 && c <= 57; break;
      case 'g': res = c > 32 && c < 127; break;
      case 'l': res = c >= 97 && c <= 122; break;
      case 'p': res = (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126); break;
      case 's': res = c === 32 || (c >= 9 && c <= 13); break;
      case 'u': res = c >= 65 && c <= 90; break;
      case 'w': res = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122); break;
      case 'x': res = (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102); break;
      default: return cl.charCodeAt(0) === c;
    }
    if (cl >= 'A' && cl <= 'Z') return !res;
    return res;
  }
  function matchBracket(ms, c, p, ec) {
    const pat = ms.p;
    let sig = true;
    if (pat[p + 1] === '^') { sig = false; p++; }
    while (++p < ec) {
      if (pat[p] === '%') { p++; if (matchClass(c, pat[p])) return sig; }
      else if (pat[p + 1] === '-' && p + 2 < ec) {
        p += 2;
        if (pat.charCodeAt(p - 2) <= c && c <= pat.charCodeAt(p)) return sig;
      } else if (pat.charCodeAt(p) === c) return sig;
    }
    return !sig;
  }
  function singleMatch(ms, s, p, ep) {
    if (s >= ms.s.length) return false;
    const c = ms.s.charCodeAt(s);
    switch (ms.p[p]) {
      case '.': return true;
      case '%': return matchClass(c, ms.p[p + 1]);
      case '[': return matchBracket(ms, c, p, ep - 1);
      default: return ms.p.charCodeAt(p) === c;
    }
  }
  function doMatch(ms, s, p) {
    if (ms.depth-- === 0) throw rterr('pattern too complex');
    const pat = ms.p, src = ms.s;
    try {
      for (;;) {
        if (p >= pat.length) return s;
        switch (pat[p]) {
          case '(':
            if (pat[p + 1] === ')') return startCapture(ms, s, p + 2, CAP_POS);
            return startCapture(ms, s, p + 1, CAP_UNF);
          case ')':
            return endCapture(ms, s, p + 1);
          case '$':
            if (p + 1 === pat.length) return s === src.length ? s : -1;
            break;
          case '%': {
            const nx = pat[p + 1];
            if (nx === 'b') {
              s = matchBalance(ms, s, p + 2);
              if (s !== -1) { p += 4; continue; }
              return -1;
            }
            if (nx === 'f') {
              p += 2;
              if (pat[p] !== '[') throw patErr("missing '[' after '%f'");
              const ep = classEnd(ms, p);
              const prev = s === 0 ? 0 : src.charCodeAt(s - 1);
              const cur = s < src.length ? src.charCodeAt(s) : 0;
              if (!matchBracket(ms, prev, p, ep - 1) && matchBracket(ms, cur, p, ep - 1)) { p = ep; continue; }
              return -1;
            }
            if (nx >= '0' && nx <= '9') {
              s = matchCapture(ms, s, nx.charCodeAt(0));
              if (s !== -1) { p += 2; continue; }
              return -1;
            }
            break;
          }
        }
        // default case
        const ep = classEnd(ms, p);
        const epc = pat[ep];
        if (!singleMatch(ms, s, p, ep)) {
          if (epc === '*' || epc === '?' || epc === '-') { p = ep + 1; continue; }
          return -1;
        }
        switch (epc) {
          case '?': {
            const res = doMatch(ms, s + 1, ep + 1);
            if (res !== -1) return res;
            p = ep + 1; continue;
          }
          case '+': return maxExpand(ms, s + 1, p, ep);
          case '*': return maxExpand(ms, s, p, ep);
          case '-': return minExpand(ms, s, p, ep);
          default: s++; p = ep; continue;
        }
      }
    } finally { ms.depth++; }
  }
  function maxExpand(ms, s, p, ep) {
    let i = 0;
    while (singleMatch(ms, s + i, p, ep)) i++;
    while (i >= 0) {
      const res = doMatch(ms, s + i, ep + 1);
      if (res !== -1) return res;
      i--;
    }
    return -1;
  }
  function minExpand(ms, s, p, ep) {
    for (;;) {
      const res = doMatch(ms, s, ep + 1);
      if (res !== -1) return res;
      if (singleMatch(ms, s, p, ep)) s++; else return -1;
    }
  }
  function startCapture(ms, s, p, what) {
    if (ms.level >= 32) throw rterr('too many captures');
    ms.cap[ms.level] = { init: s, len: what };
    ms.level++;
    const res = doMatch(ms, s, p);
    if (res === -1) ms.level--;
    return res;
  }
  function endCapture(ms, s, p) {
    let l = -1;
    for (let i = ms.level - 1; i >= 0; i--) if (ms.cap[i].len === CAP_UNF) { l = i; break; }
    if (l < 0) throw patErr('invalid capture');
    ms.cap[l].len = s - ms.cap[l].init;
    const res = doMatch(ms, s, p);
    if (res === -1) ms.cap[l].len = CAP_UNF;
    return res;
  }
  function matchBalance(ms, s, p) {
    if (p + 1 >= ms.p.length) throw patErr("missing arguments to '%b'");
    const src = ms.s;
    if (s >= src.length || src[s] !== ms.p[p]) return -1;
    const b = ms.p[p], e = ms.p[p + 1];
    let cont = 1;
    while (++s < src.length) {
      if (src[s] === e) { if (--cont === 0) return s + 1; } else if (src[s] === b) cont++;
    }
    return -1;
  }
  function matchCapture(ms, s, l) {
    l -= 49;
    if (l < 0 || l >= ms.level || ms.cap[l].len === CAP_UNF) throw rterr('invalid capture index %' + (l + 1));
    const c = ms.cap[l];
    const str = ms.s.substr(c.init, c.len);
    if (ms.s.length - s >= c.len && ms.s.substr(s, c.len) === str) return s + c.len;
    return -1;
  }
  function getCapture(ms, i, s, e) {
    if (i >= ms.level) {
      if (i === 0) return ms.s.slice(s, e);
      throw rterr('invalid capture index %' + (i + 1));
    }
    const c = ms.cap[i];
    if (c.len === CAP_UNF) throw rterr('unfinished capture');
    if (c.len === CAP_POS) return c.init + 1;
    return ms.s.substr(c.init, c.len);
  }
  function captures(ms, s, e, wholeIfNone) {
    const n = ms.level === 0 && wholeIfNone ? 1 : ms.level;
    const out = [];
    for (let i = 0; i < n; i++) out.push(getCapture(ms, i, s, e));
    return out;
  }
  function newMS(s, p) { return { s, p, level: 0, cap: [], depth: MAXCCALLS }; }

  function posrelat(pos, len) {
    if (pos >= 0) return pos;
    if (-pos > len) return 0;
    return len + pos + 1;
  }

  function strFindAux(isFind, s, pat, init, plain, fname) {
    s = checkStr(s, 1, fname);
    pat = checkStr(pat, 2, fname);
    const ls = s.length;
    let st = posrelat(optInt(init, 3, fname, 1), ls);
    if (st < 1) st = 1;
    if (st > ls + 1) return undefined;
    if (isFind && (truthy(plain) || !SPECIALS.test(pat))) {
      const k = s.indexOf(pat, st - 1);
      return k < 0 ? undefined : new Multi([k + 1, k + pat.length]);
    }
    const ms = newMS(s, pat);
    const anchor = pat[0] === '^';
    const p0 = anchor ? 1 : 0;
    let s1 = st - 1;
    do {
      ms.level = 0; ms.depth = MAXCCALLS;
      const e = doMatch(ms, s1, p0);
      if (e !== -1) {
        if (isFind) return new Multi([s1 + 1, e].concat(captures(ms, -1, -1, false)));
        return mk(captures(ms, s1, e, true));
      }
    } while (s1++ < ls && !anchor);
    return undefined;
  }

  function gmatch(s, pat) {
    s = checkStr(s, 1, 'gmatch');
    pat = checkStr(pat, 2, 'gmatch');
    let src = 0, lastMatch = -1;
    return function () {
      const ms = newMS(s, pat);
      for (; src <= s.length; src++) {
        ms.level = 0; ms.depth = MAXCCALLS;
        const e = doMatch(ms, src, 0);
        if (e !== -1 && e !== lastMatch) {
          const st = src;
          src = lastMatch = e;
          return mk(captures(ms, st, e, true));
        }
      }
      return undefined;
    };
  }

  function gsub(s, pat, repl, maxN) {
    s = checkStr(s, 1, 'gsub');
    pat = checkStr(pat, 2, 'gsub');
    const tr = type(repl);
    if (!(tr === 'number' || tr === 'string' || tr === 'table' || tr === 'function')) throw argErr(3, 'gsub', `string/function/table expected, got ${tr}`);
    const max = maxN === undefined ? s.length + 1 : checkInt(maxN, 4, 'gsub');
    const anchor = pat[0] === '^';
    const p0 = anchor ? 1 : 0;
    const ms = newMS(s, pat);
    let src = 0, lastMatch = -1, n = 0;
    let out = '';
    while (n < max) {
      ms.level = 0; ms.depth = MAXCCALLS;
      const e = doMatch(ms, src, p0);
      if (e !== -1 && e !== lastMatch) {
        n++;
        const whole = s.slice(src, e);
        let v;
        if (tr === 'string' || tr === 'number') {
          const r = tr === 'number' ? n2s(repl) : repl;
          v = '';
          for (let i = 0; i < r.length; i++) {
            const ch = r[i];
            if (ch !== '%') { v += ch; continue; }
            i++;
            const d = r[i];
            if (d === '%') v += '%';
            else if (d >= '0' && d <= '9') {
              const cv = d === '0' ? whole : getCapture(ms, d.charCodeAt(0) - 49, src, e);
              v += typeof cv === 'number' ? n2s(cv) : cv;
            } else throw rterr("invalid use of '%' in replacement string");
          }
        } else {
          const c0 = getCapture(ms, 0, src, e);
          let r;
          if (tr === 'table') r = idx(repl, c0);
          else r = first(repl(...captures(ms, src, e, true)));
          if (r === undefined || r === false) v = whole;
          else if (typeof r === 'string' || typeof r === 'number') v = typeof r === 'number' ? n2s(r) : r;
          else throw rterr(`invalid replacement value (a ${type(r)})`);
        }
        out += v;
        if (out.length > MAX_STR) throw rterr('string too long');
        src = lastMatch = e;
      } else if (src < s.length) out += s[src++];
      else break;
      if (anchor) break;
    }
    if (src < s.length) out += s.slice(src);
    return new Multi([out, n]);
  }

  // ------------------------------------------------------------ string.format
  function format(fmt, ...args) {
    fmt = checkStr(fmt, 1, 'format');
    let out = '', ai = 0;
    for (let i = 0; i < fmt.length; i++) {
      const ch = fmt[i];
      if (ch !== '%') { out += ch; continue; }
      i++;
      if (fmt[i] === '%') { out += '%'; continue; }
      const m = /^([-+ #0]*)(\d{0,2})(?:\.(\d{0,2}))?([diouxXeEfFgGqscaA])/.exec(fmt.slice(i));
      if (!m) throw rterr(`invalid option '%${fmt[i] || ''}' to 'format'`);
      i += m[0].length - 1;
      const flags = m[1], width = m[2] ? parseInt(m[2], 10) : 0, prec = m[3] !== undefined ? (m[3] === '' ? 0 : parseInt(m[3], 10)) : -1;
      const conv = m[4];
      const n = ++ai;
      if (n > args.length) throw argErr(n + 1, 'format', 'no value');
      const arg = args[n - 1];
      let body, isNum = true, neg = false, prefix = '', zeroPad = true;
      switch (conv) {
        case 'd': case 'i': {
          let x = checkNum(arg, n + 1, 'format');
          if (!Number.isInteger(x)) throw argErr(n + 1, 'format', 'number has no integer representation');
          neg = x < 0; body = String(Math.abs(x));
          if (prec >= 0) { body = body.padStart(prec, '0'); zeroPad = false; }   // C ignores the 0 flag with a precision
          break;
        }
        case 'u': case 'o': case 'x': case 'X': {
          let x = checkNum(arg, n + 1, 'format');
          if (!Number.isInteger(x)) throw argErr(n + 1, 'format', 'number has no integer representation');
          if (x < 0) x = x >>> 0;
          body = x.toString(conv === 'o' ? 8 : conv === 'u' ? 10 : 16);
          if (conv === 'X') body = body.toUpperCase();
          if (prec >= 0) { body = body.padStart(prec, '0'); zeroPad = false; }
          if (flags.includes('#') && conv !== 'u' && x !== 0) prefix = conv === 'o' ? '0' : conv === 'x' ? '0x' : '0X';
          break;
        }
        case 'c': isNum = false; body = String.fromCharCode(checkInt(arg, n + 1, 'format')); break;
        case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': {
          const x = checkNum(arg, n + 1, 'format');
          neg = x < 0 || Object.is(x, -0);
          const ax = Math.abs(x);
          const p = prec < 0 ? 6 : prec;
          if (!isFinite(ax)) { body = ax !== ax ? 'nan' : 'inf'; zeroPad = false; }   // C pads nan/inf with spaces
          else if (conv === 'f' || conv === 'F') body = ax.toFixed(Math.min(p, 100));
          else if (conv === 'e' || conv === 'E') {
            const s2 = ax.toExponential(Math.min(p, 100));
            body = s2.replace(/e([+-])(\d)$/, 'e$10$2');
          } else {
            body = fmtG(ax, p);
            if (flags.includes('#') && !body.includes('.')) body += '.';
          }
          if (conv === 'E' || conv === 'G' || conv === 'F') body = body.toUpperCase();
          break;
        }
        case 'a': case 'A': throw rterr("'%a' is not supported in 'format'");
        case 's': {
          isNum = false;
          body = tostring(arg);
          if (prec >= 0) body = body.slice(0, prec);
          break;
        }
        case 'q': {
          isNum = false;
          if (typeof arg === 'string') {
            body = '"' + arg.replace(/[\\"\n\r\0]/g, c => (c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\0' ? '\\0' : '\\' + c)) + '"';
          } else if (typeof arg === 'number') body = Number.isInteger(arg) ? String(arg) : (arg === Infinity ? '1e9999' : arg === -Infinity ? '-1e9999' : arg !== arg ? '(0/0)' : String(arg));
          else body = tostring(arg);
          break;
        }
      }
      if (isNum) {
        // zeros go between the sign/prefix and the digits, as in C: %08X -> 000000FF, %#08x -> 0x0000ff
        const sign = (neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + prefix;
        if (zeroPad && flags.includes('0') && !flags.includes('-')) body = sign + body.padStart(width - sign.length, '0');
        else body = sign + body;
      }
      if (body.length < width) body = flags.includes('-') ? body.padEnd(width) : body.padStart(width);
      out += body;
      if (out.length > MAX_STR) throw rterr('string too long');
    }
    return out;
  }

  // ------------------------------------------------------------ standard library
  function libTable(obj) {
    const t = new LuaTable();
    for (const k of Object.keys(obj)) t.set(k, obj[k]);
    return t;
  }

  function sortTable(t, comp) {
    checkTable(t, 1, 'sort');
    const a = t.a;
    let cmp;
    if (comp === undefined) cmp = (x, y) => (lt(x, y) ? -1 : lt(y, x) ? 1 : 0);
    else {
      const f = call(comp, 'comparison function');
      cmp = (x, y) => (truthy(first(f(x, y))) ? -1 : truthy(first(f(y, x))) ? 1 : 0);
    }
    for (let i = 0; i < a.length; i++) if (a[i] === undefined) throw rterr("invalid value (nil) in table for 'sort'");
    a.sort(cmp);
  }

  const stringLib = libTable({
    byte(s, i, j) {
      s = checkStr(s, 1, 'byte');
      const l = s.length;
      let a = posrelat(optInt(i, 2, 'byte', 1), l);
      let b = posrelat(optInt(j, 3, 'byte', a), l);
      if (a < 1) a = 1;
      if (b > l) b = l;
      const out = [];
      for (let k = a; k <= b; k++) out.push(s.charCodeAt(k - 1));
      return out.length === 1 ? out[0] : new Multi(out);
    },
    char(...codes) { return codes.map((c, i) => String.fromCharCode(checkInt(c, i + 1, 'char'))).join(''); },
    find(s, p, init, plain) { return strFindAux(true, s, p, init, plain, 'find'); },
    match(s, p, init) { return strFindAux(false, s, p, init, false, 'match'); },
    gmatch,
    gsub,
    format,
    len(s) { return checkStr(s, 1, 'len').length; },
    lower(s) { return checkStr(s, 1, 'lower').toLowerCase(); },
    upper(s) { return checkStr(s, 1, 'upper').toUpperCase(); },
    rep(s, n, sep) {
      s = checkStr(s, 1, 'rep');
      n = checkInt(n, 2, 'rep');
      if (n <= 0) return '';
      const sp = sep === undefined ? '' : checkStr(sep, 3, 'rep');
      if ((s.length + sp.length) * n > MAX_STR) throw rterr('resulting string too large');
      return sp ? Array(n).fill(s).join(sp) : s.repeat(n);
    },
    reverse(s) { return checkStr(s, 1, 'reverse').split('').reverse().join(''); },
    sub(s, i, j) {
      s = checkStr(s, 1, 'sub');
      const l = s.length;
      let a = posrelat(optInt(i, 2, 'sub', 1), l);
      let b = posrelat(optInt(j, 3, 'sub', -1), l);
      if (a < 1) a = 1;
      if (b > l) b = l;
      return a > b ? '' : s.slice(a - 1, b);
    },
  });
  stringMeta = libTable({ __index: stringLib });

  const tableLib = libTable({
    insert(t, a, b) {
      checkTable(t, 1, 'insert');
      const n = arguments.length;
      const e = len(t) + 1;
      if (n === 2) { t.set(e, a); return; }
      if (n !== 3) throw rterr("wrong number of arguments to 'insert'");
      const pos = checkInt(a, 2, 'insert');
      if (pos < 1 || pos > e) throw argErr(2, 'insert', 'position out of bounds');
      if (t.mt === undefined && t.a.length === e - 1) {
        if (b === undefined) { for (let i = e; i > pos; i--) t.set(i, t.get(i - 1)); t.set(pos, b); return; }
        t.a.splice(pos - 1, 0, b);
        if (t.h !== null && t.h.size) t.migrate();
        return;
      }
      for (let i = e; i > pos; i--) setidx(t, i, idx(t, i - 1));
      setidx(t, pos, b);
    },
    remove(t, pos) {
      checkTable(t, 1, 'remove');
      const size = len(t);
      if (pos === undefined) pos = size;
      else {
        pos = checkInt(pos, 2, 'remove');
        if (pos !== size && (pos < 1 || pos > size + 1)) throw argErr(2, 'remove', 'position out of bounds');
      }
      if (t.mt === undefined && t.a.length === size && pos >= 1 && pos <= size) {
        const v = t.a.splice(pos - 1, 1)[0];
        while (t.a.length > 0 && t.a[t.a.length - 1] === undefined) t.a.pop();
        return v;
      }
      const v = idx(t, pos);
      for (; pos < size; pos++) setidx(t, pos, idx(t, pos + 1));
      setidx(t, pos, undefined);
      return v;
    },
    concat(t, sep, i, j) {
      checkTable(t, 1, 'concat');
      sep = sep === undefined ? '' : checkStr(sep, 2, 'concat');
      const a = optInt(i, 3, 'concat', 1), b = optInt(j, 4, 'concat', len(t));
      const parts = [];
      for (let k = a; k <= b; k++) {
        const v = idx(t, k);
        if (typeof v === 'string') parts.push(v);
        else if (typeof v === 'number') parts.push(n2s(v));
        else throw rterr(`invalid value (at index ${k}) in table for 'concat'`);
      }
      const r = parts.join(sep);
      if (r.length > MAX_STR) throw rterr('string too long');
      return r;
    },
    sort: sortTable,
    unpack,
    pack(...args) { const t = newTable(args.slice()); t.set('n', args.length); return t; },
  });
  function unpack(t, i, j) {
    const a = optInt(i, 2, 'unpack', 1), b = j === undefined ? len(t) : checkInt(j, 3, 'unpack');
    if (a > b) return EMPTY;
    if (b - a >= 1e6) throw rterr("too many results to unpack");
    const out = new Array(b - a + 1);
    if (t instanceof LuaTable && t.mt === undefined) for (let k = a; k <= b; k++) out[k - a] = t.get(k);
    else for (let k = a; k <= b; k++) out[k - a] = idx(t, k);
    return mk(out);
  }

  function makeMathLib(rt) {
    const M = libTable({
      abs: x => Math.abs(checkNum(x, 1, 'abs')),
      ceil: x => Math.ceil(checkNum(x, 1, 'ceil')),
      floor: x => Math.floor(checkNum(x, 1, 'floor')),
      sqrt: x => Math.sqrt(checkNum(x, 1, 'sqrt')),
      sin: x => Math.sin(checkNum(x, 1, 'sin')),
      cos: x => Math.cos(checkNum(x, 1, 'cos')),
      tan: x => Math.tan(checkNum(x, 1, 'tan')),
      asin: x => Math.asin(checkNum(x, 1, 'asin')),
      acos: x => Math.acos(checkNum(x, 1, 'acos')),
      atan: (y, x) => Math.atan2(checkNum(y, 1, 'atan'), optNum(x, 2, 'atan', 1)),
      exp: x => Math.exp(checkNum(x, 1, 'exp')),
      log: (x, b) => {
        x = checkNum(x, 1, 'log');
        if (b === undefined) return Math.log(x);
        b = checkNum(b, 2, 'log');
        return b === 2 ? Math.log2(x) : b === 10 ? Math.log10(x) : Math.log(x) / Math.log(b);
      },
      fmod: (a, b) => {
        a = checkNum(a, 1, 'fmod'); b = checkNum(b, 2, 'fmod');
        if (b === 0 && Number.isInteger(a) && Number.isInteger(b)) throw argErr(2, 'fmod', 'zero');
        return a % b;
      },
      modf: x => {
        x = checkNum(x, 1, 'modf');
        const ip = x >= 0 ? Math.floor(x) : Math.ceil(x);
        return new Multi([ip, isFinite(x) ? x - ip : 0]);
      },
      deg: x => checkNum(x, 1, 'deg') * 180 / Math.PI,
      rad: x => checkNum(x, 1, 'rad') * Math.PI / 180,
      max: (...a) => {
        if (!a.length) throw argErr(1, 'max', 'number expected, got no value');
        let m = checkNum(a[0], 1, 'max');
        for (let i = 1; i < a.length; i++) { const v = checkNum(a[i], i + 1, 'max'); if (v > m) m = v; }
        return m;
      },
      min: (...a) => {
        if (!a.length) throw argErr(1, 'min', 'number expected, got no value');
        let m = checkNum(a[0], 1, 'min');
        for (let i = 1; i < a.length; i++) { const v = checkNum(a[i], i + 1, 'min'); if (v < m) m = v; }
        return m;
      },
      tointeger: x => (typeof x === 'number' && Number.isInteger(x) ? x : undefined),
      type: x => (typeof x !== 'number' ? undefined : Number.isInteger(x) ? 'integer' : 'float'),
      ult: (a, b) => (checkInt(a, 1, 'ult') >>> 0) < (checkInt(b, 2, 'ult') >>> 0),
      random: (m, n) => {
        const r = rt.random();
        if (m === undefined) return r;
        let lo = 1, hi;
        if (n === undefined) hi = checkInt(m, 1, 'random');
        else { lo = checkInt(m, 1, 'random'); hi = checkInt(n, 2, 'random'); }
        if (lo > hi) throw argErr(n === undefined ? 1 : 2, 'random', 'interval is empty');
        return lo + Math.floor(r * (hi - lo + 1));
      },
      randomseed: x => { rt.seed(x === undefined ? Date.now() : checkNum(x, 1, 'randomseed')); },
    });
    M.set('pi', Math.PI);
    M.set('huge', Infinity);
    M.set('maxinteger', Number.MAX_SAFE_INTEGER);
    M.set('mininteger', Number.MIN_SAFE_INTEGER);
    return M;
  }

  // Deterministic generator (mulberry32) so games are reproducible with randomseed()
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Creates a new global environment (_G) with the standard library.
  function createRuntime(opts) {
    opts = opts || {};
    const G = new LuaTable();
    G.h = new Map();
    const rt = { G };
    rt.random = rng((opts.seed !== undefined ? opts.seed : Date.now()) ^ 0x5eed);
    rt.seed = n => { rt.random = rng(Math.floor(n * 1000) ^ 0x5eed); };
    const print = opts.print || (s => console.log(s));

    const base = {
      assert(v, msg, ...rest) {
        if (truthy(v)) return mk([v, msg, ...rest].slice(0, arguments.length));
        if (msg === undefined) throw new LuaError('assertion failed!', S.l, true);
        throw new LuaError(msg, S.l, true);
      },
      error(v, level) {
        level = level === undefined ? 1 : tonum(level);
        if (typeof v === 'string' && level > 0) throw new LuaError(`${CHUNK}:${S.l}: ${v}`, S.l, true);
        throw new LuaError(v, S.l, true);
      },
      getmetatable(v) {
        const mt = getmt(v);
        if (mt === undefined || mt === null) return undefined;
        const p = mt.get('__metatable');
        return p !== undefined ? p : mt;
      },
      setmetatable(t, mt) {
        checkTable(t, 1, 'setmetatable');
        if (mt !== undefined && !(mt instanceof LuaTable)) throw argErr(2, 'setmetatable', 'nil or table expected');
        if (t.mt !== undefined && t.mt.get('__metatable') !== undefined) throw rterr('cannot change a protected metatable');
        t.mt = mt;
        return t;
      },
      ipairs(t) {
        if (t === undefined) throw argErr(1, 'ipairs', 'table expected, got nil');
        return new Multi([ipairsAux, t, 0]);
      },
      pairs(t) {
        const h = getMeta(t, '__pairs');
        if (h !== undefined) { const r = mr(call(h)(t)); return new Multi([r[0], r[1], r[2]]); }
        checkTable(t, 1, 'pairs');
        return new Multi([next, t, undefined]);
      },
      next,
      pcall(f, ...args) {
        try {
          const r = call(f)(...args);
          return r instanceof Multi ? new Multi([true].concat(r.v)) : new Multi([true, r]);
        } catch (e) {
          if (e instanceof CpuLimit) throw e;
          return new Multi([false, errValue(e)]);
        }
      },
      xpcall(f, handler, ...args) {
        try {
          const r = call(f)(...args);
          return r instanceof Multi ? new Multi([true].concat(r.v)) : new Multi([true, r]);
        } catch (e) {
          if (e instanceof CpuLimit) throw e;
          return new Multi([false].concat(mr(call(handler)(errValue(e)))));
        }
      },
      print(...args) { print(args.map(tostring).join('\t')); },
      rawequal: (a, b) => a === b,
      rawget(t, k) { checkTable(t, 1, 'rawget'); return t.get(k); },
      rawset(t, k, v) { checkTable(t, 1, 'rawset'); t.set(k, v); return t; },
      rawlen(v) {
        if (v instanceof LuaTable) return v.a.length;
        if (typeof v === 'string') return v.length;
        throw argErr(1, 'rawlen', 'table or string expected');
      },
      select(n, ...args) {
        if (n === '#') return args.length;
        n = checkInt(n, 1, 'select');
        if (n < 0) n = args.length + n;
        else if (n === 0) throw argErr(1, 'select', 'index out of range');
        else n--;
        if (n < 0) throw argErr(1, 'select', 'index out of range');
        return mk(args.slice(n));
      },
      tonumber(v, base) {
        if (base === undefined) return typeof v === 'number' ? v : typeof v === 'string' ? str2num(v) : undefined;
        base = checkInt(base, 2, 'tonumber');
        if (base < 2 || base > 36) throw argErr(2, 'tonumber', 'base out of range');
        const s = checkStr(v, 1, 'tonumber').trim().toLowerCase();
        let neg = false, i = 0, r = 0;
        if (s[0] === '-') { neg = true; i = 1; }
        if (i >= s.length) return undefined;
        for (; i < s.length; i++) {
          const d = parseInt(s[i], 36);
          if (isNaN(d) || d >= base) return undefined;
          r = r * base + d;
        }
        return neg ? -r : r;
      },
      tostring,
      type(v) { if (arguments.length === 0) throw argErr(1, 'type', 'value expected'); return type(v); },
      unpack,
      load(chunk, chunkname, mode, env) {
        if (typeof chunk !== 'string') return new Multi([undefined, "'load' only accepts strings in Return64"]);
        try {
          return R64.Lua.loadString(rt, chunk, env);
        } catch (e) {
          return new Multi([undefined, String(e.message || e)]);
        }
      },
    };
    for (const k of Object.keys(base)) G.set(k, base[k]);
    G.set('_G', G);
    G.set('_VERSION', 'Lua 5.3');
    G.set('string', stringLib);
    G.set('table', tableLib);
    G.set('math', makeMathLib(rt));
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    G.set('os', libTable({
      time: () => Math.floor(Date.now() / 1000),
      clock: () => ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) / 1000,
    }));
    return rt;
  }

  // Functions used by the generated code (passed as the $R parameter)
  const HELPERS = {
    S, cpu, LuaTable, Multi, EMPTY, first, mr, mk, truthy, call, idx, setidx, newTable,
    add, sub, mul, div, mod, idiv, pow, unm, band, bor, bxor, shl, shr, bnot, cat, len,
    eq, lt, le, gt, ge, fornum, iter, rterr, idxMeta,
  };

  R64.Lua = {
    S, LuaTable, Multi, EMPTY, LuaError, CpuLimit, HELPERS, createRuntime, newTable, tableFromArray,
    tostring, type, first, mr, mk, truthy, idx, setidx, call, describeError, errValue, n2s, fmtG, str2num, rterr,
  };
})();
