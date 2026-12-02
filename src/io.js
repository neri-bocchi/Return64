// Return64 - Input (keyboard, touch, gamepad) and audio (WebAudio).
(function () {
  const R64 = globalThis.R64 || (globalThis.R64 = {});

  // Buttons: 0 left, 1 right, 2 up, 3 down, 4 A, 5 B, 6 X, 7 Y, 8 START
  const KEYMAP = {
    ArrowLeft: 0, KeyA: 0, ArrowRight: 1, KeyD: 1, ArrowUp: 2, KeyW: 2, ArrowDown: 3, KeyS: 3,
    KeyZ: 4, KeyJ: 4, Space: 4, KeyX: 5, KeyK: 5, KeyC: 6, KeyU: 6, KeyV: 7, KeyI: 7,
    Enter: 8, KeyP: 8,
  };

  // Keys by name (the same as the native version): index = position in the list
  const KEYNAMES = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('').concat(
    ['space', 'enter', 'tab', 'backspace', 'delete', 'escape', 'up', 'down', 'left', 'right', 'shift', 'ctrl', 'alt',
      'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12', ',', '.', '-']);
  const KEYINDEX = new Map(KEYNAMES.map((n, i) => [n, i]));
  // Backward compatibility: Spanish key names from v0.2 (do not use in new code). key()/keyp() still accept them.
  const KEY_ALIASES = {
    espacio: 'space', borrar: 'backspace', suprimir: 'delete', arriba: 'up', abajo: 'down', izquierda: 'left', derecha: 'right',
  };
  for (const old in KEY_ALIASES) KEYINDEX.set(old, KEYINDEX.get(KEY_ALIASES[old]));
  const CODENAMES = {
    Space: 'space', Enter: 'enter', NumpadEnter: 'enter', Tab: 'tab', Backspace: 'backspace', Delete: 'delete', Escape: 'escape',
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ShiftLeft: 'shift', ShiftRight: 'shift',
    ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt', Comma: ',', Period: '.', Minus: '-',
  };
  function keyIndex(code) {
    let n = CODENAMES[code];
    if (!n) {
      const m = /^(?:Key([A-Z])|Digit([0-9])|(F[0-9]{1,2}))$/.exec(code);
      if (m) n = (m[1] || m[2] || m[3]).toLowerCase();
    }
    const i = n === undefined ? undefined : KEYINDEX.get(n);
    return i === undefined ? -1 : i;
  }

  class Input {
    constructor() {
      this.keys = 0;      // button bits from the keyboard (player 1)
      this.touch = 0;     // bits from the touch controls (player 1)
      this.pad = [0, 0, 0, 0];      // bits of each gamepad (players 1 to 4)
      this.npads = 0;
      this.forced = [0, 0, 0, 0];   // fixed buttons (tests from the command line)
      this.cur = [0, 0, 0, 0];
      this.prev = [0, 0, 0, 0];
      this.keyIn = new Uint8Array(64); this.keyCur = new Uint8Array(64); this.keyPrev = new Uint8Array(64);
      this.textIn = ''; this.textCur = '';
      this.attached = null;
    }
    attach(target) {
      const editing = (e) => { const t = e.target; return t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable); };
      const down = (e) => {
        if (editing(e)) return;
        const k = keyIndex(e.code);
        if (k >= 0) this.keyIn[k] = 1;
        if (!e.ctrlKey && !e.metaKey && [...e.key].length === 1 && this.textIn.length < 255) this.textIn += e.key;
        const b = KEYMAP[e.code];
        if (b === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
        this.keys |= 1 << b;
        e.preventDefault();
      };
      const up = (e) => {
        const k = keyIndex(e.code);
        if (k >= 0) this.keyIn[k] = 0;
        const b = KEYMAP[e.code];
        if (b !== undefined) this.keys &= ~(1 << b);
      };
      const blur = () => { this.keys = 0; this.touch = 0; this.keyIn.fill(0); };
      target.addEventListener('keydown', down);
      target.addEventListener('keyup', up);
      target.addEventListener('blur', blur);
      this.attached = () => {
        target.removeEventListener('keydown', down);
        target.removeEventListener('keyup', up);
        target.removeEventListener('blur', blur);
      };
    }
    detach() { if (this.attached) this.attached(); this.attached = null; }
    // each connected gamepad is a player, in order (up to 4)
    pollGamepad() {
      const nav = globalThis.navigator;
      this.pad = [0, 0, 0, 0];
      this.npads = 0;
      if (!nav || !nav.getGamepads) return;
      for (const gp of nav.getGamepads()) {
        if (!gp || this.npads >= 4) continue;
        const B = (i) => gp.buttons[i] && gp.buttons[i].pressed;
        const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
        let bits = 0;
        if (B(14) || ax < -0.4) bits |= 1;
        if (B(15) || ax > 0.4) bits |= 2;
        if (B(12) || ay < -0.4) bits |= 4;
        if (B(13) || ay > 0.4) bits |= 8;
        if (B(0)) bits |= 16;
        if (B(1)) bits |= 32;
        if (B(2)) bits |= 64;
        if (B(3)) bits |= 128;
        if (B(9)) bits |= 256;
        this.pad[this.npads++] = bits;
      }
    }
    // Called once per logic tick
    tick() {
      this.pollGamepad();
      for (let p = 0; p < 4; p++) { this.prev[p] = this.cur[p]; this.cur[p] = this.pad[p] | this.forced[p]; }
      this.cur[0] |= this.keys | this.touch;          // keyboard and touch controls: player 1
      this.keyPrev.set(this.keyCur); this.keyCur.set(this.keyIn);
      this.textCur = this.textIn; this.textIn = '';
    }
    static player(p) {
      p = p === undefined || p === null ? 1 : Math.floor(+p);
      if (!(p >= 1 && p <= 4)) throw new Error(`invalid player: ${p} (there are 1 to 4)`);
      return p - 1;
    }
    btn(b, p) { p = Input.player(p); return (this.cur[p] >> (b | 0) & 1) === 1; }
    btnp(b, p) { p = Input.player(p); return (this.cur[p] >> (b | 0) & 1) === 1 && (this.prev[p] >> (b | 0) & 1) === 0; }
    static keyArg(n) {
      const i = typeof n === 'string' ? KEYINDEX.get(n.toLowerCase()) : undefined;
      if (i === undefined) throw new Error(`unknown key: '${n}' (e.g. "a", "7", "space", "enter", "up", "shift", "f1")`);
      return i;
    }
    key(n) { return this.keyCur[Input.keyArg(n)] === 1; }
    keyp(n) { const i = Input.keyArg(n); return this.keyCur[i] === 1 && this.keyPrev[i] === 0; }
    // for tests: pressed keys and typed text
    pressKey(n, on) { this.keyIn[Input.keyArg(n)] = on === false ? 0 : 1; }
    type(s) { this.textIn += s; }
  }
  R64.KEYNAMES = KEYNAMES;

  class Audio {
    constructor() {
      this.ctx = null;
      this.voices = 0;
      this.muted = false;
      this.noiseBuf = null;
      this.playing = new Map();     // sfx handle -> {src, g}
      this.buffers = new WeakMap(); // sound -> AudioBuffer
    }
    ensure() {
      if (this.ctx) return this.ctx;
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.25;
        this.master.connect(this.ctx.destination);
      } catch (e) { this.ctx = null; }
      return this.ctx;
    }
    resume() { const c = this.ensure(); if (c && c.state === 'suspended') c.resume(); }
    beep(freq, dur, wave, vol) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx || ctx.state !== 'running' || this.voices >= 8) return;
      freq = Math.max(20, Math.min(12000, +freq || 440));
      dur = Math.max(0.01, Math.min(4, +dur || 0.1));
      vol = Math.max(0, Math.min(1, vol === undefined || vol === null ? 0.6 : +vol));
      wave = (wave | 0);
      const t0 = ctx.currentTime;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.005);
      g.gain.setValueAtTime(vol, t0 + dur * 0.7);
      g.gain.linearRampToValueAtTime(0, t0 + dur);
      g.connect(this.master);
      let src;
      if (wave === 4) {
        if (!this.noiseBuf) {
          const n = ctx.sampleRate;
          this.noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
          const d = this.noiseBuf.getChannelData(0);
          for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
        }
        src = ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        src.loop = true;
        src.playbackRate.value = Math.max(0.05, Math.min(4, freq / 440));
      } else {
        src = ctx.createOscillator();
        src.type = ['square', 'triangle', 'sawtooth', 'sine'][wave] || 'square';
        src.frequency.value = freq;
      }
      src.connect(g);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
      this.voices++;
      src.onended = () => { this.voices--; g.disconnect(); };
    }
    // Recorded sound (sound.js): plays it with the given volume, speed and loop. id is the sfx handle.
    play(snd, vol, speed, loop, id) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx || ctx.state !== 'running' || this.voices >= 8) return;
      let buf = this.buffers.get(snd);
      if (!buf) {
        buf = ctx.createBuffer(1, snd.pcm.length, snd.rate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = snd.pcm[i] / 32768;
        this.buffers.set(snd, buf);
      }
      const src = ctx.createBufferSource(), g = ctx.createGain();
      src.buffer = buf;
      src.loop = loop;
      src.playbackRate.value = speed;
      g.gain.value = vol * 2;          // the master is 0.25 (beeps): recorded sounds play at half volume
      src.connect(g); g.connect(this.master);
      src.start();
      this.voices++;
      this.playing.set(id, { src, g });
      src.onended = () => { this.voices--; g.disconnect(); this.playing.delete(id); };
    }
    // Stops the sfx with that handle (0 = all of them)
    stop(id) {
      for (const [k, p] of this.playing) if (!id || k === id) { try { p.src.stop(); } catch (e) { /* already ended */ } }
    }
  }

  const NOTES = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
  R64.noteFreq = function (name) {
    const m = /^([A-Ga-g])([#b]?)(-?\d)?$/.exec(String(name).trim());
    if (!m) return 0;
    let semi = NOTES[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    const oct = m[3] === undefined ? 4 : parseInt(m[3], 10);
    semi += (oct - 4) * 12;
    return 440 * Math.pow(2, semi / 12);
  };

  R64.Input = Input;
  R64.Audio = Audio;
})();
