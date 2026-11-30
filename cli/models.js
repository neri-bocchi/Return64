// Return64 - .glb models from a game's folder (Node only): converts them with R64.convertGLB.
'use strict';
const fs = require('fs');
const path = require('path');
const { decodePNG } = require('./png.js');
const { decodeJPEG } = require('./jpeg.js');

// Reads the color textures used by the .glb: returns an array indexed by glTF image
function glbTextures(bytes, R64, warnings) {
  const decoded = [];
  for (const im of R64.glbImages(bytes)) {
    const b = Buffer.from(im.bytes.buffer, im.bytes.byteOffset, im.bytes.byteLength);
    try {
      if (b[0] === 0x89 && b[1] === 0x50) decoded[im.index] = decodePNG(b);
      else if (b[0] === 0xFF && b[1] === 0xD8) decoded[im.index] = decodeJPEG(b);
      else throw new Error('unsupported image format (' + (im.mime || '?') + ')');
    } catch (e) { warnings.push(`texture ${im.index}: ${e.message}`); }
  }
  return decoded;
}

// {models, textures, warnings} from the .glb files of the folder (game.lua -> game/*.glb)
function loadModelDir(dir, R64) {
  const out = { models: [], textures: [], warnings: [] };
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return out;
  for (const f of fs.readdirSync(dir).filter(f => /\.glb$/i.test(f)).sort()) {
    const file = path.join(dir, f), bytes = new Uint8Array(fs.readFileSync(file)), warnings = [];
    let r;
    try { r = R64.convertGLB(bytes, R64.imageName(f), glbTextures(bytes, R64, warnings)); } catch (e) { throw new Error(`${file}: ${e.message}`); }
    if (out.models.some(m => m.name === r.model.name)) throw new Error(`two models are named '${r.model.name}'`);
    out.models.push(r.model);
    out.textures.push(r.texture);
    for (const a of warnings.concat(r.warnings)) out.warnings.push(`${file}: ${a}`);
  }
  return out;
}

module.exports = { loadModelDir, glbTextures };
