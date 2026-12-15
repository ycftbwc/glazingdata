(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initTables() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      EXP[i + 255] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    EXP[510] = EXP[0];
    EXP[511] = EXP[1];
    LOG[0] = 0;
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function gfDiv(a, b) {
    if (b === 0) throw new Error('GF256 division by zero');
    if (a === 0) return 0;
    return EXP[(LOG[a] + 255 - LOG[b]) % 255];
  }

  function gfPow(a, power) {
    if (power === 0) return 1;
    if (a === 0) return 0;
    let p = (LOG[a] * power) % 255;
    if (p < 0) p += 255;
    return EXP[p];
  }

  function gfInv(a) {
    if (a === 0) throw new Error('GF256 inverse of zero');
    return EXP[255 - LOG[a]];
  }

  function polyScale(p, x) {
    const res = new Uint8Array(p.length);
    for (let i = 0; i < p.length; i++) res[i] = gfMul(p[i], x);
    return res;
  }

  function polyAdd(p, q) {
    const len = Math.max(p.length, q.length);
    const res = new Uint8Array(len);
    for (let i = 0; i < p.length; i++) res[i + len - p.length] ^= p[i];
    for (let i = 0; i < q.length; i++) res[i + len - q.length] ^= q[i];
    return res;
  }

  function polyMul(p, q) {
    const res = new Uint8Array(p.length + q.length - 1);
    for (let j = 0; j < q.length; j++) {
      const qj = q[j];
      if (qj === 0) continue;
      for (let i = 0; i < p.length; i++) {
        if (p[i] !== 0) {
          res[i + j] ^= EXP[LOG[p[i]] + LOG[qj]];
        }
      }
    }
    return res;
  }

  function polyEval(p, x) {
    let y = p[0];
    for (let i = 1; i < p.length; i++) {
      y = gfMul(y, x) ^ p[i];
    }
    return y;
  }

  const genCache = new Map();
  function getGenerator(nsym) {
    let g = genCache.get(nsym);
    if (g) return g;
    g = new Uint8Array([1]);
    for (let i = 0; i < nsym; i++) {
      g = polyMul(g, new Uint8Array([1, gfPow(2, i)]));
    }
    genCache.set(nsym, g);
    return g;
  }

  // Systematic RS(n, k) where n = msg.length + nsym <= 255
  function rsEncode(msg, nsym) {
    const k = msg.length;
    if (k + nsym > 255) throw new Error('RS block length exceeds 255');
    const gen = getGenerator(nsym);
    const out = new Uint8Array(k + nsym);
    out.set(msg, 0);
    // Polynomial division in-place using a temp buffer
    const work = new Uint8Array(k + nsym);
    work.set(msg, 0);
    for (let i = 0; i < k; i++) {
      const coef = work[i];
      if (coef !== 0) {
        const logCoef = LOG[coef];
        for (let j = 1; j < gen.length; j++) {
          const gj = gen[j];
          if (gj !== 0) {
            work[i + j] ^= EXP[logCoef + LOG[gj]];
          }
        }
      }
    }
    out.set(work.subarray(k), k);
    return out;
  }

  // Fast syndrome check: returns { hasErrors, synd }
  function rsCalcSyndromes(msg, nsym) {
    const synd = new Uint8Array(nsym + 1); // synd[0] = 0, synd[1..nsym] = S_0..S_{nsym-1}
    let hasErrors = false;
    for (let i = 0; i < nsym; i++) {
      const val = polyEval(msg, EXP[i]); // 2^i
      synd[i + 1] = val;
      if (val !== 0) hasErrors = true;
    }
    return { hasErrors, synd };
  }

  // Solve A x = b over GF(256) by Gauss-Jordan. A: array of Uint8Array rows
  // (n x n), b: Uint8Array(n). Returns Uint8Array(n) or null if singular.
  function gfSolve(A, b) {
    const n = b.length;
    const M = A.map((row, i) => {
      const r = new Uint8Array(n + 1);
      r.set(row.subarray(0, n), 0);
      r[n] = b[i];
      return r;
    });
    for (let col = 0; col < n; col++) {
      let piv = -1;
      for (let r = col; r < n; r++) if (M[r][col] !== 0) { piv = r; break; }
      if (piv === -1) return null;
      if (piv !== col) { const t = M[col]; M[col] = M[piv]; M[piv] = t; }
      const inv = gfInv(M[col][col]);
      for (let j = col; j <= n; j++) M[col][j] = gfMul(M[col][j], inv);
      for (let r = 0; r < n; r++) {
        if (r === col || M[r][col] === 0) continue;
        const f = M[r][col];
        for (let j = col; j <= n; j++) M[r][j] ^= gfMul(f, M[col][j]);
      }
    }
    const x = new Uint8Array(n);
    for (let i = 0; i < n; i++) x[i] = M[i][n];
    return x;
  }

  // Decode RS(n, k) via Peterson-Gorenstein-Zierler:
  // syndromes S_i (i=0..nsym-1, S_i = eval at 2^i), error locator
  // Lambda(x) = prod_j (1 - X_j x), X_j = 2^(n-1-pos). Sequence satisfies
  // S_m = l_1 S_{m-1} ^ ... ^ l_L S_{m-L} (char 2). Magnitudes from the
  // Vandermonde system S_i = sum_j E_j X_j^i. Returns {ok,data,errorsFixed}.
  function rsDecode(codeword, nsym) {
    const n = codeword.length;
    if (n > 255 || n <= nsym) return { ok: false, data: null, errorsFixed: 0 };
    const k = n - nsym;
    const { hasErrors, synd } = rsCalcSyndromes(codeword, nsym);
    if (!hasErrors) return { ok: true, data: codeword.slice(0, k), errorsFixed: 0 };

    const S = synd.subarray(1); // S[0..nsym-1]
    const maxErr = Math.floor(nsym / 2);
    for (let L = 1; L <= maxErr; L++) {
      // Build L x L system for l_1..l_L: for m=L..2L-1, sum_j l_j S[m-j] = S[m]
      if (2 * L > nsym) break;
      const A = [];
      const b = new Uint8Array(L);
      for (let row = 0; row < L; row++) {
        const m = L + row;
        const r = new Uint8Array(L);
        for (let j = 1; j <= L; j++) r[j - 1] = S[m - j];
        A.push(r);
        b[row] = S[m];
      }
      const lam = gfSolve(A, b); // lam[j-1] = l_j
      if (!lam) continue;
      if (lam[L - 1] === 0) continue; // degree < L, handled by smaller L
      // Lambda polynomial, highest degree first: [l_L, ..., l_1, 1]
      const lambdaPoly = new Uint8Array(L + 1);
      for (let j = 0; j < L; j++) lambdaPoly[j] = lam[L - 1 - j];
      lambdaPoly[L] = 1;
      // Chien search: position pos (coefPos c=n-1-pos) has X=2^c, root at X^-1
      const errPos = [];
      const Xs = [];
      for (let pos = 0; pos < n; pos++) {
        const c = n - 1 - pos;
        const XiInv = gfPow(2, c === 0 ? 0 : 255 - (c % 255)); // 2^-c
        if (polyEval(lambdaPoly, XiInv) === 0) {
          errPos.push(pos);
          Xs.push(gfPow(2, c));
        }
      }
      if (errPos.length !== L) continue;
      // Magnitudes: Vandermonde S_i = sum_j E_j * X_j^i, i=0..L-1
      const VA = [];
      for (let i = 0; i < L; i++) {
        const r = new Uint8Array(L);
        for (let j = 0; j < L; j++) r[j] = gfPow(Xs[j], i);
        VA.push(r);
      }
      const E = gfSolve(VA, S.subarray(0, L));
      if (!E) continue;
      const fixed = new Uint8Array(codeword);
      for (let j = 0; j < L; j++) fixed[errPos[j]] ^= E[j];
      const verify = rsCalcSyndromes(fixed, nsym);
      if (!verify.hasErrors) {
        return { ok: true, data: fixed.slice(0, k), errorsFixed: L };
      }
    }
    return { ok: false, data: null, errorsFixed: 0 };
  }

  // Interleaved multi-block RS encode/decode for arbitrary payload lengths
  // Splits payload into `blocks` equal-ish chunks (each <= 255 - nsym) and column-interleaves bytes
  function rsEncodeInterleaved(payload, nsym) {
    if (nsym <= 0) return new Uint8Array(payload);
    const maxData = 255 - nsym;
    const numBlocks = Math.max(1, Math.ceil(payload.length / maxData));
    const baseLen = Math.floor(payload.length / numBlocks);
    const extra = payload.length % numBlocks;

    const encodedBlocks = new Array(numBlocks);
    let offset = 0;
    let maxTotalLen = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = baseLen + (b < extra ? 1 : 0);
      const slice = payload.subarray(offset, offset + len);
      offset += len;
      const enc = rsEncode(slice, nsym);
      encodedBlocks[b] = enc;
      if (enc.length > maxTotalLen) maxTotalLen = enc.length;
    }

    const totalOut = payload.length + numBlocks * nsym;
    const out = new Uint8Array(totalOut);
    let idx = 0;
    for (let col = 0; col < maxTotalLen; col++) {
      for (let b = 0; b < numBlocks; b++) {
        if (col < encodedBlocks[b].length) {
          out[idx++] = encodedBlocks[b][col];
        }
      }
    }
    return out;
  }

  function rsDecodeInterleaved(encoded, payloadLen, nsym) {
    if (nsym <= 0) {
      return { ok: true, data: encoded.slice(0, payloadLen), errorsFixed: 0 };
    }
    const maxData = 255 - nsym;
    const numBlocks = Math.max(1, Math.ceil(payloadLen / maxData));
    const expectedLen = payloadLen + numBlocks * nsym;
    if (encoded.length < expectedLen) {
      return { ok: false, data: null, errorsFixed: 0 };
    }

    const baseLen = Math.floor(payloadLen / numBlocks);
    const extra = payloadLen % numBlocks;
    const blocks = new Array(numBlocks);
    let maxTotalLen = 0;
    for (let b = 0; b < numBlocks; b++) {
      const totalB = baseLen + (b < extra ? 1 : 0) + nsym;
      blocks[b] = new Uint8Array(totalB);
      if (totalB > maxTotalLen) maxTotalLen = totalB;
    }

    let idx = 0;
    for (let col = 0; col < maxTotalLen; col++) {
      for (let b = 0; b < numBlocks; b++) {
        if (col < blocks[b].length) {
          blocks[b][col] = encoded[idx++];
        }
      }
    }

    const out = new Uint8Array(payloadLen);
    let outOff = 0;
    let totalFixed = 0;
    for (let b = 0; b < numBlocks; b++) {
      const res = rsDecode(blocks[b], nsym);
      if (!res.ok) return { ok: false, data: null, errorsFixed: totalFixed };
      out.set(res.data, outOff);
      outOff += res.data.length;
      totalFixed += res.errorsFixed;
    }
    return { ok: true, data: out, errorsFixed: totalFixed };
  }

  function rsEncodedLength(payloadLen, nsym) {
    if (nsym <= 0) return payloadLen;
    const maxData = 255 - nsym;
    const numBlocks = Math.max(1, Math.ceil(payloadLen / maxData));
    return payloadLen + numBlocks * nsym;
  }

  // Given a total byte budget `budget` in a frame, find maximum `payloadLen` whose RS encoded length <= budget
  function rsMaxPayloadForBudget(budget, nsym) {
    if (nsym <= 0) return budget;
    const maxData = 255 - nsym;
    const numBlocks = Math.max(1, Math.ceil(budget / 255));
    const payload = budget - numBlocks * nsym;
    if (payload <= 0) return 0;
    // Verify in case boundary shifted block count
    let p = payload;
    while (p > 0 && rsEncodedLength(p, nsym) > budget) p--;
    while (rsEncodedLength(p + 1, nsym) <= budget && p + 1 <= maxData * 1000) p++;
    return p;
  }

  // Fast CRC-32 (IEEE 802.3)
  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  function crc32(bytes, offset = 0, len = bytes.length - offset) {
    let crc = 0xffffffff;
    const end = offset + len;
    for (let i = offset; i < end; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Fast CRC-16-CCITT
  function crc16(bytes, offset = 0, len = bytes.length - offset) {
    let crc = 0xffff;
    const end = offset + len;
    for (let i = offset; i < end; i++) {
      crc ^= bytes[i] << 8;
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      }
      crc &= 0xffff;
    }
    return crc;
  }

  Glaze.GF256 = {
    gfMul,
    gfDiv,
    gfPow,
    gfInv,
    rsEncode,
    rsDecode,
    rsEncodeInterleaved,
    rsDecodeInterleaved,
    rsEncodedLength,
    rsMaxPayloadForBudget,
    crc32,
    crc16,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
