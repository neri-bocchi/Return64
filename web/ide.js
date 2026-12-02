// Return64 - in-browser IDE: edit, compile, run and export cartridges.
(function () {
  const R64 = globalThis.R64;
  const $ = (id) => document.getElementById(id);
  const src = $('src'), hl = $('hl'), gutter = $('gutter'), con = $('console');
  // localStorage keys (persistent: changing them would lose the user's work)
  const STORE = 'r64:ide:lua';
  const STORE_IMG = 'r64:ide:imgs';
  const STORE_MOD = 'r64:ide:models';
  const STORE_SND = 'r64:ide:sounds';
  // Backward compatibility: storage key and entry fields used by v0.2 (Spanish names), still read on startup
  const STORE_MOD_OLD = 'r64:ide:modelos';
  const RGBA_CONSTANTS = R64.constantsFor('rgba');
  let images = [];   // [{name, w, h, rgba}] (PNGs keep their alpha) or {name, w, h, px} (palette, saved by older versions)
  let models = [];   // [{model, texture}] (converted .glb models; the texture is an image or null)
  let sounds = [];   // [{name, rate, bits, pcm}] (.wav files, see src/sound.js)

  const TEMPLATE = `-- title: My game
-- author: Me
-- fps: 60

local x, y = 320, 380
local t = 0

function init()
  print("hello from init")
end

function update()
  t = t + 1 / 60
  if btn(LEFT) then x = x - 4 end
  if btn(RIGHT) then x = x + 4 end
  if btn(UP) then y = y - 4 end
  if btn(DOWN) then y = y + 4 end
  if btnp(BTN_A) then note("C5", 0.1) end
end

function draw()
  cls(DBLUE)
  glCam(0, 2, -5, 0, 0, 0)
  glTurn(t, t * 0.7, 0)
  glCube(ORANGE)
  circf(x, y, 12, YELLOW)
  text("ARROWS TO MOVE, Z FOR SOUND", 8, 8, WHITE)
end
`;

  // ---------- console ----------
  function print(msg, cls) {
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = msg;
    con.appendChild(d);
    while (con.childNodes.length > 400) con.removeChild(con.firstChild);
    con.scrollTop = con.scrollHeight;
    return d;
  }

  // ---------- machine ----------
  let errorLine = 0;
  const machine = new R64.Machine({
    onLog: (s) => print(s),
    onWarn: (s) => print(s, 'err'),
    onError: (e) => { reportError(e); updateStatus(); },
    onResize: (w, h) => { $('screen').style.aspectRatio = w + ' / ' + h; },
  });
  machine.attachCanvas($('screen'));
  machine.input.attach(window);

  function reportError(e) {
    const d = print(String(e), 'err');
    if (e && e.line) {
      errorLine = e.line;
      d.style.cursor = 'pointer';
      d.title = 'Go to line ' + e.line;
      d.onclick = () => gotoLine(e.line);
      renderGutter();
    }
    showTab('console');
  }

  let exLibs = {};      // libraries of the open example (the ones in its folder, like a map)
  function compile() {
    errorLine = 0;
    try {
      const all = R64.withModelImages(images, models.map(m => m.model), models.map(m => m.texture));
      const rom = R64.compile(src.value, { images: all, models: models.map(m => m.model), sounds, libs: Object.assign({}, globalThis.R64_LIBS || {}, exLibs) });
      const bytes = R64.encodeROM(rom);
      R64.decodeROM(bytes); // validates just like the real console
      $('sRom').textContent = (bytes.length / 1024).toFixed(1) + ' KB';
      renderGutter();
      return { rom, bytes };
    } catch (e) {
      reportError(e);
      return null;
    }
  }

  function run() {
    const c = compile();
    if (!c) { machine.stop(); updateStatus(); return; }
    con.textContent = '';
    print(`▶ "${c.rom.title}" compiled: ${c.bytes.length} bytes, ${c.rom.w}x${c.rom.h} at ${c.rom.fps} fps`, 'ok');
    machine.load(c.bytes);
    machine.audio.resume();
    if (!machine.error) {
      machine.start();
      $('screen').focus();
    }
    updateStatus();
  }

  function stop() { machine.stop(); updateStatus(); }

  function updateStatus() {
    $('sState').textContent = machine.error ? 'error' : machine.running ? 'running' : 'stopped';
    $('sFps').textContent = machine.running ? machine.measuredFps : '-';
    $('sTris').textContent = machine.running ? machine.gpu.tris : '-';
  }
  setInterval(updateStatus, 500);

  function download(name, data, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function slug(s) { return (s || 'game').toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'game'; }

  $('bRun').onclick = run;
  $('bStop').onclick = stop;
  $('bRom').onclick = () => {
    const c = compile();
    if (!c) return;
    download(slug(c.rom.title) + '.r64', c.bytes, 'application/octet-stream');
    print(`💾 ROM downloaded: ${slug(c.rom.title)}.r64 (${c.bytes.length} bytes)`, 'ok');
  };
  $('bPlayer').onclick = () => {
    const c = compile();
    if (!c) return;
    try { localStorage.setItem('r64:handoff', R64.romToBase64(c.bytes)); } catch (e) { print('Could not hand the ROM over to the player: ' + e.message, 'err'); return; }
    window.open('player.html?handoff=1', '_blank');
  };
  $('bSave').onclick = () => {
    const m = /^\s*--\s*title:\s*(.+)$/m.exec(src.value);
    download(slug(m && m[1]) + '.lua', src.value, 'text/plain');
  };
  $('bNew').onclick = () => { if (confirmReplace()) { setImages([]); setModels([]); setSource(TEMPLATE); } };
  $('fOpen').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !confirmReplace()) return;
    if (/\.r64$/i.test(f.name)) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const rom = R64.decodeROM(bytes);
        if (rom.r64) {               // v4 cartridge: carries R64 ASM, no source code
          print(`📂 "${rom.title}" is an R64 CPU cartridge: it has no source code, so it can be played but not edited`, 'ok');
          machine.load(bytes); machine.audio.resume();
          if (!machine.error) { machine.start(); $('screen').focus(); }
          updateStatus();
          return;
        }
        setFromRom(rom);
        setSource(withColorsLine(rom, rom.src));
        print(`📂 ROM opened: "${rom.title}" with ${images.length} images, ${models.length} models and ${sounds.length} sounds`, 'ok');
      } catch (err) { print('Could not open the ROM: ' + err.message, 'err'); }
    } else setSource(await f.text());
  };
  // ROMs from before 32-bit color (palette cartridges) carry source code without "-- colors: palette":
  // the line is added so the code keeps building as a palette cartridge
  function withColorsLine(rom, code) {
    if (rom.colors !== 'palette' || /^[ \t]*--[ \t]*colors[ \t]*:/im.test(code)) return code;
    return '-- colors: palette\n' + code;
  }
  function confirmReplace() { return src.value === lastSaved || src.value.trim() === '' || window.confirm('Replace the current code?'); }
  let lastSaved = '';

  const sel = $('examples');
  for (const ex of (globalThis.R64_EXAMPLES || [])) {
    const o = document.createElement('option');
    o.value = ex.name; o.textContent = ex.title;
    sel.appendChild(o);
  }
  sel.onchange = () => {
    const ex = (globalThis.R64_EXAMPLES || []).find(e => e.name === sel.value);
    sel.value = '';
    if (ex && confirmReplace()) {
      let exSrc = ex.src;
      try { const rom = R64.decodeROM(R64.romFromBase64(ex.rom)); setFromRom(rom); exSrc = withColorsLine(rom, ex.src); } catch (e) { setImages([]); setModels([]); setSounds([]); }
      exLibs = ex.libs || {};
      setSource(exSrc);
      run();
    }
  };

  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); $('bSave').click(); }
    if (e.key === 'Escape' && document.activeElement === $('screen')) { src.focus(); }
    if (e.key === 'F3') { e.preventDefault(); machine.meters = !machine.meters; }
  });

  // ---------- editor ----------
  const KW = R64.LUA_KEYWORDS;
  const STDLIB = new Set(Object.keys(R64.LUA_STDLIB).filter(k => k !== 'base').concat(R64.LUA_STDLIB.base, ['self']));
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  function highlight(text) {
    let out = '';
    const re = /(--\[(=*)\[[\s\S]*?(?:\]\2\]|$)|--[^\n]*)|(\[(=*)\[[\s\S]*?(?:\]\4\]|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?)|(\b0[xX][0-9a-fA-F]+(?:\.[0-9a-fA-F]*)?(?:[pP][+-]?\d+)?|\b\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|([^A-Za-z_0-9"'\-\[.]+|[\s\S])/g;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) out += '<span class="t-com">' + esc(m[1]) + '</span>';
      else if (m[3]) out += '<span class="t-str">' + esc(m[3]) + '</span>';
      else if (m[5]) out += '<span class="t-num">' + esc(m[5]) + '</span>';
      else if (m[6]) {
        const w = m[6];
        if (KW.has(w)) out += '<span class="t-kw">' + w + '</span>';
        else if (R64.NATIVE_NAMES.has(w)) out += '<span class="t-fn">' + w + '</span>';
        else if (STDLIB.has(w)) out += '<span class="t-std">' + w + '</span>';
        else if (w in RGBA_CONSTANTS || w === 'SW' || w === 'SH') out += '<span class="t-const">' + w + '</span>';
        else out += w;
      } else out += esc(m[0]);
    }
    return out;
  }
  let pending = 0;
  function render() {
    pending = 0;
    hl.innerHTML = highlight(src.value) + '\n ';
    renderGutter();
    syncScroll();
    try { localStorage.setItem(STORE, src.value); } catch (e) { /* no storage */ }
  }
  function renderGutter() {
    const n = src.value.split('\n').length;
    let s = '';
    for (let i = 1; i <= n; i++) s += (i === errorLine ? '<span class="bad">' + i + '</span>' : i) + '\n';
    gutter.innerHTML = s + '\n';
  }
  function syncScroll() {
    hl.scrollTop = src.scrollTop; hl.scrollLeft = src.scrollLeft;
    gutter.scrollTop = src.scrollTop;
  }
  function schedule() { if (!pending) pending = requestAnimationFrame(render); }
  src.addEventListener('input', () => { if (errorLine) { errorLine = 0; } schedule(); });
  src.addEventListener('scroll', syncScroll);

  function insert(text) {
    if (!document.execCommand || !document.execCommand('insertText', false, text)) {
      src.setRangeText(text, src.selectionStart, src.selectionEnd, 'end');
      schedule();
    }
  }
  src.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      insert('  ');
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const before = src.value.slice(0, src.selectionStart);
      const line = before.slice(before.lastIndexOf('\n') + 1);
      let indent = /^\s*/.exec(line)[0];
      const opens = /^\s*(function|local\s+function|if|elseif|else|while|for|repeat|do)\b/.test(line) || /\bfunction\s*[\w.:]*\s*\([^)]*\)\s*$/.test(line) || /[{(]\s*$/.test(line);
      if (opens && !/\bend\s*[),]?\s*$/.test(line)) indent += '  ';
      insert('\n' + indent);
    }
  });

  function setSource(text) {
    src.value = text;
    lastSaved = text;
    errorLine = 0;
    src.scrollTop = 0;
    render();
  }
  function gotoLine(n) {
    const lines = src.value.split('\n');
    let pos = 0;
    for (let i = 0; i < n - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    src.focus();
    src.setSelectionRange(pos, pos + (lines[n - 1] || '').length);
    src.scrollTop = Math.max(0, (n - 6) * 19);
    syncScroll();
  }

  // ---------- images ----------
  function saveImages() {
    try { localStorage.setItem(STORE_IMG, JSON.stringify(images.map(R64.imageToJSON))); }
    catch (e) { print('Warning: the images do not fit in the browser storage; download the ROM so you do not lose them.', 'err'); }
  }
  function setImages(list) {
    images = (list || []).map(im => (im.rgba ? { name: im.name, w: im.w, h: im.h, rgba: im.rgba } : { name: im.name, w: im.w, h: im.h, px: im.px }));
    saveImages();
    renderImages();
  }
  // model textures travel in the ROM as images named after the model: they are separated here
  function setFromRom(rom) {
    const tex = new Set((rom.models || []).map(m => m.image).filter(Boolean));
    setModels((rom.models || []).map(m => ({ model: m, texture: m.image ? rom.images.find(im => im.name === m.image) || null : null })));
    setImages(rom.images.filter(im => !tex.has(im.name)));
    setSounds(rom.sounds || []);
  }
  function saveSounds() {
    try { localStorage.setItem(STORE_SND, JSON.stringify(sounds.map(R64.soundToJSON))); }
    catch (e) { print('Warning: the sounds do not fit in the browser storage; download the ROM so you do not lose them.', 'err'); }
  }
  function setSounds(list) { sounds = list || []; saveSounds(); renderImages(); }
  function renderSounds() {
    const list = $('sndList');
    list.textContent = '';
    sounds.forEach((snd, i) => {
      const row = document.createElement('div');
      row.className = 'imgrow';
      const play = document.createElement('button');
      play.textContent = '▶';
      play.title = 'Listen';
      play.onclick = () => { machine.audio.resume(); machine.audio.play(snd, 1, 1, false, -1 - i); };
      const info = document.createElement('div');
      info.className = 'grow';
      info.innerHTML = `<code></code><br><span class="dim">${R64.soundSeconds(snd).toFixed(2)} s, ${snd.rate} Hz, ${snd.bits} bits, ${(snd.pcm.length * snd.bits / 8192).toFixed(1)} KB</span>`;
      info.firstChild.textContent = `sfx("${snd.name}")`;
      const del = document.createElement('button');
      del.textContent = 'Remove';
      del.onclick = () => { sounds.splice(i, 1); saveSounds(); renderImages(); };
      row.append(play, info, del);
      list.appendChild(row);
    });
  }
  function saveModels() {
    try { localStorage.setItem(STORE_MOD, JSON.stringify(models.map(m => ({ model: R64.modelToJSON(m.model), texture: m.texture ? R64.imageToJSON(m.texture) : null })))); }
    catch (e) { print('Warning: the models do not fit in the browser storage; download the ROM so you do not lose them.', 'err'); }
  }
  function setModels(list) { models = list || []; saveModels(); renderImages(); }
  function imgCanvas(im, maxW, maxH) {
    const pal = R64.makePalette();
    const cv = document.createElement('canvas');
    cv.width = im.w; cv.height = im.h;
    const k = Math.max(1, Math.min(4, Math.floor(maxH / im.h), Math.floor(maxW / im.w)));
    cv.style.width = im.w * k + 'px'; cv.style.height = im.h * k + 'px';
    const ctx = cv.getContext('2d'), id = ctx.createImageData(im.w, im.h);
    if (im.rgba) id.data.set(im.rgba);
    else for (let p = 0; p < im.px.length; p++) {
      const c = im.px[p];
      if (c === 255) continue;
      id.data[p * 4] = pal[c * 3]; id.data[p * 4 + 1] = pal[c * 3 + 1]; id.data[p * 4 + 2] = pal[c * 3 + 2]; id.data[p * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return cv;
  }
  function renderModels() {
    const list = $('modList');
    list.textContent = '';
    models.forEach((m, i) => {
      const row = document.createElement('div');
      row.className = 'imgrow';
      const preview = m.texture ? imgCanvas(m.texture, 80, 80) : document.createElement('span');
      if (!m.texture) { preview.className = 'dim'; preview.textContent = 'no texture'; }
      const info = document.createElement('div');
      info.className = 'grow';
      const o = m.model;
      info.innerHTML = `<code></code><br><span class="dim">${o.nt} triangles${o.frames > 1 ? `, ${o.frames} animation frames` : ''}${m.texture ? `, texture ${m.texture.w}×${m.texture.h}` : ''}</span>`;
      info.firstChild.textContent = `glModel("${o.name}")`;
      const del = document.createElement('button');
      del.textContent = 'Remove';
      del.onclick = () => { models.splice(i, 1); saveModels(); renderImages(); };
      row.append(preview, info, del);
      list.appendChild(row);
    });
  }
  function renderImages() {
    renderModels();
    renderSounds();
    const n = images.length + models.length + sounds.length;
    $('nImg').textContent = n ? '(' + n + ')' : '';
    const list = $('imgList');
    list.textContent = '';
    if (!images.length) { if (!models.length && !sounds.length) list.innerHTML = '<p class="dim">This project has no images, models or sounds.</p>'; return; }
    images.forEach((im, i) => {
      const row = document.createElement('div');
      row.className = 'imgrow';
      const cv = imgCanvas(im, 160, 80);
      const info = document.createElement('div');
      info.className = 'grow';
      info.innerHTML = `<code></code><br><span class="dim">${im.w}×${im.h} px</span>`;
      info.firstChild.textContent = `image("${im.name}")`;
      const del = document.createElement('button');
      del.textContent = 'Remove';
      del.onclick = () => { images.splice(i, 1); saveImages(); renderImages(); };
      row.append(cv, info, del);
      list.appendChild(row);
    });
  }
  async function readPNG(file) {
    const bmp = await createImageBitmap(file);
    if (bmp.width > R64.IMG_MAX_SIDE || bmp.height > R64.IMG_MAX_SIDE) throw new Error(`it is ${bmp.width}x${bmp.height}; the maximum is ${R64.IMG_MAX_SIDE}x${R64.IMG_MAX_SIDE}`);
    const cv = document.createElement('canvas');
    cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    // kept as RGBA: the compiler quantizes it to the palette only for "-- colors: palette" sources
    return { name: R64.imageName(file.name), w: bmp.width, h: bmp.height, rgba: new Uint8Array(data.buffer.slice(0)) };
  }
  // .glb: the textures are read by the browser (PNG or JPEG) and the model is converted with R64.convertGLB
  async function readGLB(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = [], warnings = [];
    for (const im of R64.glbImages(bytes)) {
      try {
        const bmp = await createImageBitmap(new Blob([im.bytes], { type: im.mime || 'image/png' }));
        const cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height;
        const ctx = cv.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        decoded[im.index] = { w: bmp.width, h: bmp.height, rgba: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
      } catch (err) { warnings.push(`texture ${im.index}: could not be read`); }
    }
    const r = R64.convertGLB(bytes, R64.imageName(file.name), decoded);
    return { model: r.model, texture: r.texture, warnings: warnings.concat(r.warnings) };
  }
  $('fImg').onchange = async (e) => {
    for (const f of e.target.files) {
      if (/\.wav$/i.test(f.name)) {
        try {
          const snd = R64.decodeWAV(new Uint8Array(await f.arrayBuffer()), R64.imageName(f.name));
          const old = sounds.findIndex(x => x.name === snd.name);
          const next = sounds.slice();
          if (old >= 0) next[old] = snd; else next.push(snd);
          R64.checkSounds(next);
          sounds = next;
          print(`🔊 Sound "${snd.name}" (${R64.soundSeconds(snd).toFixed(2)} s) added: play it with sfx("${snd.name}")`, 'ok');
        } catch (err) { print(`Could not add ${f.name}: ${err.message}`, 'err'); }
        continue;
      }
      if (/\.glb$/i.test(f.name)) {
        try {
          const m = await readGLB(f);
          if (images.some(im => im.name === m.model.name)) throw new Error(`there is already an image "${m.model.name}": rename the .glb or the .png`);
          const old = models.findIndex(x => x.model.name === m.model.name);
          if (old >= 0) models[old] = m; else models.push(m);
          R64.checkModels(models.map(x => x.model));
          for (const a of m.warnings) print('Warning: ' + f.name + ': ' + a, 'err');
          print(`🧊 Model "${m.model.name}" (${m.model.nt} triangles${m.texture ? ', textured' : ''}) added: use it with glModel("${m.model.name}")`, 'ok');
        } catch (err) {
          models = models.filter(x => x.model.name !== R64.imageName(f.name));
          print(`Could not add ${f.name}: ${err.message}`, 'err');
        }
        continue;
      }
      try {
        const im = await readPNG(f);
        const old = images.findIndex(x => x.name === im.name);
        if (old >= 0) images[old] = im; else images.push(im);
        R64.checkImages(images);
        print(`🖼 Image "${im.name}" (${im.w}x${im.h}) added: use it with image("${im.name}")`, 'ok');
      } catch (err) {
        images = images.filter(x => x.name !== R64.imageName(f.name));
        print(`Could not add ${f.name}: ${err.message}`, 'err');
      }
    }
    e.target.value = '';
    saveImages();
    saveModels();
    saveSounds();
    renderImages();
  };

  // ---------- tabs and reference ----------
  function showTab(p) {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
    document.querySelectorAll('.pane').forEach(el => el.classList.toggle('on', el.id === p));
  }
  document.querySelectorAll('#tabs button').forEach(b => { b.onclick = () => showTab(b.dataset.p); });

  function buildDocs() {
    const cats = { system: 'System', '2d': '2D graphics', img: 'PNG images (Images tab)', '3d': '3D graphics', input: 'Input', sound: 'Sound' };
    let h = `<h3>Structure</h3><pre>-- title: Name       (optional metadata)
-- fps: 60           (or 30 for slow devices)
-- res: 640x480      (resolution: default and maximum 640x480)

function init()    -- once at startup
end
function update()  -- 60 times per second (logic)
end
function draw()    -- every frame (drawing)
end</pre>
<h3>Lua 5.3</h3><pre>local x = 10                local t = {1, 2, 3}       local p = {x = 1, y = 2}
x = x + 1                   t[1] = 5  (starts at 1)   p.x = p.y * 2    #t = length
if x > 5 then ... elseif x == 0 then ... else ... end
while cond do ... end       repeat ... until cond
for i = 1, 10 [, step] do ... end
for i, v in ipairs(t) do ... end      for k, v in pairs(p) do ... end
function add(a, b) return a + b end      local f = function(...) end
and  or  not  ==  ~=  &lt;  &lt;=  &gt;  &gt;=  +  -  *  /  //  %  ^  ..  #
-- comment      --[[ long comment ]]      [[ long string ]]
falsy: only nil and false (0 is true).  "a" .. 1 concatenates.
Also: closures, varargs, multiple returns, metatables, goto, pcall/error.
There are no coroutines and no io/require.</pre>
<h3>3D</h3><pre>Y up, X right, Z into the screen.
glCam() places the camera. glMove/glTurn/glSize transform what is drawn afterwards.
glPush()/glPop() save and restore the transform. draw() starts with glIdent().
A face is visible when its vertices go clockwise as seen from the camera.</pre>`;
    for (const c in cats) {
      h += `<h3>${cats[c]}</h3><table>`;
      for (const [n, sig, desc, cat] of R64.API) if (cat === c) h += `<tr><td>${n}${esc(sig)}</td><td>${esc(desc)}</td></tr>`;
      h += '</table>';
    }
    h += '<h3>Lua standard library</h3><table>';
    for (const lib in R64.LUA_STDLIB) {
      const names = R64.LUA_STDLIB[lib].map(n => (lib === 'base' ? n : lib + '.' + n));
      h += `<tr><td>${lib}</td><td>${esc(names.join('  '))}</td></tr>`;
    }
    h += '</table><h3>Constants</h3><div class="chips"><span class="chip">SW, SH = screen width and height</span>';
    for (const k in RGBA_CONSTANTS) {
      const v = RGBA_CONSTANTS[k];
      h += `<span class="chip">${k} = ${k in R64.COLOR_CONSTANTS_RGBA ? '0x' + v.toString(16).toUpperCase().padStart(8, '0') : v}</span>`;
    }
    h += '</div><h3>Colors</h3><pre>Colors are 0xRRGGBBAA: red, green, blue and alpha (opacity) from 00 to FF.\n' +
      'rgb(r, g, b, [a]) builds one from 0-255 numbers. Alpha 0 is invisible (TRANSPARENT), FF is solid and\n' +
      'anything in between blends with what is behind (draw translucent things last, back to front).\n' +
      'PNG images keep their alpha. pget(x, y) returns 0xRRGGBBFF.</pre>' +
      '<h3>Palette cartridges (-- colors: palette)</h3><pre>With the line "-- colors: palette" (and in ROMs from before 32-bit color) colors are\n' +
      'indices of this 64-color palette (index = r*16 + g*4 + b, or rgb(r,g,b) with 0-3), the constants\n' +
      'above are those indices and images are converted to the palette.</pre><div>';
    const p = R64.makePalette();
    for (let i = 0; i < 64; i++) {
      const lum = p[i * 3] * 0.3 + p[i * 3 + 1] * 0.59 + p[i * 3 + 2] * 0.11;
      h += `<span class="sw" style="background:rgb(${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]});color:${lum > 110 ? '#000' : '#fff'}">${i}</span>`;
    }
    h += '</div><h3>Controls</h3><pre>Arrows / WASD   = d-pad       Z / J / Space = A        X / K = B\n' +
      'C / U = X       V / I = Y     Enter / P = START       (also gamepad and touch)</pre>';
    $('docs').innerHTML = h;
  }

  // ---------- startup ----------
  buildDocs();
  try { images = JSON.parse(localStorage.getItem(STORE_IMG) || '[]').map(R64.imageFromJSON); } catch (e) { images = []; }
  try {
    // (o.modelo / o.textura and STORE_MOD_OLD: backward compatibility with what v0.2 saved)
    const saved = localStorage.getItem(STORE_MOD) || localStorage.getItem(STORE_MOD_OLD) || '[]';
    models = JSON.parse(saved).map(o => {
      const tex = o.texture !== undefined ? o.texture : o.textura;
      return { model: R64.modelFromJSON(o.model || o.modelo), texture: tex ? R64.imageFromJSON(tex) : null };
    });
  } catch (e) { models = []; }
  try { sounds = JSON.parse(localStorage.getItem(STORE_SND) || '[]').map(R64.soundFromJSON); } catch (e) { sounds = []; }
  renderImages();
  let initial = null;
  try { initial = localStorage.getItem(STORE); } catch (e) { /* nothing */ }
  setSource(initial && initial.trim() ? initial : TEMPLATE);
  lastSaved = src.value;
  print('Return64 v' + R64.VERSION + ' — Ctrl+Enter runs. Click on the screen to play.', 'dim');
  run();
})();
