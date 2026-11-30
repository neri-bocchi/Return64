// Return64 - dependency-free PNG reading and writing (Node only: uses zlib).
const zlib = require('zlib');

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const x of buf) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }

// Returns {w, h, rgba: Uint8Array}
function decodePNG(buf) {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== SIG[i]) throw new Error('not a PNG file');
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!w || !h) throw new Error('PNG without header');
  if (w > 4096 || h > 4096) throw new Error(`PNG too large (${w}x${h})`);
  if (interlace) throw new Error('interlaced PNG not supported: save it without interlacing');
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!chans) throw new Error('unsupported PNG color type: ' + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (chans * depth) >> 3);           // bytes per pixel for the filter
  const stride = Math.ceil(w * chans * depth / 8);
  const img = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0, q = 0; y < h; y++) {
    const f = raw[q++];
    const line = raw.subarray(q, q + stride);
    q += stride;
    const out = img.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[i] = v & 255;
    }
    prev = out;
  }
  const rgba = new Uint8Array(w * h * 4);
  const sample = (y, i) => {   // i = sample index in the row
    const row = y * stride;
    if (depth === 8) return img[row + i];
    if (depth === 16) return img[row + i * 2];
    const per = 8 / depth, byte = img[row + Math.floor(i / per)], shift = (per - 1 - (i % per)) * depth;
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (ctype === 3) {
      const k = sample(y, x);
      rgba[o] = palette[k * 3]; rgba[o + 1] = palette[k * 3 + 1]; rgba[o + 2] = palette[k * 3 + 2];
      rgba[o + 3] = trns && k < trns.length ? trns[k] : 255;
    } else if (ctype === 0 || ctype === 4) {
      const raw0 = sample(y, x * chans), g = depth < 8 ? Math.round(raw0 * scale) : raw0;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
      rgba[o + 3] = ctype === 4 ? sample(y, x * 2 + 1) : (trns && depth <= 8 && raw0 === trns.readUInt16BE(0) ? 0 : 255);
    } else {
      rgba[o] = sample(y, x * chans); rgba[o + 1] = sample(y, x * chans + 1); rgba[o + 2] = sample(y, x * chans + 2);
      rgba[o + 3] = ctype === 6 ? sample(y, x * 4 + 3) : 255;
      if (ctype === 2 && trns && depth === 8 && rgba[o] === trns[1] && rgba[o + 1] === trns[3] && rgba[o + 2] === trns[5]) rgba[o + 3] = 0;
    }
  }
  return { w, h, rgba };
}

// RGBA -> PNG (8 bits, with alpha)
function encodePNG(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Reads all the PNGs of a folder as cartridge images {name, w, h, rgba}: R64.compile keeps them as RGBA
// (RGBA cartridges) or converts them to the 64-color palette ("-- colors: palette")
function loadImageDir(dir, R64) {
  const fs = require('fs'), path = require('path');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir).filter(f => /\.png$/i.test(f)).sort().map(f => {
    let img;
    try { img = decodePNG(fs.readFileSync(path.join(dir, f))); } catch (e) { throw new Error(`${path.join(dir, f)}: ${e.message}`); }
    return { name: R64.imageName(f), w: img.w, h: img.h, rgba: img.rgba };
  });
}

module.exports = { decodePNG, encodePNG, loadImageDir };
