(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  // Solve linear system A x = b (real numbers) by Gaussian elimination.
  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      }
      if (Math.abs(M[piv][col]) < 1e-12) return null;
      if (piv !== col) { const t = M[col]; M[col] = M[piv]; M[piv] = t; }
      const inv = 1 / M[col][col];
      for (let j = col; j <= n; j++) M[col][j] *= inv;
      for (let r = 0; r < n; r++) {
        if (r === col || M[r][col] === 0) continue;
        const f = M[r][col];
        for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
      }
    }
    return M.map((row) => row[n]);
  }

  // Homography mapping unit square corners (0,0)(1,0)(1,1)(0,1) to quad
  // points given as [TL, TR, BR, BL] each [x,y]. Returns 3x3 (row-major).
  function homographyFromQuad(quad) {
    const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i];
      const [X, Y] = quad[i];
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
    }
    const h = solveLinear(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function applyH(H, x, y) {
    const d = H[6] * x + H[7] * y + H[8];
    return [
      (H[0] * x + H[1] * y + H[2]) / d,
      (H[3] * x + H[4] * y + H[5]) / d,
    ];
  }

  function invert3(H) {
    const [a, b, c, d, e, f, g, h, i] = H;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    const s = 1 / det;
    return [
      A * s, (c * h - b * i) * s, (b * f - c * e) * s,
      B * s, (a * i - c * g) * s, (c * d - a * f) * s,
      C * s, (b * g - a * h) * s, (a * e - b * d) * s,
    ];
  }

  // Split a quad (given by overall corners) into `lanes` vertical slices.
  // Returns array of lane quads, perspective-correct via homography.
  function splitQuad(quad, lanes, laneIndex) {
    const H = homographyFromQuad(quad);
    if (!H) return null;
    const x0 = laneIndex / lanes;
    const x1 = (laneIndex + 1) / lanes;
    return [
      applyH(H, x0, 0), applyH(H, x1, 0),
      applyH(H, x1, 1), applyH(H, x0, 1),
    ];
  }

  function pixelAt(img, x, y) {
    const xi = Math.max(0, Math.min(img.width - 1, Math.round(x)));
    const yi = Math.max(0, Math.min(img.height - 1, Math.round(y)));
    const o = (yi * img.width + xi) * 4;
    return [img.data[o], img.data[o + 1], img.data[o + 2]];
  }

  // Average a small patch around (x,y). Radius ~ cell size dependent; caller
  // passes radius in px (default 1).
  function samplePatch(img, x, y, radius) {
    radius = radius == null ? 1 : radius;
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const p = pixelAt(img, x + dx, y + dy);
        r += p[0]; g += p[1]; b += p[2]; n++;
      }
    }
    return [r / n, g / n, b / n];
  }

  // Otsu threshold over a luminance histogram (adaptive: works when the
  // screen is dim, where a fixed threshold finds nothing at all).
  function otsuThreshold(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = -1, bestT = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; bestT = t; }
    }
    return bestT;
  }

  // Auto-detect a bright-framed quad (sender frames have a white ring).
  // Adaptive Otsu threshold on a 2x-downsampled luminance grid, largest
  // connected bright component (ignores lamps/windows elsewhere in the
  // room), then extreme-point corners of that component.
  // img: {width,height,data(RGBA)}. Returns [TL,TR,BR,BL] px or null.
  // Optional thresh overrides the adaptive threshold.
  function autoDetectQuad(img, threshOverride) {
    const w = img.width, h = img.height, data = img.data;
    const step = 2;
    const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
    const lum = new Uint8Array(gw * gh);
    const hist = new Int32Array(256);
    for (let gy = 0; gy < gh; gy++) {
      const rowOff = (gy * step) * w * 4;
      for (let gx = 0; gx < gw; gx++) {
        const o = rowOff + (gx * step) * 4;
        const v = Math.round(0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]);
        lum[gy * gw + gx] = v;
        hist[v]++;
      }
    }
    const total = gw * gh;
    // If even the brightest pixels are dim, there is no usable screen.
    let p99 = 0, seen = 0;
    for (let i = 255; i >= 0 && p99 === 0; i--) {
      seen += hist[i];
      if (seen >= total * 0.01) p99 = i;
    }
    if (p99 < 55) return null;
    const thresh = threshOverride != null ? threshOverride : otsuThreshold(hist, total);
    const mask = new Uint8Array(total);
    for (let i = 0; i < total; i++) mask[i] = lum[i] > thresh ? 1 : 0;

    // Largest 4-connected component (iterative flood fill).
    const label = new Int32Array(total).fill(-1);
    let bestLabel = -1, bestSize = 0;
    const stack = [];
    for (let s = 0; s < total; s++) {
      if (!mask[s] || label[s] !== -1) continue;
      let size = 0;
      stack.length = 0;
      stack.push(s);
      label[s] = s;
      while (stack.length) {
        const cur = stack.pop();
        size++;
        const cx = cur % gw, cy = (cur / gw) | 0;
        const nb = [];
        if (cx > 0) nb.push(cur - 1);
        if (cx < gw - 1) nb.push(cur + 1);
        if (cy > 0) nb.push(cur - gw);
        if (cy < gh - 1) nb.push(cur + gw);
        for (const n of nb) {
          if (mask[n] && label[n] === -1) { label[n] = s; stack.push(n); }
        }
      }
      if (size > bestSize) { bestSize = size; bestLabel = s; }
    }
    if (bestLabel === -1 || bestSize < total * 0.02) return null;

    // Extreme points of the largest component.
    let TL = null, TR = null, BR = null, BL = null;
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        if (label[gy * gw + gx] !== bestLabel) continue;
        const p = [gx * step, gy * step];
        if (!TL || p[0] + p[1] < TL[0] + TL[1]) TL = p;
        if (!BR || p[0] + p[1] > BR[0] + BR[1]) BR = p;
        if (!TR || p[0] - p[1] > TR[0] - TR[1]) TR = p;
        if (!BL || p[0] - p[1] < BL[0] - BL[1]) BL = p;
      }
    }
    if (!TL) return null;
    const quad = [TL, TR, BR, BL];
    // Sanity: shoelace area should cover a decent part of the frame,
    // but not essentially all of it (that means no screen boundary found).
    let cross = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      cross += a[0] * b[1] - b[0] * a[1];
    }
    const area = Math.abs(cross) / 2;
    if (area < 0.04 * w * h || area > 0.96 * w * h) return null;
    return quad;
  }

  // Warp srcImg into a fresh camW x camH image such that src's unit square
  // lands on `quad` (px in camera coords). Used by the simulator/test rig.
  // opts: {noise (0..~30 per-channel gaussian-ish), brightness 0..1.5, seed,
  //        banding 0..0.6 (PWM/rolling-shutter row gain stripes),
  //        vignette 0..0.6 (radial falloff toward frame edges)}
  function simulateCamera(srcImg, quad, camW, camH, opts) {
    opts = opts || {};
    const H = homographyFromQuad(quad);
    if (!H) return null;
    const Hinv = invert3(H);
    if (!Hinv) return null;
    const out = { width: camW, height: camH, data: new Uint8ClampedArray(camW * camH * 4) };
    const bright = opts.brightness == null ? 1 : opts.brightness;
    const noise = opts.noise || 0;
    let seed = (opts.seed == null ? 1234567 : opts.seed) >>> 0;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let y = 0; y < camH; y++) {
      for (let x = 0; x < camW; x++) {
        const o = (y * camW + x) * 4;
        // Dark room background with slight gradient.
        let r = 18 + (x / camW) * 20, g = 18 + (y / camH) * 16, b = 24;
        const [u, v] = applyH(Hinv, x, y);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          const sx = u * (srcImg.width - 1);
          const sy = v * (srcImg.height - 1);
          // Bilinear sample
          const x0 = Math.floor(sx), y0 = Math.floor(sy);
          const x1 = Math.min(srcImg.width - 1, x0 + 1);
          const y1 = Math.min(srcImg.height - 1, y0 + 1);
          const fx = sx - x0, fy = sy - y0;
          const px = (xx, yy) => {
            const oo = (yy * srcImg.width + xx) * 4;
            return [srcImg.data[oo], srcImg.data[oo + 1], srcImg.data[oo + 2]];
          };
          const c00 = px(x0, y0), c10 = px(x1, y0), c01 = px(x0, y1), c11 = px(x1, y1);
          let gain = bright;
          if (opts.banding) gain *= 1 - opts.banding * (0.5 + 0.5 * Math.sin(y / 9.0));
          if (opts.vignette) {
            const ndx = (x - camW / 2) / (camW / 2), ndy = (y - camH / 2) / (camH / 2);
            gain *= 1 - opts.vignette * Math.min(1, (ndx * ndx + ndy * ndy) * 0.55);
          }
          for (let ch = 0; ch < 3; ch++) {
            let val = (
              c00[ch] * (1 - fx) * (1 - fy) + c10[ch] * fx * (1 - fy) +
              c01[ch] * (1 - fx) * fy + c11[ch] * fx * fy);
            val *= gain;
            if (noise) val += (rand() + rand() + rand() - 1.5) * noise;
            if (ch === 0) r = val; else if (ch === 1) g = val; else b = val;
          }
        } else if (noise) {
          r += (rand() - 0.5) * noise; g += (rand() - 0.5) * noise; b += (rand() - 0.5) * noise;
        }
        out.data[o] = Math.max(0, Math.min(255, r));
        out.data[o + 1] = Math.max(0, Math.min(255, g));
        out.data[o + 2] = Math.max(0, Math.min(255, b));
        out.data[o + 3] = 255;
      }
    }
    return out;
  }

  Glaze.Homography = {
    solveLinear, homographyFromQuad, applyH, invert3,
    splitQuad, pixelAt, samplePatch, autoDetectQuad, simulateCamera,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
