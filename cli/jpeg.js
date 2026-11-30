// Return64 - dependency-free baseline JPEG reader (for the textures of .glb models).
// The browser uses createImageBitmap; this one is for Node. The same algorithm is in native/src/jpeg.c.
//
// With dcOnly = true (the default if it is 1024x1024 or larger) it returns the image shrunk 8 times using only the average of each block (the
// DC coefficient): large textures get reduced to 128 px at most anyway, and this way the IDCT is not needed.
'use strict';

const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const COS = new Float64Array(64);   // COS[x * 8 + u] = c(u) * cos((2x + 1) u pi / 16) / 2
for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) COS[x * 8 + u] = (u ? 1 : Math.SQRT1_2) * Math.cos((2 * x + 1) * u * Math.PI / 16) / 2;

function huffman(counts, syms) {
  const maxcode = new Int32Array(18).fill(-1), mincode = new Int32Array(17), valptr = new Int32Array(17);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    valptr[l] = k; mincode[l] = code;
    code += counts[l - 1]; k += counts[l - 1];
    if (counts[l - 1]) maxcode[l] = code - 1;
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff;
  return { maxcode, mincode, valptr, syms };
}

function decodeJPEG(buf, dcOnly) {
  const b = buf;
  if (b[0] !== 0xFF || b[1] !== 0xD8) throw new Error('not a JPEG');
  const qt = [], dcT = [], acT = [];
  let p = 2, w = 0, h = 0, comps = null, interval = 0, hmax = 1, vmax = 1, mx = 0, my = 0;
  const u16 = o => (b[o] << 8) | b[o + 1];
  for (;;) {
    while (p < b.length && b[p] !== 0xFF) p++;
    while (p < b.length && b[p] === 0xFF) p++;
    if (p >= b.length) throw new Error('truncated JPEG');
    const m = b[p++];
    if (m === 0xD9) break;
    if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01) continue;
    const len = u16(p), end = p + len;
    if (end > b.length) throw new Error('truncated JPEG');
    if (m === 0xDB) {
      let q = p + 2;
      while (q < end) {
        const pq = b[q] >> 4, tq = b[q] & 15; q++;
        const t = new Int32Array(64);
        for (let i = 0; i < 64; i++) { t[i] = pq ? u16(q + i * 2) : b[q + i]; }
        q += pq ? 128 : 64;
        qt[tq & 3] = t;
      }
    } else if (m === 0xC0 || m === 0xC1) {
      if (b[p + 2] !== 8) throw new Error('12-bit JPEG not supported');
      h = u16(p + 3); w = u16(p + 5);
      const n = b[p + 7];
      if (!w || !h || (n !== 1 && n !== 3)) throw new Error('JPEG with unsupported format');
      comps = [];
      for (let i = 0; i < n; i++) {
        const o = p + 8 + i * 3;
        comps.push({ id: b[o], h: Math.max(1, b[o + 1] >> 4), v: Math.max(1, b[o + 1] & 15), tq: b[o + 2] & 3 });
      }
      if (dcOnly === undefined) dcOnly = w >= 1024 && h >= 1024;
      hmax = Math.max(...comps.map(c => c.h)); vmax = Math.max(...comps.map(c => c.v));
      mx = Math.ceil(w / (8 * hmax)); my = Math.ceil(h / (8 * vmax));
      for (const c of comps) {
        c.bw = mx * c.h; c.bh = my * c.v;   // blocks
        c.pw = dcOnly ? c.bw : c.bw * 8; c.ph = dcOnly ? c.bh : c.bh * 8;
        c.px = new Uint8Array(c.pw * c.ph);
        c.pred = 0;
      }
    } else if (m >= 0xC2 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      throw new Error('progressive or arithmetic-coded JPEG: not supported (save it as baseline JPEG or PNG)');
    } else if (m === 0xC4) {
      let q = p + 2;
      while (q < end) {
        const tc = b[q] >> 4, th = b[q] & 3;
        const counts = b.subarray(q + 1, q + 17);
        let n = 0; for (let i = 0; i < 16; i++) n += counts[i];
        const t = huffman(counts, b.subarray(q + 17, q + 17 + n));
        (tc ? acT : dcT)[th] = t;
        q += 17 + n;
      }
    } else if (m === 0xDD) {
      interval = u16(p + 2);
    } else if (m === 0xDA) {
      if (!comps) throw new Error('JPEG without header');
      const ns = b[p + 2], sc = [];
      for (let i = 0; i < ns; i++) {
        const c = comps.find(x => x.id === b[p + 3 + i * 2]);
        if (!c) throw new Error('corrupt JPEG');
        c.dc = dcT[b[p + 4 + i * 2] >> 4]; c.ac = acT[b[p + 4 + i * 2] & 15];
        if (!c.dc || !c.ac || !qt[c.tq]) throw new Error('corrupt JPEG (tables)');
        sc.push(c);
      }
      p = scan(b, end, sc, ns > 1, interval, qt, mx, my, w, h, hmax, vmax, dcOnly);
      continue;
    }
    p = end;
  }
  if (!comps) throw new Error('JPEG without image');
  // to RGBA
  const W = dcOnly ? Math.ceil(w / 8) : w, H = dcOnly ? Math.ceil(h / 8) : h, rgba = new Uint8Array(W * H * 4);
  const sample = (c, x, y) => c.px[Math.min(c.ph - 1, Math.floor(y * c.v / vmax)) * c.pw + Math.min(c.pw - 1, Math.floor(x * c.h / hmax))];
  const cl = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4, Y = sample(comps[0], x, y);
    if (comps.length === 1) { rgba[o] = rgba[o + 1] = rgba[o + 2] = Y; }
    else {
      const cb = sample(comps[1], x, y) - 128, cr = sample(comps[2], x, y) - 128;
      rgba[o] = cl(Y + 1.402 * cr); rgba[o + 1] = cl(Y - 0.344136 * cb - 0.714136 * cr); rgba[o + 2] = cl(Y + 1.772 * cb);
    }
    rgba[o + 3] = 255;
  }
  return { w: W, h: H, rgba };
}

function scan(b, p, sc, inter, interval, qt, mx, my, w, h, hmax, vmax, dcOnly) {
  let bits = 0, nbits = 0, done = false;
  function byte() {
    if (done || p >= b.length) return 0;
    const v = b[p];
    if (v === 0xFF) {
      const n = b[p + 1];
      if (n === 0) { p += 2; return 0xFF; }
      done = true; return 0;   // marker: the data of this segment is over
    }
    p++;
    return v;
  }
  function bit() {
    if (!nbits) { bits = byte(); nbits = 8; }
    nbits--;
    return (bits >> nbits) & 1;
  }
  function receive(s) { let v = 0; for (let i = 0; i < s; i++) v = (v << 1) | bit(); return v; }
  const ext = (v, s) => (v < (1 << (s - 1)) ? v - (1 << s) + 1 : v);
  function huff(t) {
    let code = bit(), l = 1;
    while (code > t.maxcode[l]) { code = (code << 1) | bit(); l++; if (l > 16) throw new Error('corrupt JPEG (huffman)'); }
    return t.syms[t.valptr[l] + code - t.mincode[l]];
  }
  const coef = new Float64Array(64), tmp = new Float64Array(64);
  function block(c, bx, by) {
    const q = qt[c.tq];
    const t = huff(c.dc);
    c.pred += t ? ext(receive(t), t) : 0;
    coef.fill(0);
    coef[0] = c.pred * q[0];
    let ac = false;
    for (let k = 1; k < 64;) {
      const rs = huff(c.ac), r = rs >> 4, s = rs & 15;
      if (!s) { if (r !== 15) break; k += 16; continue; }
      k += r;
      if (k > 63) break;
      coef[ZZ[k]] = ext(receive(s), s) * q[k];
      ac = true;
      k++;
    }
    if (bx >= c.bw || by >= c.bh) return;
    if (dcOnly) { const v = Math.round(coef[0] / 8 + 128); c.px[by * c.pw + bx] = v < 0 ? 0 : v > 255 ? 255 : v; return; }
    const o0 = by * 8 * c.pw + bx * 8;
    if (!ac) {
      let v = Math.round(coef[0] / 8 + 128); v = v < 0 ? 0 : v > 255 ? 255 : v;
      for (let y = 0; y < 8; y++) c.px.fill(v, o0 + y * c.pw, o0 + y * c.pw + 8);
      return;
    }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {   // rows
      let s = 0;
      for (let u = 0; u < 8; u++) s += COS[x * 8 + u] * coef[y * 8 + u];
      tmp[y * 8 + x] = s;
    }
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {   // columns
      let s = 0;
      for (let v = 0; v < 8; v++) s += COS[y * 8 + v] * tmp[v * 8 + x];
      let r = Math.round(s + 128); r = r < 0 ? 0 : r > 255 ? 255 : r;
      c.px[o0 + y * c.pw + x] = r;
    }
  }
  function restart() {
    bits = 0; nbits = 0; done = false;
    while (p + 1 < b.length && !(b[p] === 0xFF && b[p + 1] >= 0xD0 && b[p + 1] <= 0xD7)) p++;
    p += 2;
    for (const c of sc) c.pred = 0;
  }
  let n = 0;
  if (inter) {
    for (let y = 0; y < my; y++) for (let x = 0; x < mx; x++) {
      if (interval && n && n % interval === 0) restart();
      for (const c of sc) for (let v = 0; v < c.v; v++) for (let u = 0; u < c.h; u++) block(c, x * c.h + u, y * c.v + v);
      n++;
    }
  } else {
    const c = sc[0];
    const bw = Math.ceil(Math.ceil(w * c.h / hmax) / 8), bh = Math.ceil(Math.ceil(h * c.v / vmax) / 8);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      if (interval && n && n % interval === 0) restart();
      block(c, x, y);
      n++;
    }
  }
  // skip to the next marker that is not a restart
  while (p + 1 < b.length && !(b[p] === 0xFF && b[p + 1] !== 0 && !(b[p + 1] >= 0xD0 && b[p + 1] <= 0xD7))) p++;
  return p;
}

module.exports = { decodeJPEG };
