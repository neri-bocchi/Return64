// Return64 - .wav sounds from a game's folder (Node only): converts them with R64.decodeWAV.
const fs = require('fs');
const path = require('path');

// Sounds of the folder (game.lua -> game/*.wav), by file name: jump.wav -> sfx("jump")
function loadSoundDir(dir, R64) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir).filter(f => /\.wav$/i.test(f)).sort().map(f => {
    try { return R64.decodeWAV(new Uint8Array(fs.readFileSync(path.join(dir, f))), R64.imageName(f)); }
    catch (e) { throw new Error(`${path.join(dir, f)}: ${e.message}`); }
  });
}

module.exports = { loadSoundDir };
