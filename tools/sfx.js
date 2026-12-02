#!/usr/bin/env node
// Return64 - generates the .wav sounds of examples/11_sound (synthesized here, so they can be rebuilt).
//   node tools/sfx.js
// They are mono, 22050 Hz: 16-bit for the music loop, 8-bit for the short effects (half the size).
const fs = require('fs');
const path = require('path');

const RATE = 22050;
const OUT = path.join(__dirname, '..', 'examples', '11_sound');

function wav(file, samples, bits) {
  const n = samples.length, bps = bits / 8, b = Buffer.alloc(44 + n * bps);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * bps, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * bps, 28); b.writeUInt16LE(bps, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36); b.writeUInt32LE(n * bps, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    if (bits === 16) b.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
    else b[44 + i] = Math.round(128 + v * 127);
  }
  fs.writeFileSync(path.join(OUT, file), b);
  console.log(`OK  ${path.relative(process.cwd(), path.join(OUT, file))}  ${(n / RATE).toFixed(2)} s, ${b.length} bytes`);
}

// deterministic noise
let seed = 12345;
const noise = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 8388608 - 1; };
const len = s => Math.round(s * RATE);

// jump: a rising square chirp
function jump() {
  const n = len(0.22), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n, f = 260 + 700 * t * t;
    ph += f / RATE;
    out[i] = ((ph % 1) < 0.5 ? 0.5 : -0.5) * (1 - t);
  }
  return out;
}
// coin: two bell tones (B5 then E6)
function coin() {
  const n = len(0.45), out = new Float32Array(n), cut = len(0.07);
  for (let i = 0; i < n; i++) {
    const t = i / RATE, f = i < cut ? 987.8 : 1318.5, tt = i < cut ? t : t - cut / RATE;
    out[i] = (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)) * 0.6 * Math.exp(-tt * 9);
  }
  return out;
}
// boom: filtered noise with a falling thump
function boom() {
  const n = len(0.9), out = new Float32Array(n);
  let lp = 0, ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n, a = 0.02 + 0.3 * (1 - t);
    lp += (noise() - lp) * a;
    ph += (90 * (1 - t) + 30) / RATE;
    out[i] = (lp * 1.6 + Math.sin(2 * Math.PI * ph) * 0.7) * Math.pow(1 - t, 2);
  }
  return out;
}
// laser: a falling sawtooth with vibrato
function laser() {
  const n = len(0.3), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n, f = 1800 * Math.pow(0.15, t) * (1 + 0.05 * Math.sin(i / 60));
    ph += f / RATE;
    out[i] = ((ph % 1) * 2 - 1) * 0.45 * (1 - t);
  }
  return out;
}
// loop: 2 bars at 120 bpm (kick, hi-hat, a bass line); it loops seamlessly
function loop() {
  const beat = 0.5, n = len(beat * 8), out = new Float32Array(n);
  const bass = [55, 55, 65.4, 73.4, 55, 55, 82.4, 73.4];      // A1 A1 C2 D2 A1 A1 E2 D2 (one per beat)
  for (let i = 0; i < n; i++) {
    const t = i / RATE, b = Math.floor(t / beat), tb = t - b * beat;
    let v = 0;
    const kf = 50 + 100 * Math.exp(-tb * 30);                      // kick on every beat
    v += Math.sin(2 * Math.PI * kf * tb) * Math.exp(-tb * 9) * 0.7;
    const th = (t + beat / 2) % beat;                               // hi-hat on the off-beat
    v += noise() * Math.exp(-th * 60) * 0.25;
    const f = bass[b % 8], ph = (f * t) % 1;                        // bass: soft square
    v += (ph < 0.5 ? 1 : -1) * 0.18 * Math.min(1, tb * 40) * Math.exp(-tb * 2);
    out[i] = v * 0.8;
  }
  return out;
}

fs.mkdirSync(OUT, { recursive: true });
wav('jump.wav', jump(), 8);
wav('coin.wav', coin(), 8);
wav('boom.wav', boom(), 8);
wav('laser.wav', laser(), 8);
wav('loop.wav', loop(), 16);
