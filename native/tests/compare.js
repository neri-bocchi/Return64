#!/usr/bin/env node
// Compares two PNGs (software renderer against OpenGL renderer).
// Usage: node tests/compare.js a.png b.png [max_percent=1]
// A pixel "differs" if any channel changes by more than 8 (colors may round differently).
// Exits with an error if more than the given percentage of the pixels differ.
const fs = require('fs');
const { decodePNG } = require('../../cli/png.js');
const [a, b] = [process.argv[2], process.argv[3]].map((f) => decodePNG(fs.readFileSync(f)));
const max = parseFloat(process.argv[4] || '1');
if (a.w !== b.w || a.h !== b.h) { console.log(`different sizes: ${a.w}x${a.h} and ${b.w}x${b.h}`); process.exit(1); }
let diff = 0, worst = 0;
for (let i = 0; i < a.w * a.h; i++) {
  let d = 0;
  for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.rgba[i * 4 + k] - b.rgba[i * 4 + k]));
  if (d > 8) diff++;
  if (d > worst) worst = d;
}
const pct = 100 * diff / (a.w * a.h);
console.log(`${pct.toFixed(2)}% different pixels (max difference ${worst})`);
process.exit(pct <= max ? 0 : 1);
