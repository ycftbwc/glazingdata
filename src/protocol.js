(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  const VERSION = 2;
  const MAGIC_VER = 0xa2;
  const FLAG_COMPRESSED = 2;
  // Compact v2 header:
  // [0]=0xA2 [1]=flags [2..3]=sessionId(u16) [4..6]=seq(u24) [7..10]=totalLen(u32) [11..14]=crc32
  const FRAME_HEADER_LEN = 15;

  const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  const B45_MAP = new Int8Array(128).fill(-1);
  for (let i = 0; i < B45.length; i++) B45_MAP[B45.charCodeAt(i)] = i;

  const te = new TextEncoder();
  const td = new TextDecoder();

  function concatBytes(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  function u16be(v) { return new Uint8Array([(v >> 8) & 255, v & 255]); }
  function u24be(v) { return new Uint8Array([(v >>> 16) & 255, (v >>> 8) & 255, v & 255]); }
  function u32be(v) {
    return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
  }
  function readU16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function readU24(b, o) { return ((b[o] << 16) | (b[o + 1] << 8) | b[o + 2]) >>> 0; }
  function readU32(b, o) {
    return (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  }

  async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }

  async function gzip(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const cs = new CompressionStream('gzip');
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
      return new Uint8Array(buf);
    } catch (e) { return null; }
  }

  async function gunzip(bytes) {
    const cs = new DecompressionStream('gzip');
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
    return new Uint8Array(buf);
  }

  // files: [{name, type, data:Uint8Array}]  opts: {compress, kind, textPreview}
  async function prepareBlob(files, opts) {
    opts = opts || {};
    const manifest = {
      app: 'glazingdata', v: VERSION,
      kind: opts.kind || 'files',
      createdAt: new Date().toISOString(),
      files: [],
    };
    if (opts.textPreview) manifest.textPreview = String(opts.textPreview).slice(0, 1000);
    const parts = [];
    for (const f of files) {
      const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
      manifest.files.push({
        name: f.name || 'file', size: data.length,
        type: f.type || 'application/octet-stream',
        sha256: await sha256Hex(data),
      });
      parts.push(data);
    }
    const manifestBytes = te.encode(JSON.stringify(manifest));
    let stream = concatBytes([u32be(manifestBytes.length), manifestBytes, ...parts]);
    let flags = 0;
    if (opts.compress) {
      const gz = await gzip(stream);
      if (gz && gz.length < stream.length) { stream = gz; flags |= FLAG_COMPRESSED; }
    }
    return { blob: stream, manifest, flags };
  }

  async function openBlob(blob, flags) {
    let stream = blob;
    if (flags & FLAG_COMPRESSED) stream = await gunzip(stream);
    if (stream.length < 4) throw new Error('Transfer too short / corrupt');
    const mLen = readU32(stream, 0);
    if (4 + mLen > stream.length) throw new Error('Manifest corrupt');
    const manifest = JSON.parse(td.decode(stream.subarray(4, 4 + mLen)));
    let off = 4 + mLen;
    const files = [];
    for (const meta of manifest.files || []) {
      const data = stream.slice(off, off + meta.size);
      const shaOk = (await sha256Hex(data)) === meta.sha256;
      files.push({ name: meta.name, type: meta.type, data, shaOk });
      off += meta.size;
    }
    return { manifest, files };
  }

  // ---- Compact v2 Frame Packing ----
  // session: {sessionId, totalLen, flags}
  function packFrame(session, seq, payload, nsym) {
    const GF = Glaze.GF256;
    const head = new Uint8Array(11);
    head[0] = MAGIC_VER;
    head[1] = session.flags || 0;
    head.set(u16be(session.sessionId & 0xffff), 2);
    head.set(u24be(seq >>> 0), 4);
    head.set(u32be(session.totalLen >>> 0), 7);
    const body = concatBytes([head, payload]);
    const crc = GF.crc32(body);
    const info = concatBytes([head, u32be(crc), payload]);
    return nsym > 0 ? GF.rsEncodeInterleaved(info, nsym) : info;
  }

  // encoded: exact RS-encoded bytes (nsym > 0) or raw info bytes (nsym === 0)
  function unpackFrame(encoded, nsym, byteConfidence) {
    const GF = Glaze.GF256;
    if (!encoded || encoded.length < FRAME_HEADER_LEN + 1) return { ok: false, reason: 'short' };
    let info;
    let errorsFixed = 0;
    if (nsym > 0) {
      const infoLen = GF.rsMaxPayloadForBudget(encoded.length, nsym);
      if (infoLen < FRAME_HEADER_LEN + 1 || GF.rsEncodedLength(infoLen, nsym) !== encoded.length) {
        return { ok: false, reason: 'length' };
      }
      const dec = GF.rsDecodeInterleavedWithErasures(encoded, infoLen, nsym, byteConfidence);
      if (!dec.ok) return { ok: false, reason: 'rs' };
      info = dec.data;
      errorsFixed = dec.errorsFixed;
    } else {
      info = encoded;
    }
    if (info[0] !== MAGIC_VER) return { ok: false, reason: 'magic' };
    const crcStored = readU32(info, 11);
    const crcCheck = GF.crc32(concatBytes([info.subarray(0, 11), info.subarray(15)]));
    if (crcStored !== crcCheck) return { ok: false, reason: 'crc' };
    const totalLen = readU32(info, 7);
    const payload = info.slice(15);
    if (totalLen === 0 || payload.length === 0) return { ok: false, reason: 'empty' };
    const blockSize = payload.length;
    const K = Math.max(1, Math.ceil(totalLen / blockSize));
    return {
      ok: true,
      errorsFixed,
      flags: info[1],
      sessionId: readU16(info, 2),
      seq: readU24(info, 4),
      totalLen,
      blockSize,
      K,
      payload,
    };
  }

  // ---- Golay(24, 12) Matrix v2 Config Header ----
  function crc4(v8) {
    let reg = (v8 & 0xff) << 4;
    for (let i = 11; i >= 4; i--) {
      if (reg & (1 << i)) reg ^= 0x13 << (i - 4);
    }
    return (reg ^ 0x5) & 0x0f;
  }

  function golayHeaderEncode({ profileIdx, mode, eccIdx }) {
    const cfg8 = ((profileIdx & 7) << 5) | ((mode & 3) << 3) | ((eccIdx & 3) << 1) | 1;
    const d12 = (cfg8 << 4) | crc4(cfg8);
    return Glaze.GF256.golayEncode(d12);
  }

  function golayHeaderDecode(llrs24) {
    if (!llrs24 || llrs24.length < 24) return null;
    const res = Glaze.GF256.golaySoftDecode(llrs24);
    const d12 = res.data;
    const cfg8 = (d12 >> 4) & 0xff;
    const crc = d12 & 0x0f;
    if ((cfg8 & 1) !== 1) return null;
    if (crc4(cfg8) !== crc) return null;
    const profileIdx = (cfg8 >> 5) & 7;
    if (profileIdx >= 5) return null;
    if (res.margin < 0.8) return null;
    return {
      profileIdx,
      mode: (cfg8 >> 3) & 3,
      eccIdx: (cfg8 >> 1) & 3,
      margin: res.margin,
    };
  }

  // ---- RFC 9285 Base45 (for QR Alphanumeric mode) ----
  function base45Encode(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 2) {
      if (i + 1 < bytes.length) {
        let x = (bytes[i] << 8) | bytes[i + 1];
        const e = Math.floor(x / 2025);
        x %= 2025;
        const d = Math.floor(x / 45);
        const c = x % 45;
        out += B45[c] + B45[d] + B45[e];
      } else {
        const x = bytes[i];
        out += B45[x % 45] + B45[Math.floor(x / 45)];
      }
    }
    return out;
  }

  function base45Decode(str) {
    if (typeof str !== 'string') return null;
    const n = str.length;
    if (n === 0 || n % 3 === 1) return null;
    const out = new Uint8Array(Math.floor(n / 3) * 2 + (n % 3 === 2 ? 1 : 0));
    let oi = 0;
    for (let i = 0; i < n;) {
      const c0 = str.charCodeAt(i);
      const c1 = str.charCodeAt(i + 1);
      const c = c0 < 128 ? B45_MAP[c0] : -1;
      const d = c1 < 128 ? B45_MAP[c1] : -1;
      if (c < 0 || d < 0) return null;
      if (i + 2 < n) {
        const c2 = str.charCodeAt(i + 2);
        const e = c2 < 128 ? B45_MAP[c2] : -1;
        if (e < 0) return null;
        const x = c + d * 45 + e * 2025;
        if (x > 65535) return null;
        out[oi++] = x >> 8;
        out[oi++] = x & 255;
        i += 3;
      } else {
        const x = c + d * 45;
        if (x > 255) return null;
        out[oi++] = x;
        i += 2;
      }
    }
    return out;
  }

  function qrEncodeFrame(wire) {
    return 'GZ' + base45Encode(wire);
  }

  function qrDecodeFrame(str) {
    if (typeof str !== 'string' || !str.startsWith('GZ')) return null;
    return base45Decode(str.slice(2));
  }

  function randomSessionId() {
    return (crypto.getRandomValues(new Uint16Array(1))[0] % 65535) + 1;
  }

  function framePayloadCapacity(capacityBytes, nsym) {
    const GF = Glaze.GF256;
    const infoLen = nsym > 0 ? GF.rsMaxPayloadForBudget(capacityBytes, nsym) : capacityBytes;
    return Math.max(0, infoLen - FRAME_HEADER_LEN);
  }

  Glaze.Protocol = {
    VERSION, MAGIC_VER, FLAG_COMPRESSED, FRAME_HEADER_LEN,
    concatBytes, u16be, u24be, u32be, readU16, readU24, readU32, sha256Hex,
    prepareBlob, openBlob,
    packFrame, unpackFrame,
    crc4, golayHeaderEncode, golayHeaderDecode,
    base45Encode, base45Decode, qrEncodeFrame, qrDecodeFrame,
    randomSessionId, framePayloadCapacity,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
