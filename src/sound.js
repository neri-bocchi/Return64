// Return64 - recorded sounds (.wav) in the cartridge.
//
// A game's .wav files (game.lua -> game/*.wav) travel inside the ROM, after the models:
//   u16 #sounds { str name, u32 rate (Hz), u8 bits (8 or 16), u32 #samples, data }
// The data is mono: 8-bit unsigned (128 = silence) or 16-bit signed little-endian. In memory a sound is
// {name, rate, bits, pcm: Int16Array} (8-bit sounds are kept as int16 too, and stored back as 8 bits).
// The section is only written when there are sounds (with a models section before it, even if empty),
// so cartridges without sounds are byte for byte the same as before.
//
// Importing (R64.decodeWAV): PCM 8/16/24/32 bits or float 32/64, any number of channels (mixed to mono),
// from 4000 Hz; over 48000 Hz it is resampled to 48000. 8-bit files stay 8-bit, the rest become 16-bit.
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});
  R64.SND_MAX = 64;                       // sounds per cartridge
  R64.SND_MIN_RATE = 4000;
  R64.SND_MAX_RATE = 48000;
  R64.SND_MAX_BYTES = 8 * 1024 * 1024;    // sample data of all the sounds, as stored (16-bit = 2 bytes per sample)

  const sndBytes = s => s.pcm.length * (s.bits === 8 ? 1 : 2);

  R64.checkSound = function (s) {
    if (!/^[a-z0-9_]{1,32}$/.test(s.name)) throw new Error(`invalid sound name: '${s.name}' (use a-z, 0-9 and _)`);
    if (!(s.rate >= R64.SND_MIN_RATE && s.rate <= R64.SND_MAX_RATE)) throw new Error(`sound '${s.name}' is ${s.rate} Hz; use ${R64.SND_MIN_RATE} to ${R64.SND_MAX_RATE} Hz`);
    if (s.bits !== 8 && s.bits !== 16) throw new Error(`sound '${s.name}': ${s.bits} bits (8 or 16)`);
    if (!(s.pcm instanceof Int16Array) || s.pcm.length < 1) throw new Error(`sound '${s.name}' is empty`);
  };
  R64.checkSounds = function (list) {
    if (list.length > R64.SND_MAX) throw new Error(`too many sounds (${list.length}, maximum ${R64.SND_MAX})`);
    const names = new Set();
    let total = 0;
    for (const s of list) {
      R64.checkSound(s);
      if (names.has(s.name)) throw new Error(`duplicate sound: '${s.name}'`);
      names.add(s.name);
      total += sndBytes(s);
    }
    if (total > R64.SND_MAX_BYTES) throw new Error(`the sounds add up to ${(total / 1048576).toFixed(1)} MB; the maximum is ${R64.SND_MAX_BYTES / 1048576} MB (use mono, 22050 Hz or 8 bits to make them smaller)`);
  };

  // .wav bytes -> sound {name, rate, bits, pcm}
  R64.decodeWAV = function (bytes, name) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
    if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
    let fmt = null, data = null;
    for (let p = 12; p + 8 <= bytes.length;) {
      const id = tag(p), len = dv.getUint32(p + 4, true), body = p + 8;
      const end = Math.min(bytes.length, body + len);
      if (id === 'fmt ' && end - body >= 16) {
        fmt = { format: dv.getUint16(body, true), channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true),
          align: dv.getUint16(body + 12, true), bits: dv.getUint16(body + 14, true) };
        if (fmt.format === 0xFFFE && end - body >= 26) fmt.format = dv.getUint16(body + 24, true);   // WAVE_FORMAT_EXTENSIBLE
      } else if (id === 'data') data = { p: body, n: end - body };
      p = body + len + (len & 1);
    }
    if (!fmt) throw new Error('WAV without a format (fmt chunk)');
    if (!data) throw new Error('WAV without audio (data chunk)');
    const { format, channels, bits } = fmt;
    const pcmInt = format === 1 && (bits === 8 || bits === 16 || bits === 24 || bits === 32);
    const pcmFloat = format === 3 && (bits === 32 || bits === 64);
    if (!pcmInt && !pcmFloat) throw new Error(`unsupported WAV encoding (format ${format}, ${bits} bits): save it as PCM 16-bit`);
    if (channels < 1 || channels > 8) throw new Error(`WAV with ${channels} channels`);
    const bps = bits / 8, frame = fmt.align || bps * channels;
    if (frame < bps * channels) throw new Error('corrupt WAV (block align)');
    const n = Math.floor(data.n / frame);
    if (n < 1) throw new Error('the WAV has no samples');
    if (fmt.rate < R64.SND_MIN_RATE) throw new Error(`the WAV is ${fmt.rate} Hz; the minimum is ${R64.SND_MIN_RATE} Hz`);
    const read = (q) => {
      if (format === 3) return bits === 32 ? dv.getFloat32(q, true) : dv.getFloat64(q, true);
      if (bits === 8) return (bytes[q] - 128) / 128;
      if (bits === 16) return dv.getInt16(q, true) / 32768;
      if (bits === 24) return (((bytes[q] | (bytes[q + 1] << 8) | (bytes[q + 2] << 16)) << 8) >> 8) / 8388608;
      return dv.getInt32(q, true) / 2147483648;
    };
    let mono = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += read(data.p + i * frame + c * bps);
      mono[i] = s / channels;
    }
    let rate = fmt.rate;
    if (rate > R64.SND_MAX_RATE) {             // linear resampling down to 48000 Hz
      const m = Math.max(1, Math.floor(n * R64.SND_MAX_RATE / rate)), out = new Float32Array(m), k = rate / R64.SND_MAX_RATE;
      for (let i = 0; i < m; i++) {
        const x = i * k, j = Math.floor(x), f = x - j;
        out[i] = mono[j] * (1 - f) + (j + 1 < n ? mono[j + 1] : mono[j]) * f;
      }
      mono = out; rate = R64.SND_MAX_RATE;
    }
    const outBits = bits === 8 && format === 1 ? 8 : 16;
    const pcm = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i++) {
      const v = Math.max(-1, Math.min(1, mono[i]));
      pcm[i] = outBits === 8 ? (Math.round(v * 127) << 8) : Math.round(v * 32767);
    }
    const s = { name, rate, bits: outBits, pcm };
    R64.checkSound(s);
    return s;
  };

  // stored bytes (8-bit unsigned or 16-bit little-endian) <-> int16
  function soundData(s) {
    if (s.bits === 8) {
      const b = new Uint8Array(s.pcm.length);
      for (let i = 0; i < b.length; i++) b[i] = Math.max(0, Math.min(255, (s.pcm[i] >> 8) + 128));
      return b;
    }
    const b = new Uint8Array(s.pcm.length * 2);
    const dv = new DataView(b.buffer);
    for (let i = 0; i < s.pcm.length; i++) dv.setInt16(i * 2, s.pcm[i], true);
    return b;
  }
  function soundPCM(bytes, bits, n) {
    const pcm = new Int16Array(n);
    if (bits === 8) for (let i = 0; i < n; i++) pcm[i] = (bytes[i] - 128) << 8;
    else { const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(i * 2, true); }
    return pcm;
  }

  // ---------------------------------------------------------------- cartridge
  R64.writeSounds = function (w, list) {
    w.u16(list.length);
    for (const s of list) {
      w.str(s.name); w.u32(s.rate); w.u8(s.bits); w.u32(s.pcm.length);
      w.bytes(soundData(s));
    }
  };
  R64.readSounds = function (r) {
    const n = r.u16(), list = [];
    if (n > R64.SND_MAX) throw new Error('corrupt ROM (too many sounds)');
    for (let i = 0; i < n; i++) {
      const name = r.str(), rate = r.u32(), bits = r.u8(), len = r.u32();
      if (bits !== 8 && bits !== 16) throw new Error('corrupt ROM (invalid sound)');
      const nb = len * (bits / 8);
      r.check(nb);
      const s = { name, rate, bits, pcm: soundPCM(r.b.subarray(r.n, r.n + nb), bits, len) };
      r.n += nb;
      try { R64.checkSound(s); } catch (e) { throw new Error('corrupt ROM (' + e.message + ')'); }
      list.push(s);
    }
    R64.checkSounds(list);
    return list;
  };

  // To store sounds as text (IDE)
  R64.soundToJSON = s => ({ name: s.name, rate: s.rate, bits: s.bits, n: s.pcm.length, data: R64.romToBase64(soundData(s)) });
  R64.soundFromJSON = function (o) {
    const s = { name: o.name, rate: o.rate, bits: o.bits, pcm: soundPCM(R64.romFromBase64(o.data), o.bits, o.n) };
    R64.checkSound(s);
    return s;
  };
  R64.soundSeconds = s => s.pcm.length / s.rate;
})();
