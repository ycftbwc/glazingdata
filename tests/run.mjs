// GlazingData test suite — runs under both Deno and Node >= 20.
// Usage:  deno run --allow-read tests/run.mjs   |   node tests/run.mjs
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => { (0, eval)(readFileSync(join(rootDir, rel), 'utf8')); };
load('src/gf256.js');
load('src/fountain.js');
load('src/protocol.js');
load('src/homography.js');
load('src/matrix.js');

const G = globalThis.Glaze;
const P = G.Protocol, M = G.Matrix, Hg = G.Homography;
let passed = 0;
function ok(cond, name) {
  if (!cond) { console.error('FAIL:', name); process.exit(1); }
  passed++;
  console.log('ok -', name);
}
function eqBytes(a, b) {
  return a && b && a.length === b.length && a.every((v, i) => v === b[i]);
}
// Deterministic pseudo-random bytes (LCG) — incompressible-ish across a range.
function prngBytes(n, seed) {
  let s = (seed >>> 0) || 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 16) & 255;
  }
  return out;
}

// ---------- GF(256) ----------
ok(G.GF256.gfMul(0, 99) === 0, 'gfMul by zero');
ok(G.GF256.gfDiv(G.GF256.gfMul(7, 13), 13) === 7, 'gfMul/gfDiv inverse');
ok(G.GF256.gfMul(200, G.GF256.gfInv(200)) === 1, 'gfInv');

// ---------- Reed-Solomon ----------
{
  const msg = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 255, 0, 17]);
  const enc = G.GF256.rsEncode(msg, 10);
  const clean = G.GF256.rsDecode(enc, 10);
  ok(clean.ok && eqBytes(clean.data, msg), 'RS clean round-trip');
  const corrupt = new Uint8Array(enc);
  corrupt[0] ^= 0xff; corrupt[5] ^= 0x55; corrupt[12] ^= 1;
  const fixed = G.GF256.rsDecode(corrupt, 10);
  ok(fixed.ok && eqBytes(fixed.data, msg), 'RS corrects 3 byte errors (nsym=10)');
  const big = prngBytes(5000, 42);
  const encI = G.GF256.rsEncodeInterleaved(big, 16);
  const corruptI = new Uint8Array(encI);
  for (let i = 0; i < corruptI.length; i += 97) corruptI[i] ^= 0xa5;
  const decI = G.GF256.rsDecodeInterleaved(corruptI, big.length, 16);
  ok(decI.ok && eqBytes(decI.data, big), 'Interleaved RS corrects spread errors (5KB)');
}

// ---------- Fountain (LT) ----------
{
  const data = prngBytes(20000, 7);
  const blockSize = 512;
  const K = Math.ceil(data.length / blockSize);
  const enc = new G.Fountain.FountainEncoder(data, blockSize, 12345);
  const dec = new G.Fountain.FountainDecoder(data.length, blockSize, K, 12345);
  for (let seq = 0; seq < K * 2 && !dec.isComplete(); seq++) {
    if (seq % 11 === 5) continue; // dropped systematic frames
    if (seq >= K && seq % 7 === 3) continue; // dropped LT frames
    dec.addFrame(seq, enc.encodeFrame(seq).payload);
  }
  ok(dec.isComplete() && eqBytes(dec.assemble(), data), 'Fountain decodes with ~25% frame loss (20KB)');
}
{
  // Large-K regression (user report: QR stalls after several KiB): decode a
  // 150KB payload (K=293) with loss must complete quickly and correctly.
  const data = prngBytes(150000, 5);
  const blockSize = 512;
  const K = Math.ceil(data.length / blockSize);
  const enc = new G.Fountain.FountainEncoder(data, blockSize, 777);
  const dec = new G.Fountain.FountainDecoder(data.length, blockSize, K, 777);
  const t0 = Date.now();
  let seq = 0;
  for (; seq < K * 3 && !dec.isComplete(); seq++) {
    if (seq % 9 === 4) continue;
    dec.addFrame(seq, enc.encodeFrame(seq).payload);
  }
  const elapsed = Date.now() - t0;
  ok(dec.isComplete() && eqBytes(dec.assemble(), data),
     'Fountain large-K decode (150KB, K=' + K + ', ' + elapsed + 'ms)');
}

// ---------- Protocol: blob prepare/open (plain, gzip) ----------
{
  const files = [
    { name: 'hello.txt', type: 'text/plain', data: new TextEncoder().encode('hello optical world '.repeat(60)) },
    { name: 'bin.dat', type: 'application/octet-stream', data: prngBytes(3000, 99) },
  ];
  for (const opts of [{}, { compress: true }, { compress: false, kind: 'text' }]) {
    const prep = await P.prepareBlob(files, opts);
    const opened = await P.openBlob(prep.blob, prep.flags);
    ok(opened.files.length === 2 && opened.files.every((f) => f.shaOk) &&
       eqBytes(opened.files[1].data, files[1].data),
       'prepare/open round-trip ' + JSON.stringify(opts));
  }
}

// ---------- Protocol: frames + strip header ----------
{
  const session = { sessionId: 0xdeadbeef, totalLen: 100000, blockSize: 400, K: 250, flags: 2 };
  const payload = prngBytes(400, 5);
  const frame = P.packFrame(session, 42, payload, 16);
  const un = P.unpackFrame(frame, 16);
  ok(un.ok && un.seq === 42 && un.sessionId === 0xdeadbeef && eqBytes(un.payload, payload),
     'frame pack/unpack');
  const corrupt = new Uint8Array(frame);
  for (let i = 3; i < corrupt.length; i += 61) corrupt[i] ^= 0x5a;
  const un2 = P.unpackFrame(corrupt, 16);
  ok(un2.ok && eqBytes(un2.payload, payload), 'frame recovers from scattered corruption');
  const strip = P.stripEncode({ gridW: 48, gridH: 32, nsym: 16, frameLen: frame.length, mode: 0 });
  const sd = P.stripDecode(strip);
  ok(sd && sd.gridW === 48 && sd.frameLen === frame.length && sd.nsym === 16, 'strip header round-trip');
  const bad = new Uint8Array(strip); bad[3] ^= 1;
  ok(P.stripDecode(bad) === null, 'strip header CRC rejects tampering');
}

// ---------- Homography ----------
{
  const quad = [[40, 30], [600, 60], [580, 420], [60, 450]];
  const H = Hg.homographyFromQuad(quad);
  const Hi = Hg.invert3(H);
  const p = Hg.applyH(H, 0.37, 0.62);
  const back = Hg.applyH(Hi, p[0], p[1]);
  ok(Math.abs(back[0] - 0.37) < 1e-9 && Math.abs(back[1] - 0.62) < 1e-9, 'homography inverse round-trip');
}

// ---------- Color matrix identity sampling ----------
{
  const profile = M.PROFILES.M;
  const cap = M.capacityBytes(profile);
  const wire = prngBytes(700, 21).subarray(0, 700);
  const strip = P.stripEncode({ gridW: 48, gridH: 32, nsym: 24, frameLen: 700 });
  const lane = M.rasterizeLane(640, 480, wire, profile, strip);
  const sampled = M.sampleLane(lane, [[0, 0], [639, 0], [639, 479], [0, 479]]);
  ok(sampled.ok && eqBytes(sampled.bytes.subarray(0, 700), wire), 'matrix identity sample round-trip');
}

// ---------- Modulation modes: 4-color (2bpp) and binary (1bpp) ----------
{
  const profile = M.PROFILES.S;
  for (const modeId of [1, 2]) {
    const nsym = 24;
    const cap = M.capacityForMode(profile, modeId);
    const block = P.framePayloadCapacity(cap, nsym);
    const session = { sessionId: 4242, totalLen: 99999, blockSize: block, K: 150, flags: 0 };
    const wire = P.packFrame(session, 3, prngBytes(block, 17), nsym);
    ok(wire.length <= cap, 'mode ' + modeId + ' wire fits capacity (' + wire.length + ' <= ' + cap + ')');
    const strip = P.stripEncode({ gridW: profile.gridW, gridH: profile.gridH, nsym, frameLen: wire.length, mode: modeId });
    const lane = M.rasterizeLane(640, 480, wire, profile, strip, modeId);
    const idSample = M.sampleLane(lane, [[0, 0], [639, 0], [639, 479], [0, 479]]);
    ok(idSample.ok && idSample.strip.mode === modeId &&
       eqBytes(idSample.bytes.subarray(0, wire.length), wire),
       'mode ' + modeId + ' identity round-trip');
    // Warped + dim + banded + noisy camera: binary especially must survive.
    const quad = [[60, 45], [580, 65], [565, 435], [80, 450]];
    const cam = Hg.simulateCamera(lane, quad, 640, 480, {
      noise: 12, brightness: 0.72, banding: 0.25, vignette: 0.3, seed: 8,
    });
    const s = M.sampleLane(cam, quad);
    const un = s.ok && P.unpackFrame(s.bytes.slice(0, s.strip.frameLen), nsym);
    ok(s.ok && un && un.ok, 'mode ' + modeId + ' survives warped noisy/banded camera');
  }
  ok(M.capacityForMode(M.PROFILES.S, 0) === 432 &&
     M.capacityForMode(M.PROFILES.S, 1) === 216 &&
     M.capacityForMode(M.PROFILES.S, 2) === 108,
     'capacityForMode scales 432/216/108 for S grid');
}

// ---------- Simulated camera end-to-end (single lane, multi-block) ----------
async function cameraE2E({ profileId, lanes, payloadSize, noise, brightness, seed }) {
  const profile = M.PROFILES[profileId];
  const nsym = 24;
  const cap = M.capacityBytes(profile);
  const blockSize = P.framePayloadCapacity(cap, nsym);
  const data = prngBytes(payloadSize, seed);
  const files = [{ name: 'payload.bin', type: 'application/octet-stream', data }];
  const prep = await P.prepareBlob(files, { compress: false });
  const session = {
    sessionId: P.randomSessionId(), totalLen: prep.blob.length,
    blockSize, K: Math.ceil(prep.blob.length / blockSize), flags: prep.flags,
  };
  const enc = new G.Fountain.FountainEncoder(prep.blob, blockSize, session.sessionId);
  const dec = new G.Fountain.FountainDecoder(session.totalLen, blockSize, session.K, session.sessionId);

  const camW = 560, camH = 420;
  const quad = [[36, 26], [524, 44], [508, 396], [52, 404]];
  const laneW = 440, laneH = 330;
  let seqBase = 0, fed = 0;
  const maxSeq = session.K * 4 + 400;
  while (!dec.isComplete() && seqBase < maxSeq) {
    const laneImgs = [];
    for (let lane = 0; lane < lanes; lane++) {
      const seq = seqBase + lane;
      const wire = P.packFrame(session, seq, enc.encodeFrame(seq).payload, nsym);
      const strip = P.stripEncode({ gridW: profile.gridW, gridH: profile.gridH, nsym, frameLen: wire.length, mode: 0 });
      laneImgs.push(M.rasterizeLane(laneW, laneH, wire, profile, strip));
    }
    let src = laneImgs[0];
    if (lanes > 1) {
      const w = laneImgs.reduce((a, i) => a + i.width, 0);
      const h = laneH;
      const combined = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      let ox = 0;
      for (const im of laneImgs) {
        for (let y = 0; y < h; y++) {
          combined.data.set(im.data.subarray(y * im.width * 4, (y + 1) * im.width * 4), (y * w + ox) * 4);
        }
        ox += im.width;
      }
      src = combined;
    }
    const cam = Hg.simulateCamera(src, quad, camW, camH, {
      noise, brightness, seed: (seqBase * 2654435761) >>> 0,
    });
    fed++;
    for (let lane = 0; lane < lanes; lane++) {
      const laneQuad = Hg.splitQuad(quad, lanes, lane);
      const sampled = M.sampleLane(cam, laneQuad);
      if (!sampled.ok) continue;
      const un = P.unpackFrame(sampled.bytes.slice(0, sampled.strip.frameLen), sampled.strip.nsym);
      if (un.ok) dec.addFrame(un.seq, un.payload);
      if (dec.isComplete()) break;
    }
    seqBase += lanes;
  }
  const assembled = dec.assemble();
  const openedOK = dec.isComplete() && eqBytes(assembled, prep.blob);
  return { openedOK, K: session.K, fed };
}

{
  const r = await cameraE2E({ profileId: 'M', lanes: 1, payloadSize: 12000, noise: 10, brightness: 0.85, seed: 777 });
  ok(r.openedOK, 'simulated-camera E2E single lane (12KB, K=' + r.K + ', fed=' + r.fed + ' frames)');
}
{
  const r = await cameraE2E({ profileId: 'S', lanes: 2, payloadSize: 4000, noise: 8, brightness: 0.9, seed: 31337 });
  ok(r.openedOK, 'simulated-camera E2E dual lane (4KB, K=' + r.K + ', fed=' + r.fed + ' ticks)');
}
{
  const r = await cameraE2E({ profileId: 'XS', lanes: 1, payloadSize: 2500, noise: 12, brightness: 0.75, seed: 4242 });
  ok(r.openedOK, 'simulated-camera E2E XS grid, noisy+dim (2.5KB, K=' + r.K + ', fed=' + r.fed + ')');
}

// ---------- PWM banding + header-bypass robustness ----------
{
  const profile = M.PROFILES.S;
  const nsym = 40;
  const block = P.framePayloadCapacity(M.capacityBytes(profile), nsym);
  const session = { sessionId: 999, totalLen: 99999, blockSize: block, K: 150, flags: 0 };
  const wire = P.packFrame(session, 7, prngBytes(block, 42), nsym);
  const strip = P.stripEncode({ gridW: profile.gridW, gridH: profile.gridH, nsym, frameLen: wire.length });
  const lane = M.rasterizeLane(760, 570, wire, profile, strip);
  const quad = [[70, 55], [950, 80], [930, 690], [95, 715]];
  const cam = Hg.simulateCamera(lane, quad, 1024, 768, { banding: 0.25, noise: 10, seed: 3 });
  const s = M.sampleLane(cam, quad);
  const un = s.ok && P.unpackFrame(s.bytes.slice(0, s.strip.frameLen), nsym);
  ok(s.ok && un && un.ok, 'PWM banding 0.25 still decodes (penalized gain classifier)');

  // Header strip destroyed -> normal sampling fails, known-params bypass works.
  const lane2 = M.rasterizeLane(640, 480, wire, profile, strip);
  for (let y = Math.floor(0.14 * 480); y < Math.floor(0.27 * 480); y++) {
    for (let x = Math.floor(0.05 * 640); x < Math.floor(0.95 * 640); x++) {
      const o = (y * 640 + x) * 4;
      lane2.data[o] = lane2.data[o + 1] = lane2.data[o + 2] = 0;
    }
  }
  const idQuad = [[0, 0], [639, 0], [639, 479], [0, 479]];
  const sFail = M.sampleLane(lane2, idQuad);
  const sBypass = M.sampleLane(lane2, idQuad, {
    knownParams: { gridW: profile.gridW, gridH: profile.gridH, nsym, frameLen: wire.length },
  });
  ok(!sFail.ok && sFail.reason === 'strip', 'destroyed header strip fails normal sampling');
  ok(sBypass.ok && eqBytes(sBypass.bytes.subarray(0, wire.length), wire),
     'knownParams bypass samples data without a readable header');
}

// ---------- Square-cell lane aspect ----------
{
  let aspectOk = true;
  for (const p of Object.values(M.PROFILES)) {
    const D = M.LAYOUT.data;
    const expected = ((D.y1 - D.y0) / p.gridH) / ((D.x1 - D.x0) / p.gridW);
    if (Math.abs(M.laneAspect(p) - expected) > 1e-9) aspectOk = false;
    if (!(M.laneAspect(p) > 0.8 && M.laneAspect(p) < 1.3)) aspectOk = false;
  }
  ok(aspectOk, 'laneAspect(profile) yields square cells (~1.0-1.1)');
}

// ---------- Palette separation ----------
{
  let minD = Infinity;
  for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) {
    const a = M.PALETTE[i], b = M.PALETTE[j];
    minD = Math.min(minD, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
  }
  ok(minD >= 100 && M.PALETTE[7].join() === '255,255,255', 'palette min pairwise distance >= 100, white is idx7');
}

// ---------- Auto corner detection ----------
{
  const profile = M.PROFILES.M;
  const wire = prngBytes(M.capacityBytes(profile), 3);
  const strip = P.stripEncode({ gridW: 48, gridH: 32, nsym: 24, frameLen: wire.length });
  const lane = M.rasterizeLane(640, 480, wire, profile, strip);
  const quad = [[50, 36], [590, 58], [572, 430], [64, 444]];
  const within14 = (det) => !!det && det.every((p, i) => Math.hypot(p[0] - quad[i][0], p[1] - quad[i][1]) <= 16);

  const cam = Hg.simulateCamera(lane, quad, 640, 480, { noise: 4, seed: 11 });
  ok(within14(Hg.autoDetectQuad(cam)), 'autoDetectQuad finds warped screen corners');

  // Dim screen: white ring luminance ~140 — a fixed threshold of 165 found nothing.
  const camDim = Hg.simulateCamera(lane, quad, 640, 480, { noise: 6, brightness: 0.55, seed: 11 });
  ok(within14(Hg.autoDetectQuad(camDim)), 'autoDetectQuad works on a dim screen (adaptive threshold)');

  // Bright room distractor (lamp patch) must not hijack a corner.
  const camBright = Hg.simulateCamera(lane, [[110, 75], [560, 82], [545, 400], [95, 390]], 640, 480, { noise: 4, seed: 11 });
  for (let y = 10; y < 70; y++) for (let x = 440; x < 630; x++) {
    const o = (y * 640 + x) * 4;
    camBright.data[o] = 220; camBright.data[o + 1] = 220; camBright.data[o + 2] = 210;
  }
  const detB = Hg.autoDetectQuad(camBright);
  const quadB = [[110, 75], [560, 82], [545, 400], [95, 390]];
  ok(!!detB && detB.every((p, i) => Math.hypot(p[0] - quadB[i][0], p[1] - quadB[i][1]) <= 16),
     'autoDetectQuad ignores bright room distractor (largest component)');

  // Header alignment score: exact quad decodes; a shifted quad scores worse.
  const camExact = Hg.simulateCamera(lane, quad, 640, 480, { noise: 4, seed: 3 });
  const sGood = M.sampleLane(camExact, quad);
  const quadShift = quad.map(([x, y], i) => [x + (i % 2 ? 7 : -7), y + (i < 2 ? 7 : -7)]);
  const sBad = M.sampleLane(camExact, quadShift);
  ok(sGood.ok && sGood.magicMatches === 16, 'exact quad: header decodes, magicMatches=16');
  ok(!sBad.ok && (sBad.magicMatches || 0) < 16, 'shifted quad: header fails with lower alignment score');
}

// ---------- QR transport (vendored libs, if present) ----------
{
  const qrPath = join(rootDir, 'vendor/qrcode.min.js');
  const jsqrPath = join(rootDir, 'vendor/jsQR.js');
  if (existsSync(qrPath) && existsSync(jsqrPath)) {
    load('vendor/qrcode.min.js');
    load('vendor/jsQR.js');
    const qrcodeFn = globalThis.qrcode, jsQRFn = globalThis.jsQR;
    ok(typeof qrcodeFn === 'function' && typeof jsQRFn === 'function', 'QR libraries load');
    const wire = prngBytes(600, 55);
    let bin = '';
    for (let i = 0; i < wire.length; i += 128) bin += String.fromCharCode.apply(null, wire.subarray(i, i + 128));
    const qr = qrcodeFn(0, 'M');
    qr.addData(bin, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    const scale = 6, quiet = 4;
    const size = (count + quiet * 2) * scale;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = 255; }
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) {
      if (!qr.isDark(r, c)) continue;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const o = (((r + quiet) * scale + dy) * size + (c + quiet) * scale + dx) * 4;
        data[o] = data[o + 1] = data[o + 2] = 0;
      }
    }
    const res = jsQRFn(data, size, size);
    ok(res && res.binaryData && eqBytes(new Uint8Array(res.binaryData), wire),
       'QR binary frame encode/decode round-trip (' + wire.length + 'B)');
  } else {
    console.log('skip - QR vendor libs not found');
  }
}

console.log('\nALL ' + passed + ' TESTS PASSED');
