(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  const OFG_MAX_K = 512;

  function splitmix32(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x9e3779b9) >>> 0;
      let t = a ^ (a >>> 16);
      t = Math.imul(t, 0x21f0aaad) >>> 0;
      t = t ^ (t >>> 15);
      t = Math.imul(t, 0x735a2d97) >>> 0;
      return (t ^ (t >>> 15)) >>> 0;
    };
  }

  function xorshift32(seed) {
    let x = seed >>> 0;
    if (x === 0) x = 0x6d2b79f5;
    return function next() {
      x ^= (x << 13) >>> 0;
      x ^= (x >>> 17) >>> 0;
      x ^= (x << 5) >>> 0;
      return x >>> 0;
    };
  }

  function gcd(a, b) {
    while (b !== 0) {
      const t = a % b;
      a = b;
      b = t;
    }
    return a;
  }

  function pickCoprimeStride(K, frac = 0.61803398875) {
    if (K <= 2) return 1;
    let step = Math.max(1, Math.floor(K * frac));
    while (gcd(step, K) !== 1) step++;
    return step;
  }

  function pickCoprimeStride2(K) {
    return pickCoprimeStride(K, 0.38196601125);
  }

  function xorInto(dst, src) {
    const n = Math.min(dst.length, src.length);
    if ((dst.byteOffset & 3) === 0 && (src.byteOffset & 3) === 0) {
      const n4 = n & ~3;
      if (n4 > 0) {
        const d32 = new Uint32Array(dst.buffer, dst.byteOffset, n4 >>> 2);
        const s32 = new Uint32Array(src.buffer, src.byteOffset, n4 >>> 2);
        for (let i = 0; i < d32.length; i++) d32[i] ^= s32[i];
      }
      for (let i = n4; i < n; i++) dst[i] ^= src[i];
    } else {
      for (let i = 0; i < n; i++) dst[i] ^= src[i];
    }
  }

  // Build cumulative distribution for Robust Soliton Distribution (used for K > OFG_MAX_K)
  const rsdCache = new Map();
  function getRobustSolitonCDF(K) {
    if (K <= 1) return Float64Array.from([0, 1]);
    let cached = rsdCache.get(K);
    if (cached) return cached;

    const maxDeg = Math.min(K, 48);
    const c = 0.08;
    const delta = 0.35;
    const R = c * Math.log(K / delta) * Math.sqrt(K);

    const probs = new Float64Array(maxDeg + 1);
    probs[1] = 1 / K;
    for (let d = 2; d <= maxDeg; d++) {
      probs[d] = 1 / (d * (d - 1));
    }
    const pivot = Math.max(1, Math.min(maxDeg, Math.floor(K / Math.max(1, R))));
    for (let d = 1; d < pivot; d++) {
      probs[d] += R / (d * K);
    }
    if (pivot <= maxDeg) {
      probs[pivot] += (R * Math.log(R / delta)) / K;
    }

    let sum = 0;
    for (let d = 1; d <= maxDeg; d++) sum += probs[d];
    const cdf = new Float64Array(maxDeg + 1);
    let acc = 0;
    for (let d = 1; d <= maxDeg; d++) {
      acc += probs[d] / sum;
      cdf[d] = acc;
    }
    cdf[maxDeg] = 1.0;
    rsdCache.set(K, cdf);
    return cdf;
  }

  function sampleDistinctIndices(rng, K, deg) {
    if (deg >= K) {
      const all = new Array(K);
      for (let i = 0; i < K; i++) all[i] = i;
      return all;
    }
    if (deg <= 16 && K > 64) {
      const chosen = new Array(deg);
      let count = 0;
      while (count < deg) {
        const idx = rng() % K;
        let dup = false;
        for (let i = 0; i < count; i++) {
          if (chosen[i] === idx) { dup = true; break; }
        }
        if (!dup) chosen[count++] = idx;
      }
      chosen.sort((a, b) => a - b);
      return chosen;
    }
    if (deg > K / 2) {
      const chosen = [];
      let word = 0;
      for (let i = 0; i < K; i++) {
        if ((i & 31) === 0) word = rng();
        if ((word >>> (i & 31)) & 1) chosen.push(i);
      }
      if (chosen.length === 0) chosen.push(rng() % K);
      return chosen;
    }
    const chosen = new Array(deg);
    const map = new Map();
    for (let i = 0; i < deg; i++) {
      const r = i + (rng() % (K - i));
      const valR = map.has(r) ? map.get(r) : r;
      const valI = map.has(i) ? map.get(i) : i;
      map.set(r, valI);
      chosen[i] = valR;
    }
    chosen.sort((a, b) => a - b);
    return chosen;
  }

  // Deterministically compute source block indices for (sessionId, seq, K).
  // - First K frames (seq < K) are coprime-strided systematic frames.
  // - For K <= OFG_MAX_K, alternating sparse + 25%-dense frames give 0-3%
  //   overhead with incremental GF(2) OFG solving, from start or late join.
  // - For K > OFG_MAX_K, periodic systematic frames every 5th repair frame
  //   ensure late-joining receivers keep getting degree-1 seeds alongside LT.
  function frameBlockIndices(sessionId, seq, K) {
    if (K <= 1) return [0];
    if (seq < K) {
      const stride = pickCoprimeStride(K);
      return [(seq * stride) % K];
    }

    if (K <= OFG_MAX_K) {
      const seed = ((sessionId >>> 0) ^ Math.imul((seq + 1) >>> 0, 0x9e3779b1)) >>> 0;
      const rng = splitmix32(seed);
      const base = Math.min(K, Math.max(2, Math.ceil(2.6 * Math.log(K) + 4)));
      // Odd repair frames intentionally pick deg > K/2 so sampleDistinctIndices
      // uses i.i.d. Bernoulli(0.5), avoiding even-weight subspace rank-1 traps
      // on late joins (where every repair frame had even degree).
      const deg = (seq & 1) === 0
        ? base
        : (K <= 2 ? 1 : Math.min(K - 1, Math.floor(K * 0.5) + 1));
      return sampleDistinctIndices(rng, K, deg);
    }

    const after = seq - K;
    if (after % 12 === 0) {
      const kIdx = Math.floor(after / 12);
      return [(kIdx * pickCoprimeStride2(K)) % K];
    }

    const seed = ((sessionId >>> 0) ^ Math.imul((seq + 1) >>> 0, 0x9e3779b1)) >>> 0;
    const rng = splitmix32(seed);
    const cdf = getRobustSolitonCDF(K);
    const u = rng() / 4294967296;

    let lo = 1;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    const deg = Math.min(K, lo);
    return sampleDistinctIndices(rng, K, deg);
  }

  class FountainEncoder {
    constructor(data, blockSize, sessionId) {
      this.data = data instanceof Uint8Array ? data : new Uint8Array(data);
      this.totalLen = this.data.length;
      this.blockSize = blockSize;
      this.K = Math.max(1, Math.ceil(this.totalLen / blockSize));
      this.sessionId = sessionId >>> 0;
    }

    encodeFrame(seq) {
      const indices = frameBlockIndices(this.sessionId, seq, this.K);
      const out = new Uint8Array(this.blockSize);
      for (let i = 0; i < indices.length; i++) {
        const bIdx = indices[i];
        const start = bIdx * this.blockSize;
        const end = Math.min(this.totalLen, start + this.blockSize);
        if (end > start) {
          xorInto(out, this.data.subarray(start, end));
        }
      }
      return { seq, indices, payload: out };
    }
  }

  class FountainDecoder {
    constructor(totalLen, blockSize, K, sessionId) {
      this.totalLen = totalLen;
      this.blockSize = blockSize;
      this.K = K;
      this.sessionId = sessionId >>> 0;
      this.solved = new Array(K).fill(null);
      this.solvedCount = 0;
      this.equations = [];
      this.varToEqs = Array.from({ length: K }, () => new Set());
      this.seenSeqs = new Set();
      this.framesAccepted = 0;
      this.duplicateFrames = 0;
      this.complete = false;
      this._gaussTries = 0;
      this._sinceGauss = 0;

      // Incremental On-The-Fly Gaussian Elimination (GF(2)) for K <= OFG_MAX_K
      this._useOFG = K <= OFG_MAX_K;
      if (this._useOFG) {
        this._words = Math.ceil(K / 32);
        this._pivots = new Array(K).fill(null);
        this._rank = 0;
      }
    }

    isComplete() {
      return this.complete;
    }

    addFrame(seq, payload) {
      if (this.complete) return { added: false, duplicate: true, newlySolved: 0 };
      if (this.seenSeqs.has(seq)) {
        this.duplicateFrames++;
        return { added: false, duplicate: true, newlySolved: 0 };
      }
      this.seenSeqs.add(seq);
      this.framesAccepted++;

      if (this._useOFG) {
        return this._addFrameOFG(seq, payload);
      }

      const indices = frameBlockIndices(this.sessionId, seq, this.K);
      const buf = new Uint8Array(this.blockSize);
      const copyLen = Math.min(this.blockSize, payload.length);
      buf.set(payload.subarray(0, copyLen), 0);

      const active = new Set();
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        const s = this.solved[idx];
        if (s !== null) {
          xorInto(buf, s);
        } else {
          active.add(idx);
        }
      }

      if (active.size === 0) {
        return { added: true, duplicate: false, newlySolved: 0 };
      }

      let newlySolved = 0;
      if (active.size === 1) {
        const onlyIdx = active.values().next().value;
        newlySolved += this._solveBlock(onlyIdx, buf);
      } else {
        const eqId = this.equations.length;
        const eq = { set: active, data: buf, dead: false };
        this.equations.push(eq);
        for (const v of active) {
          this.varToEqs[v].add(eqId);
        }
      }

      this._sinceGauss++;
      if (!this.complete && this.solvedCount < this.K) {
        const remaining = this.K - this.solvedCount;
        if (remaining <= 256 && this._sinceGauss >= 6) {
          let liveEqs = 0;
          for (let i = 0; i < this.equations.length; i++) {
            if (!this.equations[i].dead) liveEqs++;
          }
          if (liveEqs >= remaining) {
            this._gaussTries++;
            this._sinceGauss = 0;
            newlySolved += this._tryGaussianElimination();
          }
        }
      }

      if (this.solvedCount >= this.K) {
        this.complete = true;
      }

      return { added: true, duplicate: false, newlySolved };
    }

    _addFrameOFG(seq, payload) {
      const indices = frameBlockIndices(this.sessionId, seq, this.K);
      const bits = new Uint32Array(this._words);
      for (let i = 0; i < indices.length; i++) {
        const v = indices[i];
        bits[v >>> 5] |= 1 << (v & 31);
      }
      const data = new Uint8Array(this.blockSize);
      const copyLen = Math.min(this.blockSize, payload.length);
      data.set(payload.subarray(0, copyLen), 0);

      for (let w = 0; w < this._words; w++) {
        let word = bits[w];
        while (word !== 0) {
          const tz = 31 - Math.clz32(word & -word);
          const col = (w << 5) | tz;
          const piv = this._pivots[col];
          if (!piv) {
            this._pivots[col] = { bits, data };
            this._rank++;
            this.solvedCount = this._rank;
            if (this._rank === this.K) {
              this._ofgBackSubstitute();
            }
            return { added: true, duplicate: false, newlySolved: 1 };
          }
          const pb = piv.bits;
          for (let k = w; k < this._words; k++) bits[k] ^= pb[k];
          xorInto(data, piv.data);
          word = bits[w];
        }
      }
      return { added: true, duplicate: false, newlySolved: 0 };
    }

    _ofgBackSubstitute() {
      for (let col = this.K - 1; col >= 0; col--) {
        const piv = this._pivots[col];
        const d = piv.data;
        const bits = piv.bits;
        const startW = col >>> 5;
        const bit = col & 31;
        for (let w = startW; w < this._words; w++) {
          let word = bits[w];
          if (w === startW) word = bit === 31 ? 0 : (word & (~0 << (bit + 1)));
          while (word !== 0) {
            const tz = 31 - Math.clz32(word & -word);
            const c2 = (w << 5) | tz;
            xorInto(d, this.solved[c2]);
            word ^= (1 << tz);
          }
        }
        this.solved[col] = d;
      }
      this.solvedCount = this.K;
      this.complete = true;
    }

    _solveBlock(idx, blockData) {
      if (this.solved[idx] !== null) return 0;
      const queue = [{ idx, data: blockData }];
      let solvedNow = 0;

      while (queue.length > 0) {
        const item = queue.shift();
        if (this.solved[item.idx] !== null) continue;
        this.solved[item.idx] = item.data;
        this.solvedCount++;
        solvedNow++;

        const eqIds = this.varToEqs[item.idx];
        if (eqIds.size > 0) {
          for (const eqId of eqIds) {
            const eq = this.equations[eqId];
            if (eq.dead || !eq.set.has(item.idx)) continue;
            eq.set.delete(item.idx);
            xorInto(eq.data, item.data);

            if (eq.set.size === 0) {
              eq.dead = true;
            } else if (eq.set.size === 1) {
              eq.dead = true;
              const nextVar = eq.set.values().next().value;
              queue.push({ idx: nextVar, data: eq.data });
            }
          }
          eqIds.clear();
        }
      }

      if (this.solvedCount >= this.K) {
        this.complete = true;
      }
      return solvedNow;
    }

    _tryGaussianElimination() {
      const remVars = [];
      const varToCol = new Int32Array(this.K).fill(-1);
      for (let i = 0; i < this.K; i++) {
        if (this.solved[i] === null) {
          varToCol[i] = remVars.length;
          remVars.push(i);
        }
      }
      const m = remVars.length;
      if (m === 0) {
        this.complete = true;
        return 0;
      }

      const live = [];
      for (let i = 0; i < this.equations.length; i++) {
        const eq = this.equations[i];
        if (!eq.dead && eq.set.size > 0) live.push(eq);
      }
      if (live.length < m) return 0;

      const words = Math.ceil(m / 32);
      const rowsBits = new Array(live.length);
      const rowsData = new Array(live.length);

      for (let r = 0; r < live.length; r++) {
        const bits = new Uint32Array(words);
        for (const v of live[r].set) {
          const c = varToCol[v];
          if (c >= 0) bits[c >>> 5] |= 1 << (c & 31);
        }
        rowsBits[r] = bits;
        rowsData[r] = new Uint8Array(live[r].data);
      }

      const pivotRowForCol = new Int32Array(m).fill(-1);
      const deadline = Date.now() + 30;
      let row = 0;
      for (let col = 0; col < m && row < live.length; col++) {
        if ((col & 15) === 0 && Date.now() > deadline) return 0;
        const w = col >>> 5;
        const mask = 1 << (col & 31);
        let piv = -1;
        for (let r = row; r < live.length; r++) {
          if ((rowsBits[r][w] & mask) !== 0) {
            piv = r;
            break;
          }
        }
        if (piv === -1) continue;

        if (piv !== row) {
          const tb = rowsBits[row];
          rowsBits[row] = rowsBits[piv];
          rowsBits[piv] = tb;
          const td = rowsData[row];
          rowsData[row] = rowsData[piv];
          rowsData[piv] = td;
        }

        pivotRowForCol[col] = row;
        const pBits = rowsBits[row];
        const pData = rowsData[row];

        for (let r = 0; r < live.length; r++) {
          if (r === row) continue;
          if ((rowsBits[r][w] & mask) !== 0) {
            const rBits = rowsBits[r];
            for (let k = 0; k < words; k++) rBits[k] ^= pBits[k];
            xorInto(rowsData[r], pData);
          }
        }
        row++;
      }

      for (let col = 0; col < m; col++) {
        if (pivotRowForCol[col] === -1) return 0;
      }

      let solvedNow = 0;
      for (let col = 0; col < m; col++) {
        const r = pivotRowForCol[col];
        const vIdx = remVars[col];
        if (this.solved[vIdx] === null) {
          this.solved[vIdx] = rowsData[r];
          this.solvedCount++;
          solvedNow++;
        }
      }
      if (this.solvedCount >= this.K) {
        this.complete = true;
      }
      return solvedNow;
    }

    assemble() {
      if (!this.complete) return null;
      const out = new Uint8Array(this.totalLen);
      let offset = 0;
      for (let i = 0; i < this.K; i++) {
        const b = this.solved[i];
        const len = Math.min(this.blockSize, this.totalLen - offset);
        if (len > 0) {
          out.set(b.subarray(0, len), offset);
          offset += len;
        }
      }
      return out;
    }

    getBlockStatusBitmap() {
      const map = new Uint8Array(this.K);
      if (this._useOFG) {
        for (let i = 0; i < this.K; i++) {
          if (this.solved[i] !== null || this._pivots[i] !== null) map[i] = 2;
        }
        return map;
      }
      for (let i = 0; i < this.K; i++) {
        if (this.solved[i] !== null) map[i] = 2;
        else if (this.varToEqs[i].size > 0) map[i] = 1;
      }
      return map;
    }
  }

  Glaze.Fountain = {
    OFG_MAX_K,
    splitmix32,
    xorshift32,
    pickCoprimeStride,
    pickCoprimeStride2,
    xorInto,
    frameBlockIndices,
    FountainEncoder,
    FountainDecoder,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
