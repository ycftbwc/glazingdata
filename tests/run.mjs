// GlazingData v2 test suite — runs under both Deno and Node >= 20.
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
const GF = G.GF256, P = G.Protocol, M = G.Matrix, Hg = G.Homography;
let passed = 0;
function ok(cond, name) {
  if (!cond) { console.error('FAIL:', name); process.exit(1); }
  passed++;
  console.log('ok -', name);
}
function eqBytes(a, b) {
  return a && b && a.length === b.length && a.every((v, i) => v === b[i]);
}
function prngBytes(n, seed) {
  let s = (seed >>> 0) || 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 16) & 255;
  }
  return out;
}
function popcnt(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ---------- GF(256) ----------
ok(GF.gfMul(0, 99) === 0, 'gfMul by zero');
ok(GF.gfDiv(GF.gfMul(7, 13), 13) === 7, 'gfMul/gfDiv inverse');
ok(GF.gfMul(200, GF.gfInv(200)) === 1, 'gfInv');

// ---------- Reed-Solomon + Erasures ----------
{
  const msg = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 255, 0, 17]);
  const enc = GF.rsEncode(msg, 10);
  const clean = GF.rsDecode(enc, 10);
  ok(clean.ok && eqBytes(clean.data, msg), 'RS clean round-trip');
  const corrupt = new Uint8Array(enc);
  corrupt[0] ^= 0xff; corrupt[5] ^= 0x55; corrupt[12] ^= 1;
  const fixed = GF.rsDecode(corrupt, 10);
  ok(fixed.ok && eqBytes(fixed.data, msg), 'RS corrects 3 byte errors (nsym=10)');

  const big = prngBytes(5000, 42);
  const encI = GF.rsEncodeInterleaved(big, 16);
  const corruptI = new Uint8Array(encI);
  for (let i = 0; i < corruptI.length; i += 97) corruptI[i] ^= 0xa5;
  const decI = GF.rsDecodeInterleaved(corruptI, big.length, 16);
  ok(decI.ok && eqBytes(decI.data, big), 'Interleaved RS corrects spread errors (5KB)');

  // Erasure + unknown error test: 20 erasures + 2 unknown errors with nsym=24 (2*2+20=24)
  const emsg = prngBytes(120, 71);
  const eenc = GF.rsEncode(emsg, 24);
  const ebad = new Uint8Array(eenc);
  const erasures = [];
  for (let i = 0; i < 20; i++) { const pos = i * 5 + 1; ebad[pos] ^= 0xa5; erasures.push(pos); }
  ebad[3] ^= 0x55; ebad[99] ^= 0xff;
  const errOnly = GF.rsDecode(ebad, 24);
  const withEras = GF.rsDecodeWithErasures(ebad, 24, erasures);
  ok(!errOnly.ok && withEras.ok && eqBytes(withEras.data, emsg),
     'RS(nsym=24) rescues 20 erasures + 2 unknown errors');

  // Interleaved RS erasure rescue using per-byte confidence scores
  const imsg = prngBytes(200, 88);
  const ienc = GF.rsEncodeInterleaved(imsg, 24);
  const ibad = new Uint8Array(ienc);
  const conf = new Float32Array(ibad.length).fill(1.0);
  for (let i = 0; i < 16; i++) { const pos = i * 7; ibad[pos] ^= 0x3c; conf[pos] = 0.01; }
  ibad[11] ^= 0xff;
  const idecNoConf = GF.rsDecodeInterleaved(ibad, imsg.length, 24);
  const idecConf = GF.rsDecodeInterleavedWithErasures(ibad, imsg.length, 24, conf);
  ok(!idecNoConf.ok && idecConf.ok && eqBytes(idecConf.data, imsg),
     'Interleaved RS erasure rescue via byteConfidence');
}

// ---------- Extended Golay(24, 12) + Header ----------
{
  let minW = 24;
  for (let d = 1; d < 4096; d++) {
    minW = Math.min(minW, popcnt(GF.golayEncode(d)));
  }
  ok(minW === 8, 'Golay(24,12) minimum Hamming weight is 8');

  let softPass = 0;
  for (let trial = 0; trial < 200; trial++) {
    const d = (trial * 197 + 13) & 0xfff;
    const cw = GF.golayEncode(d);
    const llrs = new Float32Array(24);
    for (let i = 0; i < 24; i++) llrs[i] = ((cw >>> (23 - i)) & 1) ? 1.0 : -1.0;
    llrs[(trial * 3) % 24] *= -1.0;
    llrs[(trial * 5 + 7) % 24] *= -1.0;
    llrs[(trial * 11 + 13) % 24] *= -1.0;
    llrs[(trial * 7 + 2) % 24] = 0.05;
    if (GF.golaySoftDecode(llrs).data === d) softPass++;
  }
  ok(softPass === 200, 'Golay soft-ML decodes 200/200 under 3 flips + 1 weak bit');

  let allHdrOk = true;
  for (let p = 0; p < 5; p++) {
    for (let m = 0; m < 4; m++) {
      for (let e = 0; e < 4; e++) {
        const cw = P.golayHeaderEncode({ profileIdx: p, mode: m, eccIdx: e });
        const llrs = new Float32Array(24);
        for (let i = 0; i < 24; i++) llrs[i] = ((cw >>> (23 - i)) & 1) ? 1.0 : -1.0;
        // Flip 2 bits on every header and verify soft-ML still recovers cleanly.
        llrs[(p * 3 + m) % 24] *= -1.0;
        llrs[(e * 5 + 11) % 24] *= -1.0;
        const dec = P.golayHeaderDecode(llrs);
        if (!dec || dec.profileIdx !== p || dec.mode !== m || dec.eccIdx !== e) allHdrOk = false;
      }
    }
  }
  ok(allHdrOk, 'golayHeaderEncode/Decode round-trips all 80 configs with 2 bit flips');

  // Corrupt margin / zero LLR rejection
  ok(P.golayHeaderDecode(new Float32Array(24)) === null, 'golayHeaderDecode rejects flat zero LLRs');
}

// ---------- Fountain (OFG + Large-K) ----------
async function testFountain(label, K, bs, startSeq, dropEvery, maxOverheadPct) {
  const data = prngBytes(K * bs - 17, 100 + K + startSeq);
  const enc = new G.Fountain.FountainEncoder(data, bs, 0x3456);
  const dec = new G.Fountain.FountainDecoder(data.length, bs, enc.K, 0x3456);
  const t0 = Date.now();
  let seq = startSeq, received = 0;
  while (!dec.isComplete() && received < enc.K * 3) {
    if (seq % dropEvery !== 1) {
      dec.addFrame(seq, enc.encodeFrame(seq).payload);
      received++;
    }
    seq++;
  }
  const elapsed = Date.now() - t0;
  const overheadPct = ((received / enc.K) - 1) * 100;
  ok(dec.isComplete() && eqBytes(dec.assemble(), data) && overheadPct <= maxOverheadPct,
     label + ' (frames=' + received + '/' + enc.K + ', overhead=' + overheadPct.toFixed(1) + '%, ' + elapsed + 'ms)');
}
await testFountain('OFG K=100 from start, 25% loss', 100, 400, 0, 4, 6.0);
await testFountain('OFG K=100 late-join seq=500, 30% loss', 100, 400, 500, 3, 6.0);
await testFountain('OFG K=300 from start, 25% loss', 300, 400, 0, 4, 5.0);
await testFountain('OFG K=300 late-join seq=800, 25% loss', 300, 400, 800, 4, 5.0);
await testFountain('Large-K peeling K=600 from start, 20% loss', 600, 256, 0, 5, 65.0);
await testFountain('Large-K peeling K=600 late-join seq=700, 20% loss', 600, 256, 700, 5, 85.0);

// ---------- Protocol v2: blob prepare/open + compact frames + Base45 ----------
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

  const session = { sessionId: 0xbeef, totalLen: 100000, flags: 2 };
  const payload = prngBytes(200, 5);
  const frameRaw = P.packFrame(session, 4242, payload, 0);
  const unRaw = P.unpackFrame(frameRaw, 0);
  ok(unRaw.ok && unRaw.seq === 4242 && unRaw.sessionId === 0xbeef &&
     unRaw.K === Math.ceil(100000 / 200) && eqBytes(unRaw.payload, payload),
     'v2 compact frame pack/unpack (nsym=0, 15B header)');

  const frameRs = P.packFrame(session, 123456, payload, 24);
  const corrupt = new Uint8Array(frameRs);
  for (let i = 3; i < corrupt.length; i += 43) corrupt[i] ^= 0x5a;
  const unRs = P.unpackFrame(corrupt, 24);
  ok(unRs.ok && unRs.seq === 123456 && eqBytes(unRs.payload, payload),
     'v2 frame recovers from scattered corruption (RS + CRC32)');

  const badCrc = new Uint8Array(frameRaw);
  badCrc[badCrc.length - 1] ^= 1;
  ok(!P.unpackFrame(badCrc, 0).ok, 'v2 frame rejects CRC tampering');

  // Base45 odd & even lengths + full 0..255 byte sweep
  const allBytes = new Uint8Array(257);
  for (let i = 0; i < 256; i++) allBytes[i] = i;
  allBytes[256] = 0xab;
  const b45 = P.base45Encode(allBytes);
  ok(eqBytes(P.base45Decode(b45), allBytes), 'Base45 RFC 9285 round-trip (257B, all byte values)');
  const b45even = P.base45Encode(allBytes.subarray(0, 256));
  ok(eqBytes(P.base45Decode(b45even), allBytes.subarray(0, 256)), 'Base45 round-trip (256B even)');
  ok(P.qrDecodeFrame('NOPE') === null, 'qrDecodeFrame rejects missing GZ prefix');
}

// ---------- Homography + Matrix v2 bit packing ----------
{
  const quad = [[40, 30], [600, 60], [580, 420], [60, 450]];
  const H = Hg.homographyFromQuad(quad);
  const Hi = Hg.invert3(H);
  const p = Hg.applyH(H, 0.37, 0.62);
  const back = Hg.applyH(Hi, p[0], p[1]);
  ok(Math.abs(back[0] - 0.37) < 1e-9 && Math.abs(back[1] - 0.62) < 1e-9, 'homography inverse round-trip');

  // 3-bpp cross-byte packing test (8-Color mode)
  const src3 = prngBytes(99, 303);
  const dst3 = new Uint8Array(99);
  for (let bp = 0; bp + 3 <= src3.length * 8; bp += 3) {
    M.writeBits(dst3, bp, 3, M.readBits(src3, bp, 3));
  }
  ok(eqBytes(dst3, src3), 'readBits/writeBits cross-byte 3-bpp round-trip (8-Color)');
}

// ---------- 4-Corner 1:1:3:1:1 Finder Detector ----------
{
  const fp = M.frameParams(2, 1, 1); // M, 4-Color, Balanced
  const m = M.layoutMetrics(fp.profile);
  const wire = prngBytes(fp.frameLen, 19);
  const src = M.rasterizeFrame(m.totalW * 8, m.totalH * 8, wire, fp.profileIdx, fp.mode, fp.eccIdx);
  const uvCorners = [
    [m.originX / m.totalW, m.originY / m.totalH],
    [(m.originX + m.spanX) / m.totalW, m.originY / m.totalH],
    [(m.originX + m.spanX) / m.totalW, (m.originY + m.spanY) / m.totalH],
    [m.originX / m.totalW, (m.originY + m.spanY) / m.totalH],
  ];

  const scenarios = [
    { name: 'normal perspective', quad: [[80, 60], [920, 95], [880, 680], [110, 650]], opts: { brightness: 0.85, noise: 10, banding: 0.25 } },
    { name: '90deg sideways', quad: [[680, 60], [660, 700], [160, 680], [180, 80]], opts: { brightness: 0.75, noise: 12, banding: 0.35 } },
    { name: '180deg upside-down', quad: [[880, 680], [110, 650], [80, 60], [920, 95]], opts: { brightness: 0.8, noise: 12, banding: 0.3 } },
    { name: 'dim + glare + banding + vignette + lamp', quad: [[120, 90], [890, 110], [860, 640], [140, 620]], opts: { brightness: 0.45, noise: 16, banding: 0.45, vignette: 0.4, glare: 35 } },
  ];
  let lastDetQuad = null;
  for (const sc of scenarios) {
    const cam = Hg.simulateCamera(src, sc.quad, 1024, 768, { ...sc.opts, seed: 42 });
    if (sc.name.includes('lamp')) {
      for (let y = 10; y < 85; y++) for (let x = 10; x < 115; x++) {
        const o = (y * 1024 + x) * 4;
        cam.data[o] = 245; cam.data[o + 1] = 245; cam.data[o + 2] = 235;
      }
    }
    const H = Hg.homographyFromQuad(sc.quad);
    const expected = uvCorners.map(([u, v]) => Hg.applyH(H, u, v));
    const det = Hg.detectFinderQuad(cam);
    let maxErr = Infinity;
    if (det && det.quad.length === 4) {
      maxErr = 0;
      for (const exp of expected) {
        let best = Infinity;
        for (const c of det.quad) best = Math.min(best, Math.hypot(c[0] - exp[0], c[1] - exp[1]));
        maxErr = Math.max(maxErr, best);
      }
    }
    ok(det && maxErr < 3.0, 'detectFinderQuad ' + sc.name + ' (maxErr=' + maxErr.toFixed(2) + 'px)');
    if (sc.name === 'normal perspective' && det) lastDetQuad = det.quad;
  }

  // Tracking fast-path using prevQuad shifted slightly
  const camTrack = Hg.simulateCamera(src, [[86, 65], [924, 101], [883, 684], [116, 653]], 1024, 768, { brightness: 0.85, noise: 10, seed: 99 });
  const detTrack = Hg.detectFinderQuad(camTrack, lastDetQuad);
  const Ht = Hg.homographyFromQuad([[86, 65], [924, 101], [883, 684], [116, 653]]);
  const expT = uvCorners.map(([u, v]) => Hg.applyH(Ht, u, v));
  let maxTrackErr = Infinity;
  if (detTrack) {
    maxTrackErr = 0;
    for (const exp of expT) {
      let best = Infinity;
      for (const c of detTrack.quad) best = Math.min(best, Math.hypot(c[0] - exp[0], c[1] - exp[1]));
      maxTrackErr = Math.max(maxTrackErr, best);
    }
  }
  ok(detTrack && maxTrackErr < 3.0, 'detectFinderQuad tracking fast-path (maxErr=' + maxTrackErr.toFixed(2) + 'px)');
}

// ---------- Full Matrix v2 E2E (auto-detected, rotated 90deg, banding + glare + crosstalk + noise) ----------
async function matrixV2E2E(mode, profileIdx, eccIdx, payloadSize) {
  const fp = M.frameParams(profileIdx, mode, eccIdx);
  const m = M.layoutMetrics(fp.profile);
  const data = prngBytes(payloadSize, 500 + mode * 17);
  const prep = await P.prepareBlob([{ name: 'test.bin', type: 'application/octet-stream', data }], { compress: false });
  const session = {
    sessionId: P.randomSessionId(),
    totalLen: prep.blob.length,
    blockSize: fp.blockSize,
    K: Math.ceil(prep.blob.length / fp.blockSize),
    flags: prep.flags,
  };
  const enc = new G.Fountain.FountainEncoder(prep.blob, fp.blockSize, session.sessionId);
  const dec = new G.Fountain.FountainDecoder(session.totalLen, fp.blockSize, session.K, session.sessionId);

  const srcW = m.totalW * 8, srcH = m.totalH * 8;
  const camW = 1024, camH = 768;
  // 90-degree rotated perspective quad!
  const quad = [[710, 50], [690, 715], [220, 695], [240, 68]];
  let seq = 0, lastQuad = null, lastRot = 0, okFrames = 0;
  const maxSeq = session.K * 3 + 30;
  while (!dec.isComplete() && seq < maxSeq) {
    const wire = P.packFrame(session, seq, enc.encodeFrame(seq).payload, fp.nsym);
    const src = M.rasterizeFrame(srcW, srcH, wire, fp.profileIdx, fp.mode, fp.eccIdx);
    const cam = Hg.simulateCamera(src, quad, camW, camH, {
      noise: 12,
      brightness: 0.78,
      banding: 0.40,
      glare: 30,
      vignette: 0.25,
      crosstalk: 0.85,
      seed: (seq * 2654435761 + mode * 97) >>> 0,
    });
    const det = Hg.detectFinderQuad(cam, lastQuad);
    if (det) {
      lastQuad = det.quad;
      const sampled = M.sampleFrame(cam, det.quad, { lastRot });
      if (sampled.ok) {
        lastRot = sampled.rot;
        const un = P.unpackFrame(sampled.bytes.slice(0, sampled.params.frameLen), sampled.params.nsym, sampled.byteConf);
        if (un.ok) {
          dec.addFrame(un.seq, un.payload);
          okFrames++;
        }
      }
    }
    seq++;
  }
  const exact = dec.isComplete() && eqBytes(dec.assemble(), prep.blob);
  ok(exact, 'Matrix v2 E2E ' + M.MODES[mode].name + ' ' + fp.profile.id +
     ' (90° + 0.40 banding + +30 glare + crosstalk, ' + okFrames + '/' + seq + ' frames, K=' + session.K + ')');
}
await matrixV2E2E(0, 1, 1, 800);  // B/W Small
await matrixV2E2E(1, 1, 1, 1800); // 4-Color Small
await matrixV2E2E(2, 2, 1, 4000); // 8-Color Medium
await matrixV2E2E(3, 2, 2, 4000); // 16-Color Medium (High ECC)

// ---------- Turbo QR (Base45 Alphanumeric EC L, nsym=0) ----------
{
  const qrPath = join(rootDir, 'vendor/qrcode.min.js');
  const jsqrPath = join(rootDir, 'vendor/jsQR.js');
  if (existsSync(qrPath) && existsSync(jsqrPath)) {
    load('vendor/qrcode.min.js');
    load('vendor/jsQR.js');
    const qrcodeFn = globalThis.qrcode, jsQRFn = globalThis.jsQR;
    ok(typeof qrcodeFn === 'function' && typeof jsQRFn === 'function', 'QR libraries load');

    const session = { sessionId: 0x1234, totalLen: 50000, flags: 0 };
    const wire = P.packFrame(session, 77, prngBytes(205, 55), 0); // 220B total, nsym=0
    const qrStr = P.qrEncodeFrame(wire);
    const qr = qrcodeFn(0, 'L');
    qr.addData(qrStr, 'Alphanumeric');
    qr.make();
    const count = qr.getModuleCount();
    const scale = 6, quiet = 4;
    const size = (count + quiet * 2) * scale;
    const data = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) {
      if (!qr.isDark(r, c)) continue;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const o = (((r + quiet) * scale + dy) * size + (c + quiet) * scale + dx) * 4;
        data[o] = data[o + 1] = data[o + 2] = 0;
      }
    }
    const res = jsQRFn(data, size, size);
    const decodedWire = res && res.data ? P.qrDecodeFrame(res.data) : null;
    const un = decodedWire ? P.unpackFrame(decodedWire, 0) : null;
    ok(un && un.ok && un.seq === 77 && eqBytes(decodedWire, wire),
       'Turbo QR Base45 Alphanumeric round-trip (' + wire.length + 'B, ' + count + 'x' + count + ' modules)');
  } else {
    console.log('skip - QR vendor libs not found');
  }
}

console.log('\nALL ' + passed + ' TESTS PASSED');
