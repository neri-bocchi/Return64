// Return64 - .r64 cartridge format (binary, little-endian)
//
//  magic   "R64" 0x1A
//  u8      format version: 2, 3 (Lua source) or 4 (R64 ASM) = palette colors;
//          5 (Lua source) or 6 (R64 ASM) = RGBA colors 0xRRGGBBAA
//  u8      fps (30 / 60)
//  u16     screen width, u16 screen height
//  str     title, str author          (str = u16 length + UTF-8 bytes)
//  lstr    program: v2/v3 Lua code (lstr = u32 length + UTF-8 bytes);
//          v4/v6 R64 ASM for the R64 CPU, without the source code (run by r64vm.js, see native/CPU.md)
//  u16     #images  { str name, u16 width, u16 height, u32 #bytes, RLE }   (since version 3)
//  [u16    #models { ... }]   3D models converted from .glb, only if there are models or sounds (see model.js)
//  [u16    #sounds { ... }]   recorded sounds (.wav), only if there are any (see sound.js)
//  u32     CRC32 of everything above
//
// Images of v3/v4 are stored as palette indices (0-63, 255 = transparent) compressed with RLE:
// pairs (repetitions 1-255, value). Images of v5/v6 are RGBA with RLE32: runs of 5 bytes
// (repetitions 1-255, R, G, B, A); fully transparent pixels are 0,0,0,0.
//
// The color mode comes from the version: a source is RGBA unless it has the line "-- colors: palette"
// (see compiler.js). In memory, a ROM object has colors: 'palette' | 'rgba' and its images are
// {name, w, h, px: palette indices} or {name, w, h, rgba: bytes} respectively.
//
// The program is stored as Lua source (like PICO-8 cartridges) and the console compiles it
// when loading. That way a ROM can never contain arbitrary JavaScript code.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});
  const MAGIC = [0x52, 0x36, 0x34, 0x1a];
  const FORMAT = 3;              // Lua source, palette colors
  const FORMAT_RGBA = 5;         // Lua source, RGBA colors
  R64.ROM_MAX_BYTES = 16 * 1024 * 1024;
  R64.IMG_MAX = 64;                 // images per cartridge
  R64.IMG_MAX_SIDE = 1024;          // maximum side of an image
  R64.IMG_MAX_PIXELS = 4 * 1024 * 1024;
  R64.TRANSPARENT = 255;

  // Converts RGBA to indices of the 64-color palette (alpha < 128 = transparent)
  R64.quantizeRGBA = function (w, h, rgba) {
    const px = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < px.length; i++, j += 4) {
      if (rgba[j + 3] < 128) { px[i] = 255; continue; }
      px[i] = (Math.round(rgba[j] / 85) << 4) | (Math.round(rgba[j + 1] / 85) << 2) | Math.round(rgba[j + 2] / 85);
    }
    return px;
  };

  // Image name from a file name: "My Hero.png" -> "my_hero"
  R64.imageName = function (file) {
    const n = String(file).replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    return (n || 'image').slice(0, 32);
  };

  // Palette indices -> RGBA bytes (255 = transparent -> 0,0,0,0)
  R64.paletteToRGBA = function (px) {
    const pal = R64.makePalette(), out = new Uint8Array(px.length * 4);
    for (let i = 0, j = 0; i < px.length; i++, j += 4) {
      const c = px[i];
      if (c === 255) continue;
      const k = (c & 63) * 3;
      out[j] = pal[k]; out[j + 1] = pal[k + 1]; out[j + 2] = pal[k + 2]; out[j + 3] = 255;
    }
    return out;
  };
  // An image (palette or RGBA) in the form a cartridge of the given color mode stores:
  // palette -> {px} quantized like always; rgba -> {rgba} with fully transparent pixels as 0,0,0,0
  R64.imageFor = function (im, colors) {
    if (colors === 'rgba') {
      if (!im.rgba) return { name: im.name, w: im.w, h: im.h, rgba: R64.paletteToRGBA(im.px) };
      const b = im.rgba;
      let clean = b instanceof Uint8Array;
      for (let j = 3; clean && j < b.length; j += 4) if (b[j] === 0 && (b[j - 1] | b[j - 2] | b[j - 3])) clean = false;
      if (clean) return im;
      const out = Uint8Array.from(b);
      for (let j = 3; j < out.length; j += 4) if (out[j] === 0) out[j - 1] = out[j - 2] = out[j - 3] = 0;
      return { name: im.name, w: im.w, h: im.h, rgba: out };
    }
    if (im.rgba) return { name: im.name, w: im.w, h: im.h, px: R64.quantizeRGBA(im.w, im.h, im.rgba) };
    return im;
  };

  R64.checkImage = function (im) {
    if (!/^[a-z0-9_]{1,32}$/.test(im.name)) throw new Error(`invalid image name: '${im.name}' (use a-z, 0-9 and _)`);
    if (!(im.w >= 1 && im.h >= 1 && im.w <= R64.IMG_MAX_SIDE && im.h <= R64.IMG_MAX_SIDE)) {
      throw new Error(`image '${im.name}' is ${im.w}x${im.h}; the maximum is ${R64.IMG_MAX_SIDE}x${R64.IMG_MAX_SIDE}`);
    }
    const ok = im.rgba ? (im.rgba instanceof Uint8Array || im.rgba instanceof Uint8ClampedArray) && im.rgba.length === im.w * im.h * 4
      : im.px instanceof Uint8Array && im.px.length === im.w * im.h;
    if (!ok) throw new Error(`invalid data in image '${im.name}'`);
  };
  R64.checkImages = function (list) {
    if (list.length > R64.IMG_MAX) throw new Error(`too many images (${list.length}, maximum ${R64.IMG_MAX})`);
    let total = 0;
    const names = new Set();
    for (const im of list) {
      R64.checkImage(im);
      if (names.has(im.name)) throw new Error(`duplicate image: '${im.name}'`);
      names.add(im.name);
      total += im.w * im.h;
    }
    if (total > R64.IMG_MAX_PIXELS) throw new Error('the images add up to too many pixels (maximum 4 million)');
  };

  function rleEncode(px) {
    const out = [];
    for (let i = 0; i < px.length;) {
      const v = px[i];
      let n = 1;
      while (n < 255 && i + n < px.length && px[i + n] === v) n++;
      out.push(n, v);
      i += n;
    }
    return Uint8Array.from(out);
  }
  function rleDecode(bytes, total) {
    const px = new Uint8Array(total);
    let o = 0;
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const n = bytes[i], v = bytes[i + 1];
      if (n === 0 || o + n > total || (v > 63 && v !== 255)) throw new Error('corrupt image in the ROM');
      px.fill(v, o, o + n);
      o += n;
    }
    if (o !== total || bytes.length % 2) throw new Error('corrupt image in the ROM');
    return px;
  }
  // RLE32: runs (repetitions 1-255, R, G, B, A)
  function rle32Encode(b) {
    const n = b.length >> 2, out = new Uint8Array(n * 5);
    let o = 0;
    for (let i = 0; i < n;) {
      const j = i * 4, r = b[j], g = b[j + 1], bb = b[j + 2], a = b[j + 3];
      let k = 1;
      while (k < 255 && i + k < n) {
        const q = (i + k) * 4;
        if (b[q] !== r || b[q + 1] !== g || b[q + 2] !== bb || b[q + 3] !== a) break;
        k++;
      }
      out[o] = k; out[o + 1] = r; out[o + 2] = g; out[o + 3] = bb; out[o + 4] = a;
      o += 5; i += k;
    }
    return out.slice(0, o);
  }
  function rle32Decode(bytes, total) {
    const px = new Uint8Array(total * 4);
    if (bytes.length % 5) throw new Error('corrupt image in the ROM');
    let o = 0;
    for (let i = 0; i < bytes.length; i += 5) {
      const n = bytes[i];
      if (n === 0 || o + n > total) throw new Error('corrupt image in the ROM');
      for (let k = 0; k < n; k++, o++) { const q = o * 4; px[q] = bytes[i + 1]; px[q + 1] = bytes[i + 2]; px[q + 2] = bytes[i + 3]; px[q + 3] = bytes[i + 4]; }
    }
    if (o !== total) throw new Error('corrupt image in the ROM');
    return px;
  }
  // To store images as text (IDE): palette images as {rle} (the format saved by every version), RGBA ones as {rle32}
  R64.imageToJSON = function (im) {
    if (im.rgba) return { name: im.name, w: im.w, h: im.h, rle32: R64.romToBase64(rle32Encode(im.rgba)) };
    return { name: im.name, w: im.w, h: im.h, rle: R64.romToBase64(rleEncode(im.px)) };
  };
  R64.imageFromJSON = function (o) {
    const im = o.rle32 !== undefined ? { name: o.name, w: o.w, h: o.h, rgba: rle32Decode(R64.romFromBase64(o.rle32), o.w * o.h) }
      : { name: o.name, w: o.w, h: o.h, px: rleDecode(R64.romFromBase64(o.rle), o.w * o.h) };
    R64.checkImage(im);
    return im;
  };

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes, len) {
    let c = 0xffffffff;
    for (let i = 0; i < len; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  class Writer {
    constructor() { this.buf = new Uint8Array(4096); this.dv = new DataView(this.buf.buffer); this.n = 0; }
    need(k) {
      if (this.n + k <= this.buf.length) return;
      let sz = this.buf.length * 2;
      while (sz < this.n + k) sz *= 2;
      const nb = new Uint8Array(sz); nb.set(this.buf); this.buf = nb; this.dv = new DataView(nb.buffer);
    }
    u8(v) { this.need(1); this.buf[this.n++] = v; }
    u16(v) { this.need(2); this.dv.setUint16(this.n, v, true); this.n += 2; }
    u32(v) { this.need(4); this.dv.setUint32(this.n, v >>> 0, true); this.n += 4; }
    i32(v) { this.need(4); this.dv.setInt32(this.n, v, true); this.n += 4; }
    f64(v) { this.need(8); this.dv.setFloat64(this.n, v, true); this.n += 8; }
    f32(v) { this.need(4); this.dv.setFloat32(this.n, v, true); this.n += 4; }
    bytes(b) { this.need(b.length); this.buf.set(b, this.n); this.n += b.length; }
    str(s) { const b = enc.encode(s); if (b.length > 65535) throw new Error('string too long'); this.u16(b.length); this.bytes(b); }
    lstr(s) { const b = enc.encode(s); this.u32(b.length); this.bytes(b); }
    varint(v) { v = v < 0 ? ((-v) << 1) | 1 : v << 1; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; this.u8(b); } while (v); }
  }

  class Reader {
    constructor(bytes) { this.b = bytes; this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.n = 0; }
    check(k) { if (this.n + k > this.b.length) throw new Error('truncated or corrupt ROM'); }
    u8() { this.check(1); return this.b[this.n++]; }
    u16() { this.check(2); const v = this.dv.getUint16(this.n, true); this.n += 2; return v; }
    u32() { this.check(4); const v = this.dv.getUint32(this.n, true); this.n += 4; return v; }
    i32() { this.check(4); const v = this.dv.getInt32(this.n, true); this.n += 4; return v; }
    f64() { this.check(8); const v = this.dv.getFloat64(this.n, true); this.n += 8; return v; }
    f32() { this.check(4); const v = this.dv.getFloat32(this.n, true); this.n += 4; return v; }
    str() { const l = this.u16(); this.check(l); const s = dec.decode(this.b.subarray(this.n, this.n + l)); this.n += l; return s; }
    lstr() { const l = this.u32(); this.check(l); const s = dec.decode(this.b.subarray(this.n, this.n + l)); this.n += l; return s; }
    varint() { let v = 0, s = 0, b; do { b = this.u8(); v |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return v & 1 ? -(v >>> 1) : v >>> 1; }
    count(max) { const c = this.u32(); if (c > max) throw new Error('corrupt ROM (invalid count)'); return c; }
  }

  R64.encodeROM = function (rom) {
    const w = new Writer();
    const colors = rom.colors === 'rgba' ? 'rgba' : 'palette';
    MAGIC.forEach(b => w.u8(b));
    w.u8(colors === 'rgba' ? FORMAT_RGBA : FORMAT);
    w.u8(rom.fps || 60);
    w.u16(rom.w || R64.SCREEN_W);
    w.u16(rom.h || R64.SCREEN_H);
    w.str(rom.title || '');
    w.str(rom.author || '');
    w.lstr(rom.src);
    const imgs = rom.images || [];
    R64.checkImages(imgs);
    w.u16(imgs.length);
    for (const im0 of imgs) {
      const im = R64.imageFor(im0, colors);
      const data = colors === 'rgba' ? rle32Encode(im.rgba) : rleEncode(im.px);
      w.str(im.name); w.u16(im.w); w.u16(im.h); w.u32(data.length); w.bytes(data);
    }
    const models = rom.models || [], sounds = rom.sounds || [];
    if (models.length || sounds.length) { R64.checkModels(models, imgs); R64.writeModels(w, models); }
    if (sounds.length) { R64.checkSounds(sounds); R64.writeSounds(w, sounds); }
    w.u32(crc32(w.buf, w.n));
    return w.buf.slice(0, w.n);
  };

  // Reads a ROM and compiles its program. Returns the same object as R64.compile.
  R64.decodeROM = function (bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (bytes.length < 16 || bytes.length > R64.ROM_MAX_BYTES) throw new Error('invalid ROM file');
    for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('not a Return64 ROM');
    const stored = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    if (crc32(bytes, bytes.length - 4) !== stored) throw new Error('corrupt ROM (invalid checksum)');
    const r = new Reader(bytes.subarray(0, bytes.length - 4));
    r.n = 4;
    const fmt = r.u8();
    if (fmt === 1) throw new Error('this ROM is from the previous version of Return64 (R64Script): rebuild it from its source code');
    if (fmt < 2 || fmt > 6) throw new Error('unsupported ROM version: ' + fmt);
    const colors = fmt >= 5 ? 'rgba' : 'palette', asm = fmt === 4 || fmt === 6;
    const fps = r.u8(), w = r.u16(), h = r.u16();
    const title = r.str(), author = r.str();
    let src = null, r64 = null;
    if (asm) {                           // R64 CPU: machine code, without the source code
      const l = r.u32(); r.check(l);
      r64 = R64.R64VM.readProgram(r.b.subarray(r.n, r.n + l));
      r.n += l;
    } else src = r.lstr();
    if (w < 64 || h < 64 || w > R64.MAX_W || h > R64.MAX_H) throw new Error(`invalid resolution in the ROM: ${w}x${h}`);
    const images = [];
    if (fmt >= 3) {
      const n = r.u16();
      if (n > R64.IMG_MAX) throw new Error('corrupt ROM (too many images)');
      for (let i = 0; i < n; i++) {
        const name = r.str(), iw = r.u16(), ih = r.u16(), len = r.u32();
        r.check(len);
        if (iw < 1 || ih < 1 || iw > R64.IMG_MAX_SIDE || ih > R64.IMG_MAX_SIDE) throw new Error('corrupt ROM (invalid image)');
        const data = r.b.subarray(r.n, r.n + len);
        images.push(colors === 'rgba' ? { name, w: iw, h: ih, rgba: rle32Decode(data, iw * ih) } : { name, w: iw, h: ih, px: rleDecode(data, iw * ih) });
        r.n += len;
      }
      R64.checkImages(images);
    }
    let models = [];
    if (fmt >= 3 && r.n < r.b.length) { models = R64.readModels(r); R64.checkModels(models, images); }
    const sounds = fmt >= 3 && r.n < r.b.length ? R64.readSounds(r) : [];
    if (r.n !== r.b.length) throw new Error('corrupt ROM (unexpected data at the end)');
    if (r64) {
      R64.checkImages(images);
      return { images, models, sounds, title, author, fps: fps === 30 ? 30 : 60, w, h, src: null, js: null, r64, colors };
    }
    const rom = R64.compile(src, { title, author, images, models, sounds, colors });
    rom.fps = fps === 30 ? 30 : 60;
    rom.w = w; rom.h = h;
    return rom;
  };

  R64.romToBase64 = function (bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  R64.romFromBase64 = function (b64) {
    const s = atob(b64.trim());
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  };
})();
