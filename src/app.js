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
      h ^= bytes[i];
      h = Math.imul(h, 16777619) >>> 0;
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

  function setSegmented(id, value) {
    const el = $(id);
    let target = null;
    el.querySelectorAll('button').forEach((b) => {
      const hit = b.dataset.value === value;
      b.classList.toggle('active', hit);
      if (hit) target = b;
    });
    if (target) target.click();
  }

  const getSendMode = segmented('sendModeSeg', (v) => {
    $('matrixControls').style.display = v === 'color' ? '' : 'none';
    $('qrControls').style.display = v === 'qr' ? '' : 'none';
    updateEstRate();
  });

  const getRecvMode = segmented('recvModeSeg', (v) => {
    recvState.detectedTransport = null;
    recvState.autoMisses = 0;
    recvState.lastFinderQuad = null;
    recvState.qrBoxes = [];
    if (v === 'color') setEngineBadge('Matrix v2 · Waiting', false);
    else if (v === 'qr') setEngineBadge((recvState.barcodeDetector ? 'QR Hardware' : 'QR Worker') + ' · Waiting', false);
    else setEngineBadge('Auto · Waiting', false);
  });

  // ---------------- quick presets ----------------
  const QUICK_PRESETS = {
    'reliable-qr': { mode: 'qr', qrTiles: '1', qrSize: '140', fps: '10' },
    'fast-qr2': { mode: 'qr', qrTiles: '2', qrSize: '220', fps: '12' },
    'matrix-4c': { mode: 'color', profile: '1', mod: '1', ecc: '1', fps: '12' },
    'matrix-8c': { mode: 'color', profile: '2', mod: '2', ecc: '1', fps: '18' },
    'matrix-max': { mode: 'color', profile: '3', mod: '2', ecc: '0', fps: '24' },
  };
  document.querySelectorAll('#quickPresets .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const p = QUICK_PRESETS[chip.dataset.preset];
      if (!p) return;
      document.querySelectorAll('#quickPresets .chip').forEach((c) => c.classList.toggle('active', c === chip));
      setSegmented('sendModeSeg', p.mode);
      if (p.mode === 'color') {
        $('gridProfile').value = p.profile;
        $('sendModulation').value = p.mod;
        $('sendEcc').value = p.ecc;
      } else {
        $('qrTiles').value = p.qrTiles;
        $('qrSize').value = p.qrSize;
      }
      $('sendFps').value = p.fps;
      updateEstRate();
    });
  });

  function updateEstRate() {
    const mode = getSendMode();
    const fps = parseInt($('sendFps').value, 10) || 12;
    if (mode === 'color') {
      const profileIdx = parseInt($('gridProfile').value, 10);
      const modMode = parseInt($('sendModulation').value, 10);
      const eccIdx = parseInt($('sendEcc').value, 10);
      const fp = M.frameParams(profileIdx, modMode, eccIdx);
      $('sendEstRate').textContent = fmtRate(fp.blockSize * fps) + ' (' + fp.blockSize + ' B/frame)';
    } else {
      const tiles = parseInt($('qrTiles').value, 10) || 1;
      const cap = parseInt($('qrSize').value, 10) || 220;
      const block = P.framePayloadCapacity(cap, 0);
      $('sendEstRate').textContent = fmtRate(block * tiles * fps) + ' (' + block + ' B × ' + tiles + ')';
    }
  }
  ['gridProfile', 'sendModulation', 'sendEcc', 'qrTiles', 'qrSize', 'sendFps'].forEach((id) => {
    $(id).addEventListener('change', () => {
      document.querySelectorAll('#quickPresets .chip').forEach((c) => c.classList.remove('active'));
      updateEstRate();
    });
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
        saveHistory(loadHistory().filter((x) => x.id !== e.id));
        renderHistory();
      });
      list.appendChild(li);
    }
  }
  $('favOnly').addEventListener('change', renderHistory);
  $('clearHistoryBtn').addEventListener('click', () => { saveHistory([]); renderHistory(); });

  // ---------------- saved profiles ----------------
  const PRESET_KEY = 'glazingdata.presets.v2';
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
    const name = prompt('Name this saved profile:');
    if (!name) return;
    const presets = loadPresets();
    presets[name] = {
      mode: getSendMode(),
      profile: $('gridProfile').value,
      modulation: $('sendModulation').value,
      ecc: $('sendEcc').value,
      qrTiles: $('qrTiles').value,
      qrSize: $('qrSize').value,
      fps: $('sendFps').value,
    };
    localStorage.setItem(PRESET_KEY, JSON.stringify(presets));
    renderPresets();
    $('presetSelect').value = name;
  });
  $('presetSelect').addEventListener('change', () => {
    const p = loadPresets()[$('presetSelect').value];
    if (!p) return;
    setSegmented('sendModeSeg', p.mode || 'color');
    if (p.profile != null) $('gridProfile').value = p.profile;
    if (p.modulation != null) $('sendModulation').value = p.modulation;
    if (p.ecc != null) $('sendEcc').value = p.ecc;
    if (p.qrTiles != null) $('qrTiles').value = p.qrTiles;
    if (p.qrSize != null) $('qrSize').value = p.qrSize;
    if (p.fps != null) $('sendFps').value = p.fps;
    updateEstRate();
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
    feed(wire, nsym, byteConfidence) {
      const un = P.unpackFrame(wire, nsym, byteConfidence);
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
  let sendFiles = [];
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

  function replaceExt(name, ext) {
    const slash = name.lastIndexOf('/');
    const dot = name.lastIndexOf('.');
    return (dot > slash ? name.slice(0, dot) : name) + '.' + ext;
  }

  async function transcodeImage(entry) {
    const f = entry.file;
    if (!f || !/^image\//.test(f.type || '')) return null;
    if (f.type === 'image/gif' || f.type === 'image/svg+xml') return null;
    if (f.type === 'image/avif' && f.size < 300 * 1024) return null;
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
    const doAvif = $('autoAvif').checked;
    for (const f of fileList) {
      const entry = { name: f.webkitRelativePath || f.name, type: f.type || 'application/octet-stream', size: f.size, file: f };
      sendFiles.push(entry);
      if (doAvif && /^image\//.test(f.type || '') && f.type !== 'image/gif' && f.type !== 'image/svg+xml') {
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
      'Hello from GlazingData v2! This message crossed the room as light.\n' +
      '4-corner fiducial finders, Golay headers, per-row B/W pilots, and OFG fountain coding keep it fast and rock-solid.';
    renderSendList();
    $('textMessage').focus();
  });

  const sendState = {
    running: false, paused: false, statsTimer: null,
    session: null, encoder: null, profile: null, profileIdx: 1, modMode: 1, eccIdx: 1, nsym: 28, lanes: 1,
    mode: 'color', fps: 12, loop: true, seqBase: 0, ticks: 0,
    wireBytesTotal: 0, startedAt: 0, wakeLock: null, targetSeq: Infinity,
    rafId: null, nextAt: 0, qrCache: null,
  };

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
    const filesData = fileEntries.map((f) => ({ name: f.name, type: f.type, data: f.data }));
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

  function qrGridDims(tiles) {
    if (tiles === 4) return { cols: 2, rows: 2 };
    if (tiles === 2) return { cols: 2, rows: 1 };
    return { cols: 1, rows: 1 };
  }

  function applyStageAspect() {
    const stage = $('sendStage');
    let aspect;
    if (sendState.session && sendState.running) {
      if (sendState.mode === 'color') {
        aspect = M.frameAspect(sendState.profile);
      } else {
        const gd = qrGridDims(sendState.lanes);
        aspect = gd.cols / gd.rows;
      }
    } else if (getSendMode() === 'color') {
      const p = M.PROFILE_LIST[parseInt($('gridProfile').value, 10)] || M.PROFILE_LIST[1];
      aspect = M.frameAspect(p);
    } else {
      const gd = qrGridDims(parseInt($('qrTiles').value, 10) || 1);
      aspect = gd.cols / gd.rows;
    }
    stage.style.aspectRatio = aspect.toFixed(4);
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
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    const aspect = M.frameAspect(sendState.profile);
    let drawW = W, drawH = H;
    if (W / H > aspect) drawW = H * aspect;
    else drawH = W / aspect;
    const ox0 = (W - drawW) / 2, oy0 = (H - drawH) / 2;

    const seq = sendState.seqBase;
    const fr = sendState.encoder.encodeFrame(seq);
    const wire = P.packFrame(sendState.session, seq, fr.payload, sendState.nsym);
    M.renderFrameCtx(ctx, ox0, oy0, drawW, drawH, wire, sendState.profileIdx, sendState.modMode, sendState.eccIdx);

    sendState.wireBytesTotal += wire.length;
    sendState.seqBase += 1;
    sendState.ticks++;
  }

  function drawQrTick() {
    const canvas = $('sendCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);

    const gd = qrGridDims(sendState.lanes);
    const slotW = W / gd.cols;
    const slotH = H / gd.rows;
    const tile = Math.min(slotW, slotH);
    const qrSpan = tile * 0.84;

    if (!sendState.qrCache) sendState.qrCache = document.createElement('canvas');
    const qc = sendState.qrCache;
    let tickWire = 0;

    for (let lane = 0; lane < sendState.lanes; lane++) {
      const seq = sendState.seqBase + lane;
      const fr = sendState.encoder.encodeFrame(seq);
      const wire = P.packFrame(sendState.session, seq, fr.payload, 0);
      tickWire += wire.length;
      const qrStr = P.qrEncodeFrame(wire);
      const qr = qrcode(0, 'L');
      qr.addData(qrStr, 'Alphanumeric');
      qr.make();
      const count = qr.getModuleCount();

      if (qc.width !== count || qc.height !== count) {
        qc.width = count;
        qc.height = count;
      }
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

      const gx = lane % gd.cols;
      const gy = Math.floor(lane / gd.cols);
      const ox = gx * slotW + (slotW - qrSpan) / 2;
      const oy = gy * slotH + (slotH - qrSpan) / 2;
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
      pauseSender();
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
    $('statSeq').textContent = sendState.seqBase + ' / ~' + Math.round(K * 1.15);
    $('sendProgressBar').style.width = Math.min(100, (sendState.seqBase / (K * 1.15)) * 100) + '%';
  }

  function pauseSender() {
    sendState.paused = true;
    $('pauseSendBtn').textContent = 'Resume';
    stopSenderClock();
  }
  function resumeSender() {
    if (!sendState.session) return;
    sendState.paused = false;
    $('pauseSendBtn').textContent = 'Pause';
    if (sendState.wakeLock === null) requestWakeLock(sendState);
    startSenderClock();
    sendTick();
  }

  async function requestWakeLock(holder) {
    try {
      if ('wakeLock' in navigator) {
        holder.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* unsupported or denied */ }
  }
  function releaseWakeLock(holder) {
    try { if (holder.wakeLock && holder.wakeLock.release) holder.wakeLock.release(); } catch (e) {}
    holder.wakeLock = null;
  }

  function stopSender() {
    sendState.running = false;
    sendState.paused = false;
    stopSenderClock();
    if (sendState.statsTimer) clearInterval(sendState.statsTimer);
    sendState.statsTimer = null;
    releaseWakeLock(sendState);
    $('sendStageWrap').hidden = true;
    $('startSendBtn').disabled = false;
  }

  $('startSendBtn').addEventListener('click', async () => {
    const text = $('textMessage').value;
    const entries = [];
    for (const f of sendFiles) {
      const data = f.data ? f.data : new Uint8Array(await f.file.arrayBuffer());
      entries.push({ name: f.name, type: f.type, size: data.length, data });
    }
    let kind = 'files';
    if (text.trim()) {
      const tb = te.encode(text);
      entries.push({ name: 'message.txt', type: 'text/plain', size: tb.length, data: tb });
      if (sendFiles.length === 0) kind = 'text';
    }
    if (!entries.length) { alert('Choose at least one file or type a text message.'); return; }

    const mode = getSendMode();
    const fps = parseInt($('sendFps').value, 10) || 12;
    let profileIdx = 1, modMode = 1, eccIdx = 1, nsym = 0, lanes = 1, profile = M.PROFILE_LIST[1], blockSize = 0;

    if (mode === 'color') {
      profileIdx = parseInt($('gridProfile').value, 10);
      modMode = parseInt($('sendModulation').value, 10);
      eccIdx = parseInt($('sendEcc').value, 10);
      const fp = M.frameParams(profileIdx, modMode, eccIdx);
      profile = fp.profile;
      nsym = fp.nsym;
      blockSize = fp.blockSize;
      lanes = 1;
    } else {
      lanes = parseInt($('qrTiles').value, 10) || 1;
      const cap = parseInt($('qrSize').value, 10) || 220;
      nsym = 0;
      blockSize = P.framePayloadCapacity(cap, 0);
      if (typeof qrcode === 'undefined') {
        alert('QR encoder library failed to load. Check your connection or use Matrix v2.');
        return;
      }
    }
    if (blockSize <= 0) { alert('Frame too small for this error correction level.'); return; }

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
      profile, profileIdx, modMode, eccIdx, nsym, lanes, mode, fps,
      loop: $('sendLoop').checked,
      seqBase: 0, ticks: 0, wireBytesTotal: 0, startedAt: Date.now(),
      targetSeq: built.session.K + Math.ceil(built.session.K * 0.25) + 15,
    });
    $('sendStageWrap').hidden = false;
    $('sendStageWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const modeLabel = mode === 'color'
      ? ('Matrix v2 · ' + M.MODES[modMode].name + ' ' + profile.id)
      : ('Turbo QR · ' + lanes + ' tile' + (lanes > 1 ? 's' : ''));
    $('sendStageTitle').textContent =
      modeLabel + ' · ' + entries.map((e) => e.name.split('/').pop()).slice(0, 3).join(', ') +
      (entries.length > 3 ? ' +' + (entries.length - 3) + ' more' : '');
    $('sendSessionLine').textContent =
      'Session ' + built.session.sessionId.toString(16).padStart(4, '0') +
      ' · ' + fmtBytes(entries.reduce((a, e) => a + e.size, 0)) +
      ' · ' + built.session.K + ' blocks · ' + blockSize + ' B/frame · ' + fps + ' fps' +
      (built.session.flags & P.FLAG_COMPRESSED ? ' · gzip' : '');
    applyStageAspect();
    sizeSendCanvas();
    requestWakeLock(sendState);
    startSenderClock();
    sendTick();
    if (sendState.statsTimer) clearInterval(sendState.statsTimer);
    sendState.statsTimer = setInterval(updateSendStats, 250);
    updateSendStats();
    addHistory({
      direction: 'sent', kind, name: entries[0].name,
      size: entries.reduce((a, e) => a + e.size, 0),
      note: modeLabel,
    });
  });

  $('pauseSendBtn').addEventListener('click', () => {
    if (sendState.paused) resumeSender(); else pauseSender();
  });
  $('stopSendBtn').addEventListener('click', stopSender);
  $('fullscreenBtn').addEventListener('click', () => {
    const el = $('sendStage');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
  });
  document.addEventListener('fullscreenchange', () => { if (sendState.session) sizeSendCanvas(); });
  window.addEventListener('resize', () => { if (sendState.session && sendState.running) sizeSendCanvas(); });

  // ---------------- camera receiver (hands-free auto-tracking) ----------------
  const recvState = {
    core: null, stream: null, track: null, running: false, busy: false,
    useVfc: false, vfcId: null, rafId: null, wakeLock: null,
    processCanvas: document.createElement('canvas'),
    barcodeDetector: null, qrWorker: null, qrWorkerBusy: false, qrWorkerSeq: 0,
    lastFinderQuad: null, lastFinderOk: false, lastRot: 0,
    smoothCalRefs: null, smoothMode: -1, smoothSession: null,
    detectedTransport: null, autoMisses: 0,
    recentMatrixHash: 0, recentQrHashes: [],
    qrBoxes: [],
    fpsCount: 0, fpsWindowAt: 0, camFps: 0,
    framesAttempted: 0, framesDecoded: 0,
    pendingBlob: null, pendingMeta: null, received: null,
  };
  recvState.core = new ReceiverCore(onReceiveComplete);

  function setRecvStatus(msg) { $('recvStatus').textContent = msg; }
  function setEngineBadge(text, locked) {
    const el = $('recvEngineBadge');
    el.textContent = text;
    el.classList.toggle('locked', !!locked);
  }

  function rememberQrHash(h) {
    if (recvState.recentQrHashes.includes(h)) return false;
    recvState.recentQrHashes.push(h);
    if (recvState.recentQrHashes.length > 16) recvState.recentQrHashes.shift();
    return true;
  }

  async function initQrEngine() {
    if (typeof BarcodeDetector !== 'undefined') {
      try {
        const fmts = await BarcodeDetector.getSupportedFormats();
        if (fmts && fmts.includes('qr_code')) {
          recvState.barcodeDetector = new BarcodeDetector({ formats: ['qr_code'] });
          return;
        }
      } catch (e) { /* fall back to worker */ }
    }
    if (!recvState.qrWorker && typeof Worker !== 'undefined') {
      try {
        const w = new Worker('src/qr-worker.js?v=2');
        w.onmessage = (ev) => {
          recvState.qrWorkerBusy = false;
          handleQrTexts(ev.data && ev.data.texts ? ev.data.texts : [], 'QR Worker');
        };
        w.onerror = () => {
          recvState.qrWorkerBusy = false;
          try { w.terminate(); } catch (e) {}
          recvState.qrWorker = null;
        };
        recvState.qrWorker = w;
      } catch (e) {
        recvState.qrWorker = null;
      }
    }
  }

  function drawBlockMap() {
    const canvas = $('blockMapCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, W, H);
    const dec = recvState.core.decoder;
    if (!dec) return;
    const map = dec.getBlockStatusBitmap();
    const K = map.length;
    if (!K) return;
    const aspect = W / H;
    const cols = Math.max(1, Math.min(K, Math.ceil(Math.sqrt(K * aspect))));
    const rows = Math.max(1, Math.ceil(K / cols));
    const cw = W / cols, ch = H / rows;
    for (let i = 0; i < K; i++) {
      const st = map[i];
      if (st === 2) ctx.fillStyle = '#3fb950';
      else if (st === 1) ctx.fillStyle = '#58a6ff';
      else ctx.fillStyle = '#21262d';
      ctx.fillRect((i % cols) * cw + 0.5, Math.floor(i / cols) * ch + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1));
    }
  }

  function updateRecvStats() {
    const core = recvState.core;
    $('rStatAccepted').textContent = String(core.accepted);
    $('rStatRs').textContent = String(core.rsFixed);
    $('rStatSolved').textContent = core.decoder ? (core.decoder.solvedCount + ' / ' + core.decoder.K) : '—';
    $('recvProgressBar').style.width = (core.progress() * 100).toFixed(1) + '%';
    if (core.firstAt && core.wireBytes > 0) {
      const sec = Math.max(1, (Date.now() - core.firstAt) / 1000);
      $('rStatRate').textContent = fmtRate(core.wireBytes / sec);
    }
    drawBlockMap();
  }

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
    const ow = Math.max(1, Math.round(wrap.width));
    const oh = Math.max(1, Math.round(wrap.height));
    if (overlay.width !== ow) overlay.width = ow;
    if (overlay.height !== oh) overlay.height = oh;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, ow, oh);
    const cr = contentRect();
    const wr = overlay.getBoundingClientRect();
    const ox = cr.x - wr.left, oy = cr.y - wr.top;

    // Matrix 4-corner finder overlay.
    if (recvState.lastFinderQuad && recvState.lastFinderQuad.length === 4) {
      const pw = recvState.processCanvas.width || 1;
      const ph = recvState.processCanvas.height || 1;
      const pts = recvState.lastFinderQuad.map((p) => [ox + (p[0] / pw) * cr.w, oy + (p[1] / ph) * cr.h]);
      const col = recvState.lastFinderOk ? '#3fb950' : '#58a6ff';
      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.beginPath();
      pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.closePath();
      ctx.stroke();
      pts.forEach((p) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(p[0], p[1], 6, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Detected QR bounding boxes (from BarcodeDetector cornerPoints).
    if (recvState.qrBoxes && recvState.qrBoxes.length) {
      ctx.strokeStyle = '#3fb950';
      ctx.lineWidth = 3;
      for (const box of recvState.qrBoxes) {
        if (!box.pts || box.pts.length < 4) continue;
        ctx.beginPath();
        box.pts.forEach((p, i) => {
          const sx = ox + (p.x / box.srcW) * cr.w;
          const sy = oy + (p.y / box.srcH) * cr.h;
          if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        ctx.stroke();
      }
    }
  }

  function setupHwControls(track) {
    recvState.track = track;
    const panel = $('camHwControls');
    const zoomWrap = $('zoomWrap');
    const expWrap = $('exposureWrap');
    zoomWrap.hidden = true;
    expWrap.hidden = true;
    panel.hidden = true;
    if (!track || !track.getCapabilities) return;
    let caps = {};
    try { caps = track.getCapabilities() || {}; } catch (e) { return; }

    if (caps.focusMode && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }

    let any = false;
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const zr = $('zoomRange');
      zr.min = String(caps.zoom.min);
      zr.max = String(Math.min(4, caps.zoom.max));
      zr.step = String(caps.zoom.step || 0.1);
      const cur = (track.getSettings && track.getSettings().zoom) || caps.zoom.min;
      zr.value = String(cur);
      $('zoomOut').textContent = Number(cur).toFixed(1) + '×';
      zoomWrap.hidden = false;
      any = true;
    }
    if (caps.exposureCompensation && caps.exposureCompensation.max > caps.exposureCompensation.min) {
      const er = $('exposureRange');
      er.min = String(caps.exposureCompensation.min);
      er.max = String(caps.exposureCompensation.max);
      er.step = String(caps.exposureCompensation.step || 0.25);
      const cur = (track.getSettings && track.getSettings().exposureCompensation) || 0;
      er.value = String(cur);
      $('exposureOut').textContent = Number(cur).toFixed(1) + ' EV';
      expWrap.hidden = false;
      any = true;
    }
    panel.hidden = !any;
  }

  $('zoomRange').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    $('zoomOut').textContent = val.toFixed(1) + '×';
    if (recvState.track) {
      recvState.track.applyConstraints({ advanced: [{ zoom: val }] }).catch(() => {});
    }
  });
  $('exposureRange').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    $('exposureOut').textContent = val.toFixed(1) + ' EV';
    if (recvState.track) {
      recvState.track.applyConstraints({ advanced: [{ exposureCompensation: val }] }).catch(() => {});
    }
  });
  $('antiGlareBtn').addEventListener('click', () => {
    const er = $('exposureRange');
    const target = Math.max(parseFloat(er.min), Math.min(parseFloat(er.max), -1.0));
    er.value = String(target);
    $('exposureOut').textContent = target.toFixed(1) + ' EV';
    if (recvState.track) {
      recvState.track.applyConstraints({ advanced: [{ exposureCompensation: target }] }).catch(() => {});
    }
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
    } catch (e) { /* permission needed first */ }
  }

  function scheduleNextVideoFrame() {
    if (!recvState.running) return;
    const video = $('camVideo');
    if (video && typeof video.requestVideoFrameCallback === 'function') {
      recvState.useVfc = true;
      recvState.vfcId = video.requestVideoFrameCallback(() => {
        recvState.vfcId = null;
        onVideoFrame();
      });
    } else {
      recvState.useVfc = false;
      recvState.rafId = requestAnimationFrame(() => {
        recvState.rafId = null;
        onVideoFrame();
      });
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecvStatus('Camera API not available in this browser/context. Use HTTPS or localhost.');
      return;
    }
    await initQrEngine();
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
      setupHwControls(stream.getVideoTracks()[0]);
      await requestWakeLock(recvState);
      recvState.running = true;
      recvState.busy = false;
      recvState.fpsCount = 0;
      recvState.fpsWindowAt = performance.now();
      recvState.detectedTransport = null;
      recvState.autoMisses = 0;
      $('startCamBtn').disabled = true;
      $('stopCamBtn').disabled = false;
      setRecvStatus('Camera running — point at the sender screen.');
      scheduleNextVideoFrame();
    } catch (err) {
      setRecvStatus('Camera error: ' + err.message);
    }
  }

  function stopCameraTracks() {
    if (recvState.stream) {
      recvState.stream.getTracks().forEach((t) => t.stop());
      recvState.stream = null;
    }
    recvState.track = null;
  }

  function stopCamera() {
    recvState.running = false;
    const video = $('camVideo');
    if (recvState.vfcId != null && video.cancelVideoFrameCallback) {
      try { video.cancelVideoFrameCallback(recvState.vfcId); } catch (e) {}
      recvState.vfcId = null;
    }
    if (recvState.rafId != null) {
      cancelAnimationFrame(recvState.rafId);
      recvState.rafId = null;
    }
    stopCameraTracks();
    releaseWakeLock(recvState);
    video.srcObject = null;
    $('camHwControls').hidden = true;
    $('startCamBtn').disabled = false;
    $('stopCamBtn').disabled = true;
    recvState.lastFinderQuad = null;
    recvState.lastFinderOk = false;
    recvState.qrBoxes = [];
    drawOverlay();
  }

  $('startCamBtn').addEventListener('click', startCamera);
  $('stopCamBtn').addEventListener('click', stopCamera);
  $('cameraSelect').addEventListener('change', () => { if (recvState.stream) startCamera(); });
  $('resetRecvBtn').addEventListener('click', () => {
    recvState.core.reset();
    recvState.lastFinderQuad = null;
    recvState.lastFinderOk = false;
    recvState.lastRot = 0;
    recvState.smoothCalRefs = null;
    recvState.smoothMode = -1;
    recvState.smoothSession = null;
    recvState.detectedTransport = null;
    recvState.autoMisses = 0;
    recvState.recentMatrixHash = 0;
    recvState.recentQrHashes = [];
    recvState.qrBoxes = [];
    recvState.framesAttempted = 0;
    recvState.framesDecoded = 0;
    recvState.pendingBlob = null;
    recvState.received = null;
    $('recvFileList').innerHTML = '';
    $('recvTextBox').hidden = true;
    $('downloadAllBtn').hidden = true;
    $('saveFolderBtn').hidden = true;
    $('recvVerifyLine').textContent = '';
    setEngineBadge(getRecvMode() === 'auto' ? 'Auto · Waiting' : 'Waiting', false);
    setRecvStatus('Reception reset.');
    updateRecvStats();
  });

  function drawRectified(sampled) {
    const canvas = $('rectPreview');
    const profile = sampled.params.profile;
    const W = profile.gridW, H = profile.gridH;
    const mod = M.MODES[sampled.params.mode];
    const scale = Math.max(2, Math.floor(280 / W));
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx = canvas.getContext('2d');
    let bitPos = 0;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const val = M.readBits(sampled.bytes, bitPos, mod.bpp);
        bitPos += mod.bpp;
        const col = mod.palette[val];
        ctx.fillStyle = 'rgb(' + col[0] + ',' + col[1] + ',' + col[2] + ')';
        ctx.fillRect(c * scale, r * scale, scale, scale);
      }
    }
  }

  function handleQrTexts(texts, label) {
    if (!texts || !texts.length || recvState.core.completed) return false;
    let anyNew = false;
    let anyAccepted = false;
    for (const str of texts) {
      const wire = P.qrDecodeFrame(str);
      if (!wire) continue;
      const h = quickHash(wire);
      if (!rememberQrHash(h)) continue;
      const r = recvState.core.feed(wire, 0);
      if (r.status === 'frame' || r.status === 'complete' || r.status === 'dup') {
        anyAccepted = true;
        if (r.status !== 'dup') anyNew = true;
      }
    }
    if (anyAccepted) {
      recvState.detectedTransport = 'qr';
      recvState.autoMisses = 0;
      recvState.framesDecoded++;
      setEngineBadge(label + ' · ' + recvState.camFps.toFixed(0) + ' fps', true);
      if (!recvState.core.completed && anyNew) {
        setRecvStatus('Receiving ' + label + '… ' + Math.round(recvState.core.progress() * 100) + '%');
      }
      updateRecvStats();
    }
    return anyAccepted;
  }

  async function runBarcodeDetector(video, proc) {
    if (!recvState.barcodeDetector) return false;
    let results = null;
    let srcW = video.videoWidth || proc.width;
    let srcH = video.videoHeight || proc.height;
    try {
      results = await recvState.barcodeDetector.detect(video);
    } catch (e) {
      try {
        srcW = proc.width;
        srcH = proc.height;
        results = await recvState.barcodeDetector.detect(proc);
      } catch (e2) {
        return false;
      }
    }
    if (!results || !results.length) {
      recvState.qrBoxes = [];
      return false;
    }
    const texts = [];
    const boxes = [];
    for (const bc of results) {
      if (bc.rawValue && bc.rawValue.startsWith('GZ')) {
        texts.push(bc.rawValue);
        if (bc.cornerPoints && bc.cornerPoints.length >= 4) {
          boxes.push({ pts: bc.cornerPoints, srcW, srcH });
        }
      }
    }
    recvState.qrBoxes = boxes;
    return handleQrTexts(texts, 'QR Hardware');
  }

  function dispatchQrWorker(img, multiTile) {
    if (!recvState.qrWorker || recvState.qrWorkerBusy) return;
    recvState.qrWorkerBusy = true;
    const copy = img.data.slice();
    recvState.qrWorker.postMessage(
      { id: ++recvState.qrWorkerSeq, width: img.width, height: img.height, buffer: copy.buffer, multiTile },
      [copy.buffer],
    );
  }

  function runInlineJsQr(img) {
    if (typeof jsQR === 'undefined') return false;
    try {
      const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
      if (res && res.data && res.data.startsWith('GZ')) {
        return handleQrTexts([res.data], 'QR JS');
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  async function onVideoFrame() {
    if (!recvState.running) return;
    if (recvState.busy) { scheduleNextVideoFrame(); return; }
    const video = $('camVideo');
    if (!video || video.readyState < 2 || !video.videoWidth) {
      scheduleNextVideoFrame();
      return;
    }

    recvState.busy = true;
    try {
      const now = performance.now();
      recvState.fpsCount++;
      if (now - recvState.fpsWindowAt >= 1000) {
        recvState.camFps = (recvState.fpsCount * 1000) / (now - recvState.fpsWindowAt);
        recvState.fpsCount = 0;
        recvState.fpsWindowAt = now;
      }

      if (recvState.core.completed) return;

      const userMode = getRecvMode();
      const activeMode = userMode === 'auto' ? (recvState.detectedTransport || 'both') : userMode;

      const vw = video.videoWidth, vh = video.videoHeight;
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      const pw = Math.max(64, Math.round(vw * scale));
      const ph = Math.max(64, Math.round(vh * scale));
      const proc = recvState.processCanvas;
      if (proc.width !== pw || proc.height !== ph) {
        proc.width = pw;
        proc.height = ph;
        recvState.lastFinderQuad = null;
      }

      let img = null;
      const needCanvas = activeMode !== 'qr' || !recvState.barcodeDetector;
      if (needCanvas) {
        const pctx = proc.getContext('2d', { willReadFrequently: true });
        pctx.drawImage(video, 0, 0, pw, ph);
        try { img = pctx.getImageData(0, 0, pw, ph); } catch (e) { return; }
      }

      let gotFrame = false;
      recvState.framesAttempted++;

      // 1. Turbo QR path (native BarcodeDetector first, Worker fallback second).
      if (activeMode === 'qr' || activeMode === 'both') {
        if (recvState.barcodeDetector) {
          gotFrame = await runBarcodeDetector(video, proc);
        } else if (img) {
          if (recvState.qrWorker) {
            dispatchQrWorker(img, activeMode === 'qr');
          } else {
            gotFrame = runInlineJsQr(img);
          }
        }
      } else {
        recvState.qrBoxes = [];
      }

      // 2. Matrix v2 path (4-corner 1:1:3:1:1 finder tracking + Golay + per-row pilots + erasure RS).
      if (!gotFrame && img && (activeMode === 'color' || activeMode === 'both')) {
        const det = Hg.detectFinderQuad(img, recvState.lastFinderQuad);
        recvState.lastFinderQuad = det ? det.quad : null;
        recvState.lastFinderOk = false;

        if (det) {
          const sampled = M.sampleFrame(img, det.quad, {
            lastRot: recvState.lastRot,
            smoothCalRefs: recvState.smoothCalRefs,
            smoothMode: recvState.smoothMode,
          });
          if (sampled.ok) {
            recvState.lastFinderOk = true;
            recvState.lastRot = sampled.rot;
            drawRectified(sampled);
            const p = sampled.params;
            const badge = 'Matrix ' + M.MODES[p.mode].name + ' ' + p.profile.id +
              ' · ' + recvState.camFps.toFixed(0) + ' fps';
            const wire = sampled.bytes.slice(0, p.frameLen);
            const h = quickHash(wire);
            if (h !== recvState.recentMatrixHash) {
              const r = recvState.core.feed(wire, p.nsym, sampled.byteConf);
              if (r.status === 'frame' || r.status === 'complete' || r.status === 'dup') {
                recvState.recentMatrixHash = h;
                recvState.detectedTransport = 'color';
                recvState.autoMisses = 0;
                recvState.framesDecoded++;
                gotFrame = true;
                setEngineBadge(badge, true);
                if (recvState.smoothSession !== recvState.core.sessionId || recvState.smoothMode !== p.mode) {
                  recvState.smoothCalRefs = sampled.calNormRefs.map((ref) => [...ref]);
                  recvState.smoothMode = p.mode;
                  recvState.smoothSession = recvState.core.sessionId;
                } else {
                  recvState.smoothCalRefs = recvState.smoothCalRefs.map((ref, k) => [
                    ref[0] * 0.65 + sampled.calNormRefs[k][0] * 0.35,
                    ref[1] * 0.65 + sampled.calNormRefs[k][1] * 0.35,
                    ref[2] * 0.65 + sampled.calNormRefs[k][2] * 0.35,
                  ]);
                }
                if (!recvState.core.completed) {
                  const pct = Math.round(recvState.core.progress() * 100);
                  const decPct = Math.round((recvState.framesDecoded / Math.max(1, recvState.framesAttempted)) * 100);
                  setRecvStatus('Receiving ' + M.MODES[p.mode].name + ' ' + p.profile.id +
                    '… ' + pct + '% solved · ' + decPct + '% frame hit rate');
                }
              } else {
                setEngineBadge(badge + ' (RS miss)', false);
                setRecvStatus('Found grid (' + M.MODES[p.mode].name + ' ' + p.profile.id +
                  '), waiting for clean frame (' + r.reason + ')…');
              }
            } else {
              gotFrame = true;
              recvState.autoMisses = 0;
              setEngineBadge(badge, true);
            }
          } else {
            setEngineBadge('Finder locked · reading header…', false);
          }
        } else if (activeMode === 'color' && recvState.framesAttempted % 12 === 0) {
          setEngineBadge('Matrix v2 · Scanning', false);
          setRecvStatus('Scanning for 4 corner finders… fill the camera frame with the sender screen.');
        }
      } else if (activeMode === 'qr') {
        recvState.lastFinderQuad = null;
        recvState.lastFinderOk = false;
      }

      if (userMode === 'auto' && recvState.detectedTransport) {
        if (!gotFrame) {
          recvState.autoMisses++;
          if (recvState.autoMisses >= 40) {
            recvState.detectedTransport = null;
            recvState.autoMisses = 0;
            recvState.lastFinderQuad = null;
            setEngineBadge('Auto · Searching', false);
          }
        }
      }

      drawOverlay();
      updateRecvStats();
    } finally {
      recvState.busy = false;
      scheduleNextVideoFrame();
    }
  }

  async function onReceiveComplete(blob, meta) {
    recvState.pendingBlob = blob;
    recvState.pendingMeta = meta;
    setRecvStatus('All blocks received — verifying SHA-256…');
    await openReceived(blob, meta);
  }

  async function openReceived(blob, meta) {
    try {
      const opened = await P.openBlob(blob, meta.flags);
      recvState.received = opened;
      const dur = recvState.core.firstAt ? (Date.now() - recvState.core.firstAt) : 0;
      renderReceived(opened, dur);
      setRecvStatus('Transfer complete!');
    } catch (e) {
      setRecvStatus('Received data could not be opened: ' + e.message);
    }
  }

  function renderReceived(opened, durationMs) {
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
    $('saveFolderBtn').hidden = opened.files.length === 0;
    $('recvVerifyLine').textContent =
      opened.files.length + ' file(s) · ' +
      (allOk ? 'all SHA-256 hashes verified' : 'WARNING: some hashes mismatch') +
      (durationMs ? ' · ' + (durationMs / 1000).toFixed(1) + 's reception' : '');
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

  // ---------------- simulator (Matrix v2 + real detectFinderQuad) ----------------
  const simState = {
    timer: null, core: null, encoder: null, session: null, fp: null,
    seq: 0, fed: 0, decoded: 0, startedAt: 0, lastQuad: null, lastRot: 0,
  };
  $('simFps').addEventListener('input', (e) => { $('simFpsOut').textContent = e.target.value; });
  $('simNoise').addEventListener('input', (e) => { $('simNoiseOut').textContent = e.target.value; });
  $('simBright').addEventListener('input', (e) => { $('simBrightOut').textContent = (e.target.value / 100).toFixed(2); });
  $('simBanding').addEventListener('input', (e) => { $('simBandingOut').textContent = (e.target.value / 100).toFixed(2); });

  async function runSimulator() {
    stopSimulator(false);
    const profileIdx = parseInt($('simProfile').value, 10);
    const modMode = parseInt($('simModulation').value, 10);
    const eccIdx = 1;
    const fp = M.frameParams(profileIdx, modMode, eccIdx);
    const fps = parseInt($('simFps').value, 10);
    const text = $('simText').value || 'GlazingData v2 simulation payload. '.repeat(4);
    const tb = te.encode(text);
    const built = await buildSession(
      [{ name: 'message.txt', type: 'text/plain', size: tb.length, data: tb }],
      { compress: true, kind: 'text', blockSize: fp.blockSize },
    );
    Object.assign(simState, {
      encoder: built.encoder, session: built.session, fp,
      seq: 0, fed: 0, decoded: 0, startedAt: Date.now(),
      lastQuad: null, lastRot: 0,
    });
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

    $('simStatus').textContent = 'Simulating Matrix v2 (' + M.MODES[modMode].name + ' ' + fp.profile.id + ')…';
    $('simOutText').value = '';
    $('simProgressBar').style.width = '0%';
    $('runSimBtn').hidden = true;
    $('stopSimBtn').hidden = false;

    const camW = 640, camH = 480;
    const simCanvas = $('simCanvas');
    simCanvas.width = camW;
    simCanvas.height = camH;
    const sctx = simCanvas.getContext('2d');
    const rot90 = $('simRotate90').checked;
    const m = M.layoutMetrics(fp.profile);
    const srcW = m.totalW * 8;
    const srcH = m.totalH * 8;
    const quad = rot90
      ? [[470, 32], [452, 448], [170, 438], [182, 42]]
      : [[44, 48], [596, 66], [578, 428], [62, 412]];

    const tick = () => {
      if (!simState.core || simState.core.completed) return;
      if (simState.seq > simState.session.K * 6 + 300) {
        $('simStatus').textContent = 'Failed to decode — try lower noise / banding or sturdier modulation.';
        stopSimulator(false);
        return;
      }
      const fr = simState.encoder.encodeFrame(simState.seq);
      const wire = P.packFrame(simState.session, simState.seq, fr.payload, fp.nsym);
      const src = M.rasterizeFrame(srcW, srcH, wire, profileIdx, modMode, eccIdx);
      const cam = Hg.simulateCamera(src, quad, camW, camH, {
        noise: parseInt($('simNoise').value, 10),
        brightness: parseInt($('simBright').value, 10) / 100,
        banding: parseInt($('simBanding').value, 10) / 100,
        glare: 22,
        crosstalk: 0.7,
        seed: (simState.seq * 7919 + 13) >>> 0,
      });

      sctx.putImageData(new ImageData(new Uint8ClampedArray(cam.data), camW, camH), 0, 0);
      simState.fed++;

      // Real auto-detection (no ground-truth corners!).
      const det = Hg.detectFinderQuad(cam, simState.lastQuad);
      simState.lastQuad = det ? det.quad : null;
      if (det) {
        sctx.strokeStyle = '#3fb950';
        sctx.lineWidth = 2.5;
        sctx.beginPath();
        det.quad.forEach((p, i) => { if (i === 0) sctx.moveTo(p[0], p[1]); else sctx.lineTo(p[0], p[1]); });
        sctx.closePath();
        sctx.stroke();

        const sampled = M.sampleFrame(cam, det.quad, { lastRot: simState.lastRot });
        if (sampled.ok) {
          simState.lastRot = sampled.rot;
          const r = simState.core.feed(sampled.bytes.slice(0, sampled.params.frameLen), sampled.params.nsym, sampled.byteConf);
          if (r.status === 'frame' || r.status === 'complete' || r.status === 'dup') {
            simState.decoded++;
          }
        }
      }

      simState.seq++;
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
  updateEstRate();
  updateRecvStats();
  drawOverlay();
  initQrEngine().catch(() => {});
  window.addEventListener('resize', layoutCamwrap);
  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    navigator.mediaDevices.enumerateDevices().then(listCameras).catch(() => {});
  }
})();
