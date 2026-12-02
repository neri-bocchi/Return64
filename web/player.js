// Return64 - player (emulator) for the browser: desktop and mobile.
(function () {
  const R64 = globalThis.R64;
  const $ = (id) => document.getElementById(id);
  const canvas = $('screen');
  const menu = $('menu');
  const topbar = $('topbar');
  const errBox = $('err');

  const machine = new R64.Machine({
    onError: (e) => console.error(String(e)),
    onLog: (s) => console.log('[R64]', s),
    onWarn: (s) => console.warn('[R64]', s),
    onResize: () => fit(),
    webgl: !/[?&]gl=0\b/.test(location.search),   // ?gl=0: draw everything in software
  });
  machine.attachCanvas(canvas);
  machine.input.attach(window);
  globalThis.r64machine = machine; // handy for debugging from the browser console

  // ---------- screen scaling ----------
  function fit() {
    const portraitTouch = document.body.classList.contains('touch') && innerHeight > innerWidth;
    const availW = innerWidth, availH = portraitTouch ? innerHeight * 0.5 : innerHeight;
    const W = machine.gpu.w, H = machine.gpu.h;
    let k = Math.min(availW / W, availH / H);
    if (k >= 2) k = Math.floor(k); // integer scale = sharp pixels when there is room to spare
    canvas.style.width = Math.floor(W * k) + 'px';
    canvas.style.height = Math.floor(H * k) + 'px';
  }
  addEventListener('resize', fit);

  // ---------- touch controls ----------
  const isTouch = ('ontouchstart' in window) || (matchMedia && matchMedia('(pointer: coarse)').matches) || /[?&]touch=1/.test(location.search);
  if (isTouch) document.body.classList.add('touch');
  const pointers = new Map();
  const dpad = $('dpad');
  const buttons = [[$('bA'), 4], [$('bB'), 5], [$('bStart'), 8]];

  function bitsFor(x, y) {
    let bits = 0;
    const r = dpad.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    if (d < r.width * 0.75 && d > r.width * 0.08) {
      if (dx < -d * 0.38) bits |= 1;
      if (dx > d * 0.38) bits |= 2;
      if (dy < -d * 0.38) bits |= 4;
      if (dy > d * 0.38) bits |= 8;
      return bits;
    }
    for (const [el, b] of buttons) {
      const q = el.getBoundingClientRect();
      const pad = 14;
      if (x >= q.left - pad && x <= q.right + pad && y >= q.top - pad && y <= q.bottom + pad) bits |= 1 << b;
    }
    return bits;
  }
  function refreshTouch() {
    let bits = 0;
    for (const b of pointers.values()) bits |= b;
    if (bits !== machine.input.touch && bits & ~machine.input.touch && navigator.vibrate) navigator.vibrate(8);
    machine.input.touch = bits;
    dpad.querySelectorAll('.arm').forEach(a => a.classList.toggle('on', !!(bits & (1 << +a.dataset.b))));
    for (const [el, b] of buttons) el.classList.toggle('on', !!(bits & (1 << b)));
  }
  function onPointer(e) {
    if (!menu.classList.contains('hidden') || e.pointerType === 'mouse') return;
    if (e.target.closest && e.target.closest('#topbar')) return;
    machine.audio.resume();
    if (e.type === 'pointerup' || e.type === 'pointercancel') pointers.delete(e.pointerId);
    else pointers.set(e.pointerId, bitsFor(e.clientX, e.clientY));
    refreshTouch();
    e.preventDefault();
  }
  ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(t => addEventListener(t, onPointer, { passive: false }));
  addEventListener('keydown', (e) => {
    machine.audio.resume();
    if (e.key === 'F3') { e.preventDefault(); machine.meters = !machine.meters; }   // CPU and GPU bars
  });
  addEventListener('contextmenu', e => e.preventDefault());

  // ---------- booting cartridges ----------
  function boot(bytes) {
    errBox.textContent = '';
    try {
      const rom = machine.load(bytes);
      document.title = rom.title + ' - Return64';
    } catch (e) {
      errBox.textContent = 'Could not load the ROM: ' + (e.message || e);
      return false;
    }
    menu.classList.add('hidden');
    topbar.classList.remove('hidden');
    document.body.classList.add('playing');
    machine.audio.resume();
    fit();
    machine.start();
    return true;
  }

  function enterFullscreen() {
    const el = document.documentElement;
    const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : null;
    if (p && p.then) p.then(() => { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); }).catch(() => {});
  }

  function showMenu() {
    machine.stop();
    menu.classList.remove('hidden');
    topbar.classList.add('hidden');
    document.body.classList.remove('playing');
  }

  $('btnMenu').onclick = showMenu;
  $('btnFs').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else enterFullscreen(); };
  $('btnMute').onclick = (e) => { machine.audio.muted = !machine.audio.muted; e.target.textContent = machine.audio.muted ? '🔇' : '🔊'; };

  $('file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (isTouch) enterFullscreen();
    boot(new Uint8Array(await f.arrayBuffer()));
    e.target.value = '';
  };
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', async e => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) boot(new Uint8Array(await f.arrayBuffer()));
  });

  document.addEventListener('visibilitychange', () => {
    if (!machine.vm || !menu.classList.contains('hidden')) return;
    if (document.hidden) machine.stop(); else machine.start();
  });

  // List of example cartridges
  const carts = $('carts');
  for (const ex of (globalThis.R64_EXAMPLES || [])) {
    const b = document.createElement('button');
    b.className = 'cart';
    b.innerHTML = '<span class="ico"></span><span></span>';
    b.lastChild.textContent = ex.title;
    const sm = document.createElement('small');
    sm.textContent = ex.name + '.r64';
    b.lastChild.appendChild(sm);
    b.onclick = () => { if (isTouch) enterFullscreen(); boot(R64.romFromBase64(ex.rom)); };
    carts.appendChild(b);
  }

  // Embedded ROM (exported HTML), ?rom=url or handoff from the IDE
  const embedded = document.getElementById('r64-rom');
  const params = new URLSearchParams(location.search);
  fit();
  if (embedded) {
    $('ideLink').style.display = 'none';
    $('carts').innerHTML = '';
    const bytes = R64.romFromBase64(embedded.textContent);
    // on mobile wait for a tap (needed for audio and fullscreen)
    if (isTouch) {
      const b = document.createElement('button');
      b.className = 'cart';
      b.innerHTML = '<span class="ico"></span><span>▶ Play</span>';
      b.onclick = () => { enterFullscreen(); boot(bytes); };
      carts.appendChild(b);
    } else boot(bytes);
  } else if (params.get('rom')) {
    fetch(params.get('rom')).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(b => boot(new Uint8Array(b)))
      .catch(e => { errBox.textContent = 'Could not download the ROM: ' + e.message; });
  } else if (params.has('handoff')) {
    try {
      const b64 = localStorage.getItem('r64:handoff');
      if (b64) boot(R64.romFromBase64(b64));
    } catch (e) { errBox.textContent = String(e); }
  }
})();
