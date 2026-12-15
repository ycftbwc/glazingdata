(function () {
  'use strict';
  const G = window.Glaze;
  const P = G.Protocol, M = G.Matrix, Hg = G.Homography;
  const $ = (id) => document.getElementById(id);
  const te = new TextEncoder();

  // ---------------- helpers ----------------
  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function fmtRate(bytesPerSec) {
    if (!bytesPerSec || !isFinite(bytesPerSec)) return '—';
    return fmtBytes(bytesPerSec) + '/s';
  }
  function quickHash(bytes) {
    let h = 2166136261 >>> 0;
    const step = Math.max(1, Math.floor(bytes.length / 64));
    for (let i = 0; i < bytes.length; i += step) {
      h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= bytes.length;
    return h >>> 0;
  }
  function sanitizeName(name) {
    return String(name || 'file').split(/[\\/]/).pop().replace(/[<>:"|?*]+/g, '_') || 'file';
  }

  // ---------------- tabs & segmented ----------------
  document.querySelectorAll('.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      $('tab-' + btn.dataset.tab).classList.add('active');
      if (btn.dataset.tab === 'history') renderHistory();
    });
  });
  function segmented(id, onChange) {
    const el = $(id);
    el.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        el.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        onChange(btn.dataset.value);
      });
    });
    return () => el.querySelector('button.active').dataset.value;
  }
  const getSendMode = segmented('sendModeSeg', (v) => {
    $('profileField').style.display = v === 'color' ? '' : 'none';
    $('eccField').style.display = v === 'color' ? '' : 'none';
    $('modField').style.display = v === 'color' ? '' : 'none';
    $('qrSizeField').style.display = v === 'qr' ? '' : 'none';
  });
  const getRecvMode = segmented('recvModeSeg', (v) => {
    $('lanesField').style.display = v === 'color' ? '' : 'none';
    $('colorRecvControls').style.display = v === 'color' ? '' : 'none';
    $('recvHint').textContent = v === 'color'
      ? 'Point the camera at the sender screen, fill the frame with it, and drag the four corners onto the white screen border if auto-detect is off.'
      : 'Point the camera at the animated QR codes. QR mode uses fixed error correction on both sides.';
  });

  // ---------------- history ----------------
  const HIST_KEY = 'glazingdata.history.v1';
  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveHistory(h) { localStorage.setItem(HIST_KEY, JSON.stringify(h)); }
  function addHistory(entry) {
    const h = loadHistory();
    h.unshift(Object.assign({ id: Date.now() + '-' + Math.floor(Math.random() * 1e6), ts: Date.now(), favorite: false }, entry));
    saveHistory(h.slice(0, 200));
  }
  function renderHistory() {
    const list = $('historyList');
    const favOnly = $('favOnly').checked;
    const h = loadHistory().filter((e) => !favOnly || e.favorite);
    list.innerHTML = '';
    if (!h.length) {
      list.innerHTML = '<li><span class="grow">No transfers yet.</span></li>';
      return;
    }
    for (const e of h) {
      const li = document.createElement('li');
      const when = new Date(e.ts).toLocaleString();
      li.innerHTML =
        '<span class="dir ' + e.direction + '">' + (e.direction === 'sent' ? 'SENT' : 'RCVD') + '</span>' +
        '<span class="grow"><span class="title"></span><span class="sub"></span></span>' +
        '<button class="iconbtn star" title="Favorite" aria-label="Star">' + (e.favorite ? '★' : '☆') + '</button>' +
        '<button class="iconbtn del" title="Delete" aria-label="Delete">×</button>';
      li.querySelector('.title').textContent = e.name || '(transfer)';
      li.querySelector('.sub').textContent =
        when + ' · ' + fmtBytes(e.size || 0) + (e.frames ? ' · ' + e.frames + ' frames' : '') +
        (e.note ? ' · ' + e.note : '');
      const starBtn = li.querySelector('.star');
      if (e.favorite) starBtn.classList.add('starred');
      starBtn.addEventListener('click', () => {
        const all = loadHistory();
        const t = all.find((x) => x.id === e.id);
        if (t) { t.favorite = !t.favorite; saveHistory(all); renderHistory(); }
      });
      li.querySelector('.del').addEventListener('click', () => {
        saveHistory(loadHistory().filter((x) => x.id !== e.id)); renderHistory();
      });
      list.appendChild(li);
    }
  }
  $('favOnly').addEventListener('change', renderHistory);
  $('clearHistoryBtn').addEventListener('click', () => { saveHistory([]); renderHistory(); });

  // ---------------- presets (favorite send profiles) ----------------
  const PRESET_KEY = 'glazingdata.presets.v1';
  function loadPresets() {
    try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '{}'); } catch (e) { return {}; }
  }
  function renderPresets() {
    const sel = $('presetSelect');
    const presets = loadPresets();
    sel.innerHTML = '<option value="">— none saved —</option>';
    for (const name of Object.keys(presets)) {
      const o = document.createElement('option');
      o.value = name; o.textContent = name;
      sel.appendChild(o);
    }
  }
  $('savePresetBtn').addEventListener('click', () => {
    const name = prompt('Name this favorite profile:');
    if (!name) return;
    const presets = loadPresets();
    presets[name] = {
      mode: getSendMode(), profile: $('gridProfile').value,
      lanes: $('sendLanes').value, fps: $('sendFps').value, ecc: $('sendEcc').value,
      modulation: $('sendModulation').value,
    };
    localStorage.setItem(PRESET_KEY, JSON.stringify(presets));
    renderPresets();
    $('presetSelect').value = name;
  });
  $('presetSelect').addEventListener('change', () => {
    const p = loadPresets()[$('presetSelect').value];
    if (!p) return;
    const seg = $('sendModeSeg');
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === p.mode));
    seg.querySelector('button.active').click();
    $('gridProfile').value = p.profile;
    $('sendLanes').value = p.lanes;
    $('sendFps').value = p.fps;
    $('sendEcc').value = p.ecc;
    if (p.modulation != null) $('sendModulation').value = p.modulation;
  });
  $('deletePresetBtn').addEventListener('click', () => {
    const name = $('presetSelect').value;
    if (!name) return;
    const presets = loadPresets();
    delete presets[name];
    localStorage.setItem(PRESET_KEY, JSON.stringify(presets));
    renderPresets();
  });

  // ---------------- receiver core (shared by camera / QR / simulate) ----------------
  class ReceiverCore {
    constructor(onComplete) {
      this.onComplete = onComplete;
      this.reset();
    }
    reset() {
      this.decoder = null;
      this.meta = null;
      this.sessionId = null;
      this.accepted = 0;
      this.rsFixed = 0;
      this.wireBytes = 0;
      this.completed = false;
      this.blob = null;
      this.firstAt = 0;
    }
    feed(wire, nsym) {
      const un = P.unpackFrame(wire, nsym);
      if (!un.ok) return { status: 'bad', reason: un.reason };
      if (!this.decoder || this.sessionId !== un.sessionId ||
          this.meta.K !== un.K || this.meta.totalLen !== un.totalLen ||
          this.meta.blockSize !== un.blockSize) {
        this.decoder = new G.Fountain.FountainDecoder(un.totalLen, un.blockSize, un.K, un.sessionId);
        this.meta = { K: un.K, totalLen: un.totalLen, blockSize: un.blockSize, flags: un.flags };
        this.sessionId = un.sessionId;
        this.accepted = 0; this.rsFixed = 0; this.wireBytes = 0;
        this.completed = false; this.blob = null; this.firstAt = Date.now();
      }
      if (this.completed) return { status: 'dup' };
      const res = this.decoder.addFrame(un.seq, un.payload);
      this.rsFixed += un.errorsFixed || 0;
      if (res.added && !res.duplicate) {
        this.accepted++;
        this.wireBytes += wire.length;
      }
      if (this.decoder.isComplete()) {
        this.completed = true;
        this.blob = this.decoder.assemble();
        if (this.onComplete) this.onComplete(this.blob, this.meta, this);
        return { status: 'complete', newlySolved: res.newlySolved };
      }
      return { status: res.duplicate ? 'dup' : 'frame', newlySolved: res.newlySolved };
    }
    progress() {
      if (!this.decoder) return 0;
      return this.decoder.solvedCount / Math.max(1, this.decoder.K);
    }
  }

  // ---------------- sender ----------------
  let sendFiles = []; // {name,type,size,file}
  function renderSendList() {
    const ul = $('sendFileList');
    ul.innerHTML = '';
    let total = 0;
    sendFiles.forEach((f, i) => {
      total += f.size;
      const li = document.createElement('li');
      li.innerHTML = '<span class="fname"></span><span class="meta"></span><button class="rm" title="Remove">×</button>';
      li.querySelector('.fname').textContent = f.name;
      li.querySelector('.meta').textContent =
        (f.pending ? 'converting… ' : fmtBytes(f.size)) + (f.note ? ' · ' + f.note : '');
      li.querySelector('.rm').addEventListener('click', () => { sendFiles.splice(i, 1); renderSendList(); });
      ul.appendChild(li);
    });
    const textLen = te.encode($('textMessage').value).length;
    $('sendTotal').textContent =
      (sendFiles.length ? sendFiles.length + ' file(s), ' + fmtBytes(total) : 'No files yet.') +
      (textLen ? '  ·  text message ' + fmtBytes(textLen) : '');
  }
  // Images are auto-transcoded to the smallest usable AVIF (max 1280px
  // long edge, quality 0.45) so photos/screenshots cross the optical link
  // in a fraction of their original size. Falls back to WebP, then JPEG,
  // and keeps the original file if nothing comes out smaller.
  function replaceExt(name, ext) {
    const slash = name.lastIndexOf('/');
    const dot = name.lastIndexOf('.');
    return (dot > slash ? name.slice(0, dot) : name) + '.' + ext;
  }
  async function transcodeImage(entry) {
    const f = entry.file;
    if (!f || !/^image\//.test(f.type || '')) return null;
    if (f.type === 'image/gif' || f.type === 'image/svg+xml') return null; // keep animation/vector originals
    if (f.type === 'image/avif' && f.size < 300 * 1024) return null; // already small AVIF
    let bmp = null;
    try { bmp = await createImageBitmap(f); } catch (e) { return null; }
    try {
      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const attempts = [
        ['image/avif', 0.45, 'avif'],
        ['image/webp', 0.5, 'webp'],
        ['image/jpeg', 0.6, 'jpg'],
      ];
      for (const [type, q, ext] of attempts) {
        let blob = null;
        try { blob = await new Promise((res) => canvas.toBlob(res, type, q)); } catch (e) { /* next */ }
        // toBlob silently falls back to PNG for unsupported types; reject those.
        if (!blob || blob.type !== type) continue;
        if (blob.size < f.size || scale < 1) {
          const data = new Uint8Array(await blob.arrayBuffer());
          return { data, type, ext, origSize: f.size };
        }
      }
      return null;
    } finally {
      if (bmp && bmp.close) bmp.close();
    }
  }
  function addFileObjects(fileList) {
    for (const f of fileList) {
      const entry = { name: f.webkitRelativePath || f.name, type: f.type || 'application/octet-stream', size: f.size, file: f };
      sendFiles.push(entry);
      if (/^image\//.test(f.type || '') && f.type !== 'image/gif' && f.type !== 'image/svg+xml') {
        entry.pending = true;
        transcodeImage(entry).then((res) => {
          entry.pending = false;
          if (res && sendFiles.includes(entry)) {
            entry.data = res.data;
            entry.type = res.type;
            entry.size = res.data.length;
            entry.name = replaceExt(entry.name, res.ext);
            entry.note = res.ext.toUpperCase() + ' · was ' + fmtBytes(res.origSize);
          }
          renderSendList();
        }).catch(() => { entry.pending = false; renderSendList(); });
      }
    }
    renderSendList();
  }
  $('textMessage').addEventListener('input', renderSendList);
  const dz = $('dropzone');
  dz.addEventListener('click', () => $('fileInput').click());
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
  $('fileInput').addEventListener('change', (e) => { addFileObjects(e.target.files); e.target.value = ''; });
  $('folderInput').addEventListener('change', (e) => { addFileObjects(e.target.files); e.target.value = ''; });
  $('pickFolderBtn').addEventListener('click', () => $('folderInput').click());
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragging'); }));
  dz.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) addFileObjects(e.dataTransfer.files); });
  $('demoTextBtn').addEventListener('click', () => {
    $('textMessage').value =
      'Hello from GlazingData! This message crossed the room as light.\n' +
      'Fountain codes mean dropped frames do not matter — keep watching until the receiver says complete.';
    renderSendList();
    $('textMessage').focus();
  });

  const sendState = {
    running: false, paused: false, timer: null, statsTimer: null,
    session: null, encoder: null, profile: null, nsym: 24, lanes: 1,
    mode: 'color', fps: 15, loop: true, seqBase: 0, ticks: 0,
    wireBytesTotal: 0, startedAt: 0, wakeLock: null, targetSeq: Infinity,
    rafId: null, nextAt: 0,
  };

  // Vsync-locked sender clock: frames are drawn inside requestAnimationFrame
  // so each displayed frame is presented cleanly for whole refresh cycles.
  // A free-running setInterval often flips mid-refresh, and rolling-shutter
  // cameras then capture half-old/half-new frames (a major real-world
  // failure mode that the simulator — which samples whole frames — hides).
  function startSenderClock() {
    stopSenderClock();
    sendState.nextAt = performance.now() + 50;
    const loop = (ts) => {
      if (!sendState.running) { sendState.rafId = null; return; }
      if (!sendState.paused && ts >= sendState.nextAt) {
        sendTick();
        sendState.nextAt = ts + 1000 / sendState.fps;
        while (sendState.nextAt <= ts) sendState.nextAt += 1000 / sendState.fps;
      }
      sendState.rafId = requestAnimationFrame(loop);
    };
    sendState.rafId = requestAnimationFrame(loop);
  }
  function stopSenderClock() {
    if (sendState.rafId != null) cancelAnimationFrame(sendState.rafId);
    sendState.rafId = null;
  }

  async function buildSession(fileEntries, opts) {
    const filesData = [];
    for (const f of fileEntries) {
      filesData.push({ name: f.name, type: f.type, data: f.data });
    }
    const prepared = await P.prepareBlob(filesData, {
      compress: opts.compress,
      kind: opts.kind,
      textPreview: opts.kind === 'text' ? new TextDecoder().decode(fileEntries[0].data) : undefined,
    });
    const blockSize = opts.blockSize;
    const session = {
      sessionId: P.randomSessionId(),
      totalLen: prepared.blob.length,
      blockSize,
      K: Math.max(1, Math.ceil(prepared.blob.length / blockSize)),
      flags: prepared.flags,
    };
    return { prepared, session, encoder: new G.Fountain.FountainEncoder(prepared.blob, blockSize, session.sessionId) };
  }

  // Stage aspect for square cells (color) or square QR tiles: lanes side
  // by side, each lane at its square-cell aspect. A fixed 3:2 stage
  // stretched cells ~1.4x vertically, wasting camera resolution.
  function applyStageAspect() {
    const stage = $('sendStage');
    let aspect;
    if (sendState.session && sendState.running) {
      aspect = sendState.mode === 'color'
        ? M.laneAspect(sendState.profile) * sendState.lanes
        : sendState.lanes;
    } else if (getSendMode() === 'color') {
      aspect = M.laneAspect(M.PROFILES[$('gridProfile').value]) * parseInt($('sendLanes').value, 10);
    } else {
      aspect = parseInt($('sendLanes').value, 10);
    }
    stage.style.aspectRatio = aspect.toFixed(4);
    // Respect the aspect: width capped by height budget, otherwise a
    // max-height-capped box would squeeze lanes vertically.
    stage.style.width = 'min(100%, calc(74vh * ' + aspect.toFixed(4) + '))';
  }

  function sizeSendCanvas() {
    const stage = $('sendStage');
    const canvas = $('sendCanvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, stage.clientWidth), h = Math.max(240, stage.clientHeight);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  function drawColorTick() {
    const canvas = $('sendCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    // Fit lanes at square-cell aspect inside the canvas (letterbox in
    // fullscreen, where the screen aspect rarely matches the lane aspect).
    const totalAspect = M.laneAspect(sendState.profile) * sendState.lanes;
    let drawW = W, drawH = H;
    if (W / H > totalAspect) drawW = H * totalAspect;
    else drawH = W / totalAspect;
    const ox0 = (W - drawW) / 2, oy0 = (H - drawH) / 2;
    const laneW = drawW / sendState.lanes;
    let tickWire = 0;
    for (let lane = 0; lane < sendState.lanes; lane++) {
      const seq = sendState.seqBase + lane;
      const fr = sendState.encoder.encodeFrame(seq);
      const wire = P.packFrame(sendState.session, seq, fr.payload, sendState.nsym);
      tickWire += wire.length;
      const strip = P.stripEncode({
        gridW: sendState.profile.gridW, gridH: sendState.profile.gridH,
        nsym: sendState.nsym, frameLen: wire.length, mode: sendState.modMode || 0,
      });
      M.renderLaneCtx(ctx, ox0 + lane * laneW, oy0, laneW, drawH, wire, sendState.profile, strip, sendState.modMode || 0);
    }
    sendState.wireBytesTotal += tickWire;
    sendState.seqBase += sendState.lanes;
    sendState.ticks++;
  }

  function drawQrTick() {
    const canvas = $('sendCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    const tile = Math.min(W / sendState.lanes, H);
    let tickWire = 0;
    for (let lane = 0; lane < sendState.lanes; lane++) {
      const seq = sendState.seqBase + lane;
      const fr = sendState.encoder.encodeFrame(seq);
      const wire = P.packFrame(sendState.session, seq, fr.payload, sendState.nsym);
      tickWire += wire.length;
      let bin = '';
      for (let i = 0; i < wire.length; i += 4096) {
        bin += String.fromCharCode.apply(null, wire.subarray(i, i + 4096));
      }
      const qr = qrcode(0, 'M');
      qr.addData(bin, 'Byte');
      qr.make();
      const count = qr.getModuleCount();
      // Quiet zone: shrink the code to 84% of its tile so a white margin
      // (the canvas is filled white) surrounds it — decoders need it.
      const qrSpan = tile * 0.84;
      const slotW = W / sendState.lanes;
      const ox = lane * slotW + (slotW - qrSpan) / 2;
      const oy = (H - qrSpan) / 2;
      // Render modules into a tiny offscreen canvas, then scale up with
      // smoothing off: one drawImage per tile instead of ~10k fillRects
      // (the old path could not keep up at high fps/lanes).
      if (!sendState.qrCache) sendState.qrCache = document.createElement('canvas');
      const qc = sendState.qrCache;
      if (qc.width !== count || qc.height !== count) { qc.width = count; qc.height = count; }
      const qctx = qc.getContext('2d');
      const im = qctx.createImageData(count, count);
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          const o = (r * count + c) * 4;
          const v = qr.isDark(r, c) ? 0 : 255;
          im.data[o] = v; im.data[o + 1] = v; im.data[o + 2] = v; im.data[o + 3] = 255;
        }
      }
      qctx.putImageData(im, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(qc, ox, oy, qrSpan, qrSpan);
      ctx.imageSmoothingEnabled = true;
    }
    sendState.wireBytesTotal += tickWire;
    sendState.seqBase += sendState.lanes;
    sendState.ticks++;
  }

  function sendTick() {
    if (!sendState.running || sendState.paused) return;
    if (!sendState.loop && sendState.seqBase >= sendState.targetSeq) {
      pauseSender(true);
      $('sendStageTitle').textContent = 'Stream finished (loop off) — resume if the receiver needs more';
      return;
    }
    if (sendState.mode === 'color') drawColorTick(); else drawQrTick();
  }

  function updateSendStats() {
    if (!sendState.running && !sendState.session) return;
    const elapsed = Math.max(1, (Date.now() - sendState.startedAt) / 1000);
    $('statFrames').textContent = String(sendState.ticks * sendState.lanes);
    $('statRate').textContent = fmtRate(sendState.wireBytesTotal / elapsed);
    const K = sendState.session ? sendState.session.K : 1;
    $('statSeq').textContent = sendState.seqBase + ' / ~' + Math.round(K * 1.3);
    $('sendProgressBar').style.width = Math.min(100, (sendState.seqBase / (K * 1.3)) * 100) + '%';
  }

  function pauseSender(finished) {
    sendState.paused = true;
    $('pauseSendBtn').textContent = 'Resume';
    stopSenderClock();
  }
  function resumeSender() {
    if (!sendState.session) return;
    sendState.paused = false;
    $('pauseSendBtn').textContent = 'Pause';
    if (sendState.wakeLock === null) requestWakeLock();
    startSenderClock();
    sendTick();
  }
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        sendState.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* unsupported / denied */ }
  }
  function releaseWakeLock() {
    try { if (sendState.wakeLock && sendState.wakeLock.release) sendState.wakeLock.release(); } catch (e) {}
    sendState.wakeLock = null;
  }
  function stopSender() {
    sendState.running = false;
    sendState.paused = false;
    stopSenderClock();
    if (sendState.statsTimer) clearInterval(sendState.statsTimer);
    sendState.timer = null; sendState.statsTimer = null;
    releaseWakeLock();
    $('sendStageWrap').hidden = true;
    $('startSendBtn').disabled = false;
  }

  $('startSendBtn').addEventListener('click', async () => {
    const text = $('textMessage').value;
    const entries = [];
    for (const f of sendFiles) {
      // Transcoded images carry their converted bytes in f.data.
      const data = f.data ? f.data : new Uint8Array(await f.file.arrayBuffer());
      entries.push({ name: f.name, type: f.type, size: data.length, data });
    }
    let kind = 'files';
    if (text.trim()) {
      entries.push({ name: 'message.txt', type: 'text/plain', size: te.encode(text).length, data: te.encode(text) });
      if (sendFiles.length === 0) kind = 'text';
    }
    if (!entries.length) { alert('Choose at least one file or type a text message.'); return; }

    const mode = getSendMode();
    const lanes = parseInt($('sendLanes').value, 10);
    const fps = parseInt($('sendFps').value, 10);
    const profile = M.PROFILES[$('gridProfile').value];
    const nsym = mode === 'qr' ? 24 : parseInt($('sendEcc').value, 10);
    const modMode = mode === 'color' ? parseInt($('sendModulation').value, 10) : 0;
    const cap = mode === 'qr' ? parseInt($('qrSize').value, 10) : M.capacityForMode(profile, modMode);
    const blockSize = P.framePayloadCapacity(cap, nsym);
    if (blockSize <= 0) { alert('Frame too small for this error correction level.'); return; }
    if (mode === 'qr' && typeof qrcode === 'undefined') {
      alert('QR encoder library failed to load. Check your connection or use Color matrix mode.');
      return;
    }

    $('startSendBtn').disabled = true;
    $('startSendBtn').textContent = 'Preparing…';
    let built;
    try {
      built = await buildSession(entries, {
        compress: $('sendCompress').checked,
        kind, blockSize,
      });
    } catch (e) {
      $('startSendBtn').disabled = false;
      $('startSendBtn').textContent = 'Start sending';
      alert('Could not prepare transfer: ' + e.message);
      return;
    }
    $('startSendBtn').textContent = 'Start sending';

    Object.assign(sendState, {
      running: true, paused: false, session: built.session, encoder: built.encoder,
      profile, nsym, lanes, mode, fps, modMode,
      loop: $('sendLoop').checked,
      seqBase: 0, ticks: 0, wireBytesTotal: 0, startedAt: Date.now(),
      targetSeq: built.session.K + Math.ceil(built.session.K * 0.4) + 20,
    });
    $('sendStageWrap').hidden = false;
    $('sendStageWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('sendStageTitle').textContent =
      (mode === 'color' ? 'Color matrix' : 'Animated QR') + ' · ' +
      entries.map((e) => e.name.split('/').pop()).slice(0, 3).join(', ') +
      (entries.length > 3 ? ' +' + (entries.length - 3) + ' more' : '');
    $('sendSessionLine').textContent =
      'Session ' + built.session.sessionId.toString(16).padStart(8, '0') +
      ' · ' + fmtBytes(entries.reduce((a, e) => a + e.size, 0)) +
      ' · ' + built.session.K + ' blocks · ' + lanes + ' lane(s) · ' + fps + ' fps' +
      (built.session.flags & P.FLAG_COMPRESSED ? ' · compressed' : '');
    applyStageAspect();
    sizeSendCanvas();
    requestWakeLock();
    startSenderClock();
    sendTick();
    if (sendState.statsTimer) clearInterval(sendState.statsTimer);
    sendState.statsTimer = setInterval(updateSendStats, 250);
    updateSendStats();
    addHistory({
      direction: 'sent', kind, name: entries[0].name,
      size: entries.reduce((a, e) => a + e.size, 0),
      note: mode + ' · ' + lanes + ' lane(s)',
    });
  });
  $('pauseSendBtn').addEventListener('click', () => {
    if (sendState.paused) resumeSender(); else pauseSender(false);
  });
  $('stopSendBtn').addEventListener('click', stopSender);
  $('fullscreenBtn').addEventListener('click', () => {
    const el = $('sendStage');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
  });
  document.addEventListener('fullscreenchange', () => { if (sendState.session) sizeSendCanvas(); });
  window.addEventListener('resize', () => { if (sendState.session && sendState.running) sizeSendCanvas(); });

  // ---------------- camera receiver ----------------
  const recvState = {
    core: null, stream: null, timer: null, tick: 0,
    corners: [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]],
    userDragged: false, dragging: -1, lastHashByLane: {},
    pendingBlob: null, pendingMeta: null, received: null,
    processCanvas: document.createElement('canvas'),
    startedAt: 0, rateSamples: [],
    stripFails: 0, lastRefineAt: 0, wantRefine: false, refinedForFailKey: '',
    knownParams: null, smoothRefs: null, smoothSession: null,
    headerOk: 0, bypassFails: 0, qrCanvas: null, qrPrev: null,
    rotate: 0, prevFrame: null,
    locked: false, detHistory: [],
  };
  recvState.core = new ReceiverCore(onReceiveComplete);

  function setRecvStatus(msg) { $('recvStatus').textContent = msg; }
  function updateRecvStats() {
    const core = recvState.core;
    $('rStatAccepted').textContent = String(core.accepted);
    $('rStatRs').textContent = String(core.rsFixed);
    if (core.decoder) {
      $('rStatSolved').textContent = core.decoder.solvedCount + ' / ' + core.decoder.K;
    } else {
      $('rStatSolved').textContent = '—';
    }
    $('recvProgressBar').style.width = (core.progress() * 100).toFixed(1) + '%';
    // Rate from wire bytes over elapsed since first frame.
    if (core.firstAt && core.wireBytes > 0) {
      const sec = Math.max(1, (Date.now() - core.firstAt) / 1000);
      $('rStatRate').textContent = fmtRate(core.wireBytes / sec);
    }
  }

  // Corners are stored in *processing* (possibly rotated) frame fractions;
  // the overlay shows them in unrotated display fractions. These convert
  // between the two for the current rotation (clockwise degrees).
  function procToDisplay(p) {
    switch (recvState.rotate) {
      case 90: return [p[1], 1 - p[0]];
      case 180: return [1 - p[0], 1 - p[1]];
      case 270: return [1 - p[1], p[0]];
      default: return p;
    }
  }
  function displayToProc(p) {
    switch (recvState.rotate) {
      case 90: return [1 - p[1], p[0]];
      case 180: return [1 - p[0], 1 - p[1]];
      case 270: return [p[1], 1 - p[0]];
      default: return p;
    }
  }
  // Size the camera box to the actual video aspect (landscape phones get a
  // wide box, portrait a tall one), capped by viewport height.
  function layoutCamwrap() {
    const v = $('camVideo');
    if (!v.videoWidth) return;
    const wrap = document.querySelector('.camwrap');
    const ar = v.videoWidth / v.videoHeight;
    wrap.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight;
    const maxW = Math.floor(window.innerHeight * 0.78 * ar);
    wrap.style.width = 'min(100%, ' + maxW + 'px)';
    drawOverlay();
  }
  $('camVideo').addEventListener('loadedmetadata', layoutCamwrap);

  function contentRect() {
    const video = $('camVideo');
    const rect = video.getBoundingClientRect();
    const iw = video.videoWidth || 4, ih = video.videoHeight || 3;
    const scale = Math.min(rect.width / iw, rect.height / ih);
    const cw = iw * scale, ch = ih * scale;
    return {
      x: rect.left + (rect.width - cw) / 2,
      y: rect.top + (rect.height - ch) / 2,
      w: cw, h: ch,
    };
  }
  function drawOverlay() {
    const overlay = $('camOverlay');
    const wrap = overlay.parentElement.getBoundingClientRect();
    if (overlay.width !== Math.round(wrap.width)) overlay.width = Math.round(wrap.width);
    if (overlay.height !== Math.round(wrap.height)) overlay.height = Math.round(wrap.height);
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const cr = contentRect();
    const wr = overlay.getBoundingClientRect();
    const ox = cr.x - wr.left, oy = cr.y - wr.top;
    const pts = recvState.corners.map((c) => {
      const d = procToDisplay(c);
      return [ox + d[0] * cr.w, oy + d[1] * cr.h];
    });
    ctx.strokeStyle = '#3fb950';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
    ctx.closePath();
    ctx.stroke();
    pts.forEach((p, i) => {
      ctx.fillStyle = i === recvState.dragging ? '#d29922' : '#3fb950';
      ctx.beginPath(); ctx.arc(p[0], p[1], 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000';
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), p[0], p[1]);
    });
  }

  function overlayPointer(e) {
    const cr = contentRect();
    const disp = [
      Math.max(0, Math.min(1, (e.clientX - cr.x) / cr.w)),
      Math.max(0, Math.min(1, (e.clientY - cr.y) / cr.h)),
    ];
    return displayToProc(disp);
  }
  const overlayEl = $('camOverlay');
  overlayEl.addEventListener('pointerdown', (e) => {
    const p = overlayPointer(e);
    let best = -1, bd = 1e9;
    recvState.corners.forEach((c, i) => {
      const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    if (bd < 0.02) {
      recvState.dragging = best;
      recvState.userDragged = true;
      overlayEl.setPointerCapture(e.pointerId);
    }
  });
  overlayEl.addEventListener('pointermove', (e) => {
    if (recvState.dragging < 0) return;
    recvState.corners[recvState.dragging] = overlayPointer(e);
    drawOverlay();
  });
  const endDrag = () => { recvState.dragging = -1; drawOverlay(); };
  overlayEl.addEventListener('pointerup', endDrag);
  overlayEl.addEventListener('pointercancel', endDrag);

  $('confThreshold').addEventListener('input', (e) => {
    $('confOut').textContent = e.target.value + '%';
  });

  async function listCameras() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const sel = $('cameraSelect');
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const cur = sel.value;
      sel.innerHTML = '';
      cams.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || ('Camera ' + (i + 1));
        sel.appendChild(o);
      });
      if (!cams.length) sel.innerHTML = '<option value="">(default camera)</option>';
      if (cur) sel.value = cur;
    } catch (e) { /* enumerate may need permission first */ }
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecvStatus('Camera API not available in this browser/context. Use HTTPS or localhost.');
      return;
    }
    const deviceId = $('cameraSelect').value;
    const constraints = {
      audio: false,
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      stopCameraTracks();
      recvState.stream = stream;
      const video = $('camVideo');
      video.srcObject = stream;
      await video.play();
      layoutCamwrap();
      await listCameras();
      $('startCamBtn').disabled = true;
      $('stopCamBtn').disabled = false;
      recvState.startedAt = Date.now();
      setRecvStatus('Camera running — point it at the sender screen.');
      if (recvState.timer) clearInterval(recvState.timer);
      recvState.timer = setInterval(processCameraFrame, 60);
      drawOverlay();
    } catch (err) {
      setRecvStatus('Camera error: ' + err.message);
    }
  }
  function stopCameraTracks() {
    if (recvState.stream) {
      recvState.stream.getTracks().forEach((t) => t.stop());
      recvState.stream = null;
    }
  }
  function stopCamera() {
    if (recvState.timer) clearInterval(recvState.timer);
    recvState.timer = null;
    stopCameraTracks();
    $('camVideo').srcObject = null;
    $('startCamBtn').disabled = false;
    $('stopCamBtn').disabled = true;
    recvState.lastHashByLane = {};
    drawOverlay();
  }
  $('startCamBtn').addEventListener('click', startCamera);
  $('stopCamBtn').addEventListener('click', stopCamera);
  $('cameraSelect').addEventListener('change', () => { if (recvState.stream) startCamera(); });
  $('resetRecvBtn').addEventListener('click', () => {
    recvState.core.reset();
    recvState.lastHashByLane = {};
    recvState.knownParams = null;
    recvState.locked = false;
    recvState.detHistory = [];
    recvState.smoothRefs = null;
    recvState.smoothSession = null;
    recvState.headerOk = 0;
    recvState.bypassFails = 0;
    recvState.qrPrev = null;
    recvState.stripFails = 0;
    recvState.pendingBlob = null;
    recvState.received = null;
    $('recvFileList').innerHTML = '';
    $('recvTextBox').hidden = true;
    $('downloadAllBtn').hidden = true;
    $('saveFolderBtn').hidden = true;
    $('recvVerifyLine').textContent = '';
    setRecvStatus('Reception reset.');
    updateRecvStats();
  });

  function drawRectified(sampled) {
    const canvas = $('rectPreview');
    const strip = sampled.strip;
    const W = strip.gridW, H = strip.gridH;
    const mod = M.MODES[strip.mode] || M.MODES[0];
    canvas.width = W * 3; canvas.height = H * 3;
    const ctx = canvas.getContext('2d');
    for (let idx = 0; idx < W * H; idx++) {
      const bitPos = idx * mod.bpp;
      const byte = sampled.bytes[bitPos >> 3] || 0;
      const val = (byte >> (8 - mod.bpp - (bitPos & 7))) & ((1 << mod.bpp) - 1);
      ctx.fillStyle = M.PALETTE_CSS[mod.colors[val]];
      ctx.fillRect((idx % W) * 3, Math.floor(idx / W) * 3, 3, 3);
    }
  }

  // --- Automatic quad refinement -------------------------------------------
  // A few pixels of corner error destroys header decoding. When the header
  // strip fails repeatedly, search small scale/shift perturbations of the
  // quad around its centroid and keep the best-scoring alignment (header
  // magic-bit matches + margin, or a fully decoded strip).
  function alignmentScore(sampled) {
    if (!sampled) return -1e9;
    if (sampled.ok) return 10000 - (sampled.lowConfFrac || 0) * 4000;
    if (sampled.reason === 'strip') {
      return (sampled.magicMatches || 0) * 100 + (sampled.headerMargin || 0) * 50;
    }
    return -1000;
  }
  function transformCorners(corners, scale, dx, dy) {
    return corners.map((c) => [
      0.5 + (c[0] - 0.5) * scale + dx,
      0.5 + (c[1] - 0.5) * scale + dy,
    ]);
  }
  function refineAlignment(img, pw, ph, lanes) {
    const toPx = (cs) => cs.map((c) => [c[0] * pw, c[1] * ph]);
    const laneQ = (cs) => Hg.splitQuad(toPx(cs), lanes, 0);
    const q0 = laneQ(recvState.corners);
    if (!q0) return false;
    let bestScore = alignmentScore(M.sampleLane(img, q0));
    let bestCorners = null;
    const scales = [0.955, 0.97, 0.982, 1.018, 1.03, 1.045, 1.06];
    const shifts = [-0.01, 0, 0.01];
    for (const s of scales) {
      for (const dx of shifts) {
        for (const dy of shifts) {
          const cs = transformCorners(recvState.corners, s, dx, dy);
          const q = laneQ(cs);
          if (!q) continue;
          const sc = alignmentScore(M.sampleLane(img, q));
          if (sc > bestScore) { bestScore = sc; bestCorners = cs; }
        }
      }
    }
    if (bestCorners) {
      recvState.corners = bestCorners;
      recvState.userDragged = true; // don't let auto-detect overwrite the fix
      recvState.lastHashByLane = {};
      drawOverlay();
      return true;
    }
    return false;
  }
  $('refineBtn').addEventListener('click', () => { recvState.wantRefine = true; });
  $('rotateBtn').addEventListener('click', () => {
    recvState.rotate = (recvState.rotate + 90) % 360;
    $('rotateBtn').textContent = 'Rotate frame: ' + recvState.rotate + '°';
    recvState.corners = [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]];
    recvState.userDragged = false;
    recvState.lastHashByLane = {};
    recvState.prevFrame = null;
    drawOverlay();
    setRecvStatus('Processing frame rotated ' + recvState.rotate + '°. Auto-detect will re-find the screen.');
  });

  function processCameraFrame() {
    const video = $('camVideo');
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    const mode = getRecvMode();
    const proc = recvState.processCanvas;
    const bw = 1024;
    const bh = Math.round(bw * video.videoHeight / video.videoWidth);
    const rot = recvState.rotate;
    // Processing image dimensions (swapped when rotated 90/270).
    const pw = (rot === 90 || rot === 270) ? bh : bw;
    const ph = (rot === 90 || rot === 270) ? bw : bh;
    if (proc.width !== pw || proc.height !== ph) {
      proc.width = pw; proc.height = ph;
      recvState.prevFrame = null;
    }
    const pctx = proc.getContext('2d', { willReadFrequently: true });
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.fillStyle = '#000';
    pctx.fillRect(0, 0, pw, ph);
    if (rot === 90) { pctx.translate(pw, 0); pctx.rotate(Math.PI / 2); }
    else if (rot === 180) { pctx.translate(pw, ph); pctx.rotate(Math.PI); }
    else if (rot === 270) { pctx.translate(0, ph); pctx.rotate(-Math.PI / 2); }
    pctx.drawImage(video, 0, 0, bw, bh);
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    let img;
    try { img = pctx.getImageData(0, 0, pw, ph); } catch (e) { return; }
    recvState.tick++;

    // Temporal blending (color mode): average with the previous camera
    // frame when the picture barely changed. PWM banding phase drifts
    // between camera frames, so averaging cancels much of it; the change
    // gate prevents ghosting when the sender actually switched frames.
    if (mode === 'color' && $('blendFrames').checked) {
      const cur = img.data;
      const prev = recvState.prevFrame;
      if (prev && prev.length === cur.length) {
        let diff = 0, n = 0;
        for (let i = 0; i < cur.length; i += 48) {
          diff += Math.abs(cur[i] - prev[i]) + Math.abs(cur[i + 1] - prev[i + 1]) + Math.abs(cur[i + 2] - prev[i + 2]);
          n += 3;
        }
        if (n && diff / n < 16) {
          for (let i = 0; i < cur.length; i += 4) {
            cur[i] = Math.round(cur[i] * 0.55 + prev[i] * 0.45);
            cur[i + 1] = Math.round(cur[i + 1] * 0.55 + prev[i + 1] * 0.45);
            cur[i + 2] = Math.round(cur[i + 2] * 0.55 + prev[i + 2] * 0.45);
          }
        }
      }
      recvState.prevFrame = new Uint8ClampedArray(cur);
    } else {
      recvState.prevFrame = null;
    }

    // Auto corners: median-smoothed over recent detections, and locked
    // once headers decode so detection jitter can't knock alignment away
    // (the user should rarely need to drag corners by hand).
    if (mode === 'color' && $('autoCorners').checked && !recvState.userDragged &&
        !recvState.locked && recvState.tick % 5 === 0) {
      const det = Hg.autoDetectQuad(img);
      if (det) {
        const fracs = det.map((p) => [p[0] / pw, p[1] / ph]);
        recvState.detHistory.push(fracs);
        if (recvState.detHistory.length > 5) recvState.detHistory.shift();
        if (recvState.detHistory.length >= 3) {
          const hist = recvState.detHistory;
          const med = hist[0].map((_, i) => [0, 1].map((c) => {
            const vals = hist.map((h) => h[i][c]).sort((a, b) => a - b);
            return vals[Math.floor(vals.length / 2)];
          }));
          recvState.corners = recvState.corners.map((cur, i) => [
            cur[0] * 0.5 + med[i][0] * 0.5,
            cur[1] * 0.5 + med[i][1] * 0.5,
          ]);
        } else {
          recvState.corners = fracs;
        }
      }
    }
    drawOverlay();

    if (recvState.core.completed) return;

    if (mode === 'qr') {
      if (typeof jsQR === 'undefined') { setRecvStatus('QR decoder library failed to load.'); return; }
      // Change gate: don't re-run the (expensive) QR locator on the same
      // sender frame — at low sender fps most camera ticks are duplicates.
      if (recvState.qrPrev && recvState.qrPrev.length === img.data.length) {
        let diff = 0, n = 0;
        const pf = recvState.qrPrev;
        for (let i = 0; i < img.data.length; i += 64) {
          diff += Math.abs(img.data[i] - pf[i]) + Math.abs(img.data[i + 1] - pf[i + 1]);
          n += 2;
        }
        if (n && diff / n < 10) return;
      }
      recvState.qrPrev = new Uint8ClampedArray(img.data);
      // Downscaled first: cheaper locator and often better on dense codes;
      // full resolution as fallback.
      let res = null;
      if (!recvState.qrCanvas) recvState.qrCanvas = document.createElement('canvas');
      const qc = recvState.qrCanvas;
      const qw = 640, qh = Math.max(2, Math.round(ph * 640 / pw));
      if (qc.width !== qw || qc.height !== qh) { qc.width = qw; qc.height = qh; }
      const qctx = qc.getContext('2d', { willReadFrequently: true });
      qctx.drawImage(proc, 0, 0, qw, qh);
      try {
        const qimg = qctx.getImageData(0, 0, qw, qh);
        res = jsQR(qimg.data, qw, qh, { inversionAttempts: 'attemptBoth' });
      } catch (e) { /* ignore */ }
      if (!res || !res.binaryData) {
        res = jsQR(img.data, pw, ph, { inversionAttempts: 'attemptBoth' });
      }
      if (!res || !res.binaryData) return;
      const wire = new Uint8Array(res.binaryData);
      const h = quickHash(wire);
      if (recvState.lastHashByLane.qr === h) return;
      recvState.lastHashByLane.qr = h;
      const r = recvState.core.feed(wire, 24);
      if (r.status === 'bad') setRecvStatus('QR frame rejected (' + r.reason + ') — keep holding steady.');
      else if (r.status === 'frame') setRecvStatus('Receiving QR frames… ' + Math.round(recvState.core.progress() * 100) + '%');
      updateRecvStats();
      return;
    }

    // Color mode
    const quadPx = recvState.corners.map((c) => [c[0] * pw, c[1] * ph]);
    const lanes = parseInt($('recvLanes').value, 10);
    const thr = parseInt($('confThreshold').value, 10) / 100;
    let anyOk = false;
    for (let lane = 0; lane < lanes; lane++) {
      const laneQuad = Hg.splitQuad(quadPx, lanes, lane);
      if (!laneQuad) continue;
      let sampled = M.sampleLane(img, laneQuad, { refs: recvState.smoothRefs });
      let bypass = false;
      if (!sampled.ok && sampled.reason === 'strip' && recvState.knownParams) {
        // Header glitched this frame; grid/nsym/frameLen are already known
        // from earlier frames, so sample the data area directly.
        const s2 = M.sampleLane(img, laneQuad, { knownParams: recvState.knownParams, refs: recvState.smoothRefs });
        if (s2.ok) { sampled = s2; bypass = true; }
      }
      if (!sampled.ok) {
        if (lane === 0 && sampled.reason === 'strip') recvState.stripFails++;
        continue;
      }
      if (lane === 0 && !bypass) {
        recvState.stripFails = 0;
        recvState.headerOk++;
        recvState.locked = true; // stop auto-detect from moving a working alignment
        recvState.knownParams = {
          gridW: sampled.strip.gridW, gridH: sampled.strip.gridH,
          nsym: sampled.strip.nsym, frameLen: sampled.strip.frameLen,
          mode: sampled.strip.mode,
        };
      }
      anyOk = true;
      if (lane === 0) drawRectified(sampled);
      if (sampled.lowConfFrac > thr) {
        setRecvStatus('Frame too blurry/misaligned (' + Math.round(sampled.lowConfFrac * 100) + '% uncertain cells) — holding still…');
        continue;
      }
      const wire = sampled.bytes.slice(0, sampled.strip.frameLen);
      const h = quickHash(wire);
      if (recvState.lastHashByLane[lane] === h) continue;
      recvState.lastHashByLane[lane] = h;
      const r = recvState.core.feed(wire, sampled.strip.nsym);
      if (r.status === 'bad') {
        setRecvStatus('Frame rejected (' + r.reason + ') — align corners carefully and hold steady.');
        if (bypass && ++recvState.bypassFails >= 5) {
          // Cached header params no longer match (sender settings changed).
          recvState.knownParams = null;
          recvState.bypassFails = 0;
        }
      } else if (r.status === 'frame' || r.status === 'complete') {
        recvState.bypassFails = 0;
        setRecvStatus('Receiving… ' + Math.round(recvState.core.progress() * 100) + '% of blocks solved');
        // Smooth calibration refs over time (per session) to average out
        // sensor noise/banding when classifying subsequent frames.
        if (lane === 0 && sampled.refs) {
          if (recvState.smoothSession !== recvState.core.sessionId) {
            recvState.smoothRefs = null;
            recvState.smoothSession = recvState.core.sessionId;
          }
          recvState.smoothRefs = recvState.smoothRefs
            ? recvState.smoothRefs.map((ref, i) => ref.map((v, c) => v * 0.65 + sampled.refs[i][c] * 0.35))
            : sampled.refs.map((ref) => [...ref]);
        }
      }
      if (recvState.core.completed) break;
    }
    // Locked alignment stopped working: release so auto-detect can re-acquire.
    if (recvState.locked && recvState.stripFails >= 25) {
      recvState.locked = false;
      recvState.detHistory = [];
      recvState.stripFails = 0;
    }
    // Header unreadable repeatedly: alignment is likely off by a few px.
    const now = Date.now();
    if (!recvState.core.completed &&
        (recvState.wantRefine || (!anyOk && recvState.stripFails >= 3 && now - recvState.lastRefineAt > 1500))) {
      recvState.wantRefine = false;
      recvState.lastRefineAt = now;
      recvState.stripFails = 0;
      const improved = refineAlignment(img, pw, ph, lanes);
      setRecvStatus(improved
        ? 'Alignment auto-refined — looking for frames…'
        : 'Alignment search found no better corners. Drag the 4 handles exactly onto the white screen border, brighten the sender screen, and try the Small grid.');
    } else if (!anyOk && recvState.tick % 10 === 0) {
      setRecvStatus('Waiting for a decodable header (headers ok: ' + recvState.headerOk +
        ', accepted: ' + recvState.core.accepted + ')… fill the frame, bright and steady; XS/Small grid is most forgiving.');
    }
    updateRecvStats();
  }

  async function onReceiveComplete(blob, meta, core) {
    recvState.pendingBlob = blob;
    recvState.pendingMeta = meta;
    setRecvStatus('All blocks received — verifying…');
    await openReceived(blob, meta);
  }

  async function openReceived(blob, meta) {
    try {
      const opened = await P.openBlob(blob, meta.flags);
      recvState.received = opened;
      renderReceived(opened, meta, coreUnusedDuration());
      setRecvStatus('Transfer complete.');
    } catch (e) {
      setRecvStatus('Received data could not be opened: ' + e.message);
    }
  }
  function coreUnusedDuration() {
    const core = recvState.core;
    return core.firstAt ? (Date.now() - core.firstAt) : 0;
  }

  function renderReceived(opened, meta, durationMs) {
    const ul = $('recvFileList');
    ul.innerHTML = '';
    let allOk = true;
    opened.files.forEach((f) => {
      if (!f.shaOk) allOk = false;
      const li = document.createElement('li');
      const dl = document.createElement('button');
      dl.className = 'btn secondary';
      dl.type = 'button';
      dl.textContent = 'Save';
      dl.addEventListener('click', () => downloadFile(f));
      li.innerHTML = '<span class="fname"></span><span class="meta"></span>' +
        '<span class="' + (f.shaOk ? 'badge-ok' : 'badge-bad') + '">' + (f.shaOk ? '✓ SHA-256' : '✗ HASH MISMATCH') + '</span>';
      li.querySelector('.fname').textContent = sanitizeName(f.name);
      li.querySelector('.meta').textContent = fmtBytes(f.data.length);
      li.appendChild(dl);
      ul.appendChild(li);
    });
    $('downloadAllBtn').hidden = opened.files.length === 0;
    $('saveFolderBtn').hidden = !opened.files.length;
    $('recvVerifyLine').textContent =
      opened.files.length + ' file(s) · ' +
      (allOk ? 'all SHA-256 hashes verified' : 'WARNING: some hashes mismatch') +
      (durationMs ? ' · ' + (durationMs / 1000).toFixed(1) + 's reception' : '');
    // Text preview
    const isText = opened.manifest.kind === 'text' ||
      (opened.files.length === 1 && /^text\//.test(opened.files[0].type || ''));
    if (isText && opened.files.length) {
      $('recvText').value = new TextDecoder().decode(opened.files[0].data);
      $('recvTextBox').hidden = false;
    } else {
      $('recvTextBox').hidden = true;
    }
    addHistory({
      direction: 'received',
      kind: opened.manifest.kind || 'files',
      name: opened.files.length ? opened.files[0].name : '(transfer)',
      size: opened.files.reduce((a, f) => a + f.data.length, 0),
      frames: recvState.core.accepted,
      note: allOk ? 'verified' : 'HASH MISMATCH',
    });
  }

  function downloadFile(f) {
    const url = URL.createObjectURL(new Blob([f.data], { type: f.type || 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = sanitizeName(f.name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  $('downloadAllBtn').addEventListener('click', async () => {
    if (!recvState.received) return;
    for (const f of recvState.received.files) {
      downloadFile(f);
      await new Promise((r) => setTimeout(r, 350));
    }
  });
  $('saveFolderBtn').addEventListener('click', async () => {
    if (!recvState.received) return;
    if (!window.showDirectoryPicker) {
      alert('Folder saving is not supported in this browser — use “Download all”.');
      return;
    }
    try {
      const dir = await window.showDirectoryPicker();
      for (const f of recvState.received.files) {
        const name = sanitizeName(f.name);
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(new Blob([f.data], { type: f.type || 'application/octet-stream' }));
        await writable.close();
      }
      setRecvStatus('Saved to chosen folder.');
    } catch (e) {
      if (e.name !== 'AbortError') setRecvStatus('Folder save failed: ' + e.message);
    }
  });
  $('copyRecvTextBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('recvText').value);
      setRecvStatus('Text copied to clipboard.');
    } catch (e) { setRecvStatus('Copy failed: ' + e.message); }
  });

  // ---------------- simulator ----------------
  const simState = {
    timer: null, core: null, encoder: null, session: null, profile: null,
    lanes: 1, nsym: 24, seqBase: 0, fed: 0, decoded: 0, startedAt: 0,
  };
  $('simFps').addEventListener('input', (e) => { $('simFpsOut').textContent = e.target.value; });
  $('simNoise').addEventListener('input', (e) => { $('simNoiseOut').textContent = e.target.value; });
  $('simBright').addEventListener('input', (e) => { $('simBrightOut').textContent = (e.target.value / 100).toFixed(2); });

  function combineLaneImages(images) {
    const w = images.reduce((a, im) => a + im.width, 0);
    const h = Math.max.apply(null, images.map((i) => i.height));
    const out = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    let ox = 0;
    for (const im of images) {
      for (let y = 0; y < im.height; y++) {
        out.data.set(im.data.subarray(y * im.width * 4, (y + 1) * im.width * 4), (y * w + ox) * 4);
      }
      ox += im.width;
    }
    return out;
  }

  async function runSimulator() {
    stopSimulator();
    const profile = M.PROFILES[$('simProfile').value];
    const lanes = parseInt($('simLanes').value, 10);
    const fps = parseInt($('simFps').value, 10);
    const nsym = 24;
    const cap = M.capacityBytes(profile);
    const blockSize = P.framePayloadCapacity(cap, nsym);
    const text = $('simText').value || 'GlazingData simulation payload. '.repeat(4);
    const built = await buildSession(
      [{ name: 'message.txt', type: 'text/plain', size: te.encode(text).length, data: te.encode(text) }],
      { compress: true, kind: 'text', blockSize });
    simState.encoder = built.encoder;
    simState.session = built.session;
    simState.profile = profile;
    simState.lanes = lanes;
    simState.nsym = nsym;
    simState.seqBase = 0;
    simState.fed = 0;
    simState.decoded = 0;
    simState.startedAt = Date.now();
    simState.core = new ReceiverCore(async (blob, meta) => {
      const opened = await P.openBlob(blob, meta.flags);
      $('simOutText').value = opened.files.length ? new TextDecoder().decode(opened.files[0].data) : '';
      const sec = Math.max(0.1, (Date.now() - simState.startedAt) / 1000);
      $('simStatus').textContent =
        'Loopback complete in ' + sec.toFixed(1) + 's — ' + simState.fed + ' frames fed, ' +
        simState.decoded + ' decoded (' + Math.round(simState.decoded / Math.max(1, simState.fed) * 100) + '%)' +
        (opened.files[0] && opened.files[0].shaOk ? ' · SHA-256 verified' : '');
      $('simProgressBar').style.width = '100%';
      stopSimulator(false);
    });
    $('simStatus').textContent = 'Simulating camera at ' + fps + ' fps…';
    $('simOutText').value = '';
    $('simProgressBar').style.width = '0%';
    $('runSimBtn').hidden = true;
    $('stopSimBtn').hidden = false;

    const camW = 440, camH = 330;
    const quad = [[36, 26], [404, 40], [392, 304], [48, 316]];
    const simCanvas = $('simCanvas');
    simCanvas.width = camW; simCanvas.height = camH;
    const sctx = simCanvas.getContext('2d');

    const tick = () => {
      if (!simState.core || simState.core.completed) return;
      const maxSeq = simState.session.K * 6 + 600;
      if (simState.seqBase > maxSeq) {
        $('simStatus').textContent = 'Failed to decode — try lower noise / bigger grid.';
        stopSimulator(false);
        return;
      }
      const laneImgs = [];
      const wires = [];
      for (let lane = 0; lane < lanes; lane++) {
        const seq = simState.seqBase + lane;
        const fr = simState.encoder.encodeFrame(seq);
        const wire = P.packFrame(simState.session, seq, fr.payload, nsym);
        wires.push(wire);
        const strip = P.stripEncode({ gridW: profile.gridW, gridH: profile.gridH, nsym, frameLen: wire.length, mode: 0 });
        laneImgs.push(M.rasterizeLane(440, 330, wire, profile, strip));
      }
      const src = lanes === 1 ? laneImgs[0] : combineLaneImages(laneImgs);
      const noise = parseInt($('simNoise').value, 10);
      const bright = parseInt($('simBright').value, 10) / 100;
      const cam = Hg.simulateCamera(src, quad, camW, camH, {
        noise, brightness: bright, seed: (simState.seqBase * 7919 + 13) >>> 0,
      });
      // Draw simulated camera view.
      const imgData = new ImageData(new Uint8ClampedArray(cam.data), camW, camH);
      sctx.putImageData(imgData, 0, 0);
      simState.fed += lanes;
      for (let lane = 0; lane < lanes; lane++) {
        const laneQuad = Hg.splitQuad(quad, lanes, lane);
        const sampled = M.sampleLane(cam, laneQuad);
        if (!sampled.ok) continue;
        simState.decoded++;
        simState.core.feed(sampled.bytes.slice(0, sampled.strip.frameLen), sampled.strip.nsym);
        if (simState.core.completed) break;
      }
      simState.seqBase += lanes;
      $('simStatFrames').textContent = String(simState.fed);
      $('simStatOk').textContent = String(simState.decoded);
      const sec = Math.max(0.1, (Date.now() - simState.startedAt) / 1000);
      $('simStatRate').textContent = fmtRate(simState.core.wireBytes / sec);
      $('simProgressBar').style.width = (simState.core.progress() * 100).toFixed(1) + '%';
      if (!simState.core.completed) {
        $('simStatus').textContent = 'Simulating… ' + Math.round(simState.core.progress() * 100) + '% decoded';
      }
    };
    simState.timer = setInterval(tick, 1000 / fps);
    tick();
  }
  function stopSimulator(resetButton = true) {
    if (simState.timer) clearInterval(simState.timer);
    simState.timer = null;
    $('runSimBtn').hidden = false;
    $('stopSimBtn').hidden = true;
    if (resetButton) $('simStatus').textContent = 'Stopped.';
  }
  $('runSimBtn').addEventListener('click', runSimulator);
  $('stopSimBtn').addEventListener('click', () => stopSimulator(true));

  // ---------------- init ----------------
  renderSendList();
  renderPresets();
  renderHistory();
  updateRecvStats();
  drawOverlay();
  window.addEventListener('resize', layoutCamwrap);
  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    navigator.mediaDevices.enumerateDevices().then(listCameras).catch(() => {});
  }
})();
