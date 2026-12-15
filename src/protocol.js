(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  const VERSION = 1;
  const FLAG_ENCRYPTED = 1;
  const FLAG_COMPRESSED = 2;
  // Frame info header (22 bytes) + crc32(4) = 26 bytes before fountain payload.
  const FRAME_HEADER_LEN = 26;
  const MAGIC0 = 0x47; // 'G'
  const MAGIC1 = 0x5a; // 'Z'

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
  function u32be(v) {
    return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
  }
  function readU16(b, o) { return (b[o] << 8) | b[o + 1]; }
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

  async function deriveKey(passphrase, salt) {
    const base = await crypto.subtle.importKey(
      'raw', te.encode(String(passphrase)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // files: [{name, type, data:Uint8Array}]  opts: {pin, compress, kind, textPreview}
  // Returns {blob, manifest, flags, totalLen}
  async function prepareBlob(files, opts) {
    opts = opts || {};
    const manifest = {
      app: 'glazingdata', v: 1,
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
    if (opts.pin) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await deriveKey(opts.pin, salt);
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, stream));
      stream = concatBytes([salt, iv, ct]);
      flags |= FLAG_ENCRYPTED;
    }
    return { blob: stream, manifest, flags };
  }

  // Reverse of prepareBlob. Returns {manifest, files:[{name,type,data,shaOk}] , stream}
  async function openBlob(blob, flags, pin) {
    let stream = blob;
    if (flags & FLAG_ENCRYPTED) {
      if (!pin) throw new Error('PIN required to decrypt this transfer');
      const salt = stream.subarray(0, 16);
      const iv = stream.subarray(16, 28);
      const ct = stream.subarray(28);
      const key = await deriveKey(pin, salt);
      try {
        stream = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct));
      } catch (e) {
        throw new Error('Decryption failed — wrong PIN/passphrase');
      }
    }
    if (flags & FLAG_COMPRESSED) stream = await gunzip(stream);
    if (stream.length < 4) throw new Error('Transfer too short / corrupt');
    const mLen = readU32(stream, 0);
    if (4 + mLen > stream.length) throw new Error('Manifest corrupt');
    const manifest = JSON.parse(td.decode(stream.subarray(4, 4 + mLen)));
    let off = 4 + mLen;
    const files = [];
    for (const meta of manifest.files || []) {
      const data = stream.slice(off, off + meta.size); // copy
      const shaOk = (await sha256Hex(data)) === meta.sha256;
      files.push({ name: meta.name, type: meta.type, data, shaOk });
      off += meta.size;
    }
    return { manifest, files };
  }

  // ---- Frame packing -------------------------------------------------------
  // session: {sessionId, totalLen, blockSize, K, flags}
  function packFrame(session, seq, payload, nsym) {
    const GF = Glaze.GF256;
    const head = new Uint8Array(22);
    head[0] = MAGIC0; head[1] = MAGIC1; head[2] = VERSION; head[3] = session.flags || 0;
    head.set(u32be(session.sessionId >>> 0), 4);
    head.set(u32be(seq >>> 0), 8);
    head.set(u32be(session.totalLen >>> 0), 12);
    head.set(u16be(session.blockSize & 0xffff), 16);
    head.set(u32be(session.K >>> 0), 18);
    const body = concatBytes([head, payload]);
    const crc = GF.crc32(body);
    const info = concatBytes([head, u32be(crc), payload]);
    return GF.rsEncodeInterleaved(info, nsym);
  }

  // encoded: exact RS-encoded bytes (length = frameLen from strip / QR string)
  function unpackFrame(encoded, nsym) {
    const GF = Glaze.GF256;
    if (!encoded || encoded.length < FRAME_HEADER_LEN + 1) return { ok: false, reason: 'short' };
    const infoLen = GF.rsMaxPayloadForBudget(encoded.length, nsym);
    if (infoLen < FRAME_HEADER_LEN || GF.rsEncodedLength(infoLen, nsym) !== encoded.length) {
      return { ok: false, reason: 'length' };
    }
    const dec = GF.rsDecodeInterleaved(encoded, infoLen, nsym);
    if (!dec.ok) return { ok: false, reason: 'rs' };
    const info = dec.data;
    if (info[0] !== MAGIC0 || info[1] !== MAGIC1 || info[2] !== VERSION) {
      return { ok: false, reason: 'magic' };
    }
    const crcStored = readU32(info, 22);
    const crcCheck = GF.crc32(concatBytes([info.subarray(0, 22), info.subarray(26)]));
    if (crcStored !== crcCheck) return { ok: false, reason: 'crc' };
    return {
      ok: true,
      errorsFixed: dec.errorsFixed,
      flags: info[3],
      sessionId: readU32(info, 4),
      seq: readU32(info, 8),
      totalLen: readU32(info, 12),
      blockSize: readU16(info, 16),
      K: readU32(info, 18),
      payload: info.slice(26),
    };
  }

  // ---- Strip header (color-matrix frames only) ------------------------------
  // 9 bytes = 72 bits, repeated over 3 rows (majority vote on receiver).
  // [0]='G' [1]='Z' [2]=ver<<4|mode [3]=gridW [4]=gridH [5]=nsym
  // [6..7]=frameLen BE [8]=crc8 over [0..7]
  function crc8(bytes) {
    let crc = 0;
    for (const b of bytes) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 255) : ((crc << 1) & 255);
    }
    return crc;
  }

  function stripEncode(params) {
    const out = new Uint8Array(9);
    out[0] = MAGIC0; out[1] = MAGIC1;
    out[2] = ((VERSION & 15) << 4) | ((params.mode || 0) & 15);
    out[3] = params.gridW & 255;
    out[4] = params.gridH & 255;
    out[5] = params.nsym & 255;
    out[6] = (params.frameLen >> 8) & 255;
    out[7] = params.frameLen & 255;
    out[8] = crc8(out.subarray(0, 8));
    return out;
  }

  function stripDecode(bytes) {
    if (!bytes || bytes.length < 9) return null;
    if (bytes[0] !== MAGIC0 || bytes[1] !== MAGIC1) return null;
    if (crc8(bytes.subarray(0, 8)) !== bytes[8]) return null;
    return {
      version: bytes[2] >> 4, mode: bytes[2] & 15,
      gridW: bytes[3], gridH: bytes[4], nsym: bytes[5],
      frameLen: (bytes[6] << 8) | bytes[7],
    };
  }

  function randomSessionId() {
    return (crypto.getRandomValues(new Uint32Array(1))[0] >>> 0);
  }

  // Max fountain payload bytes a frame of `capacityBytes` wire bytes can carry.
  function framePayloadCapacity(capacityBytes, nsym) {
    const GF = Glaze.GF256;
    const infoLen = GF.rsMaxPayloadForBudget(capacityBytes, nsym);
    return Math.max(0, infoLen - FRAME_HEADER_LEN);
  }

  Glaze.Protocol = {
    VERSION, FLAG_ENCRYPTED, FLAG_COMPRESSED, FRAME_HEADER_LEN,
    concatBytes, u16be, u32be, readU16, readU32, sha256Hex,
    prepareBlob, openBlob,
    packFrame, unpackFrame,
    crc8, stripEncode, stripDecode,
    randomSessionId, framePayloadCapacity,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
