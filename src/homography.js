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

  // Homography mapping unit square corners (0,0)(1,0)(1,1)(0,1) to quad [TL, TR, BR, BL].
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

  function samplePatch(img, x, y, radius) {
    radius = radius == null ? 1 : radius;
    const w = img.width, h = img.height, data = img.data;
    const cx = Math.round(x), cy = Math.round(y);
    let r = 0, g = 0, b = 0, n = 0;
    const y0 = Math.max(0, cy - radius), y1 = Math.min(h - 1, cy + radius);
    const x0 = Math.max(0, cx - radius), x1 = Math.min(w - 1, cx + radius);
    for (let yy = y0; yy <= y1; yy++) {
      let o = (yy * w + x0) * 4;
      for (let xx = x0; xx <= x1; xx++, o += 4) {
        r += data[o]; g += data[o + 1]; b += data[o + 2]; n++;
      }
    }
    return n > 0 ? [r / n, g / n, b / n] : [0, 0, 0];
  }

  // ---- Real-time 4-corner 1:1:3:1:1 fiducial finder detector ----
  function checkRatio(c) {
    const tot = c[0] + c[1] + c[2] + c[3] + c[4];
    if (tot < 10) return false;
    const u = tot / 7;
    const tol = u * 0.58;
    return Math.abs(c[0] - u) < tol &&
           Math.abs(c[1] - u) < tol &&
           Math.abs(c[2] - 3 * u) < tol * 1.6 &&
           Math.abs(c[3] - u) < tol &&
           Math.abs(c[4] - u) < tol;
  }

  function isValidConvexQuad(pts, minArea) {
    let crossSign = 0;
    let area2 = 0;
    let minEdge = Infinity, maxEdge = 0;
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) & 3];
      const c = pts[(i + 2) & 3];
      const dx1 = b[0] - a[0], dy1 = b[1] - a[1];
      const dx2 = c[0] - b[0], dy2 = c[1] - b[1];
      const cr = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(cr) < 1e-3) return 0;
      const s = cr > 0 ? 1 : -1;
      if (crossSign === 0) crossSign = s;
      else if (crossSign !== s) return 0;
      const e = Math.hypot(dx1, dy1);
      if (e < minEdge) minEdge = e;
      if (e > maxEdge) maxEdge = e;
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    const area = Math.abs(area2) * 0.5;
    if (area < minArea) return 0;
    if (minEdge <= 0 || maxEdge / minEdge > 4.5) return 0;
    return area;
  }

  function refineFinderCenter(gray, w, h, cx2, cy2, mod2, ds) {
    const cx = cx2 * ds;
    const cy = cy2 * ds;
    const mod = mod2 * ds;
    const rad = Math.max(8, Math.round(mod * 4.0));
    const wx0 = Math.max(0, Math.floor(cx - rad));
    const wx1 = Math.min(w - 1, Math.ceil(cx + rad));
    const wy0 = Math.max(0, Math.floor(cy - rad));
    const wy1 = Math.min(h - 1, Math.ceil(cy + rad));
    let lo = 255, hi = 0;
    for (let y = wy0; y <= wy1; y += 2) {
      const ro = y * w;
      for (let x = wx0; x <= wx1; x += 2) {
        const v = gray[ro + x];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (hi - lo < 18) return [cx, cy];
    const thr = (lo + hi) * 0.5;
    const ix = Math.max(0, Math.min(w - 1, Math.round(cx)));
    const iy = Math.max(0, Math.min(h - 1, Math.round(cy)));
    if (gray[iy * w + ix] >= thr) return [cx, cy];

    const maxStep = Math.ceil(mod * 2.5);
    const minCore = mod * 1.6;
    const maxCore = mod * 4.4;

    let sumX = 0, cntX = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const y = iy + dy;
      if (y < 0 || y >= h) continue;
      const ro = y * w;
      let x = ix;
      let steps = 0;
      while (x > 0 && gray[ro + x] < thr && steps < maxStep) { x--; steps++; }
      if (gray[ro + x] < thr || x + 1 >= w) continue;
      const lv0 = gray[ro + x], lv1 = gray[ro + x + 1];
      const lx = x + (lv0 === lv1 ? 0.5 : (lv0 - thr) / (lv0 - lv1));

      x = ix;
      steps = 0;
      while (x < w - 1 && gray[ro + x] < thr && steps < maxStep) { x++; steps++; }
      if (gray[ro + x] < thr || x - 1 < 0) continue;
      const rv0 = gray[ro + x - 1], rv1 = gray[ro + x];
      const rx = (x - 1) + (rv0 === rv1 ? 0.5 : (rv0 - thr) / (rv0 - rv1));

      const span = rx - lx;
      if (span >= minCore && span <= maxCore) {
        sumX += (lx + rx) * 0.5;
        cntX++;
      }
    }

    let sumY = 0, cntY = 0;
    for (let dx = -2; dx <= 2; dx++) {
      const x = ix + dx;
      if (x < 0 || x >= w) continue;
      let y = iy;
      let steps = 0;
      while (y > 0 && gray[y * w + x] < thr && steps < maxStep) { y--; steps++; }
      if (gray[y * w + x] < thr || y + 1 >= h) continue;
      const tv0 = gray[y * w + x], tv1 = gray[(y + 1) * w + x];
      const ty = y + (tv0 === tv1 ? 0.5 : (tv0 - thr) / (tv0 - tv1));

      y = iy;
      steps = 0;
      while (y < h - 1 && gray[y * w + x] < thr && steps < maxStep) { y++; steps++; }
      if (gray[y * w + x] < thr || y - 1 < 0) continue;
      const bv0 = gray[(y - 1) * w + x], bv1 = gray[y * w + x];
      const by = (y - 1) + (bv0 === bv1 ? 0.5 : (bv0 - thr) / (bv0 - bv1));

      const span = by - ty;
      if (span >= minCore && span <= maxCore) {
        sumY += (ty + by) * 0.5;
        cntY++;
      }
    }

    if (cntX >= 3 && cntY >= 3) {
      const rx = sumX / cntX;
      const ry = sumY / cntY;
      if (Math.hypot(rx - cx, ry - cy) < mod * 1.5) return [rx, ry];
    }
    return [cx, cy];
  }

  function detectFinderQuad(img, prevQuad) {
    const w = img.width, h = img.height, data = img.data;
    if (w < 40 || h < 40) return null;

    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
    }

    const ds = Math.max(w, h) > 640 ? 2 : 1;
    const w2 = ds === 2 ? (w >> 1) : w;
    const h2 = ds === 2 ? (h >> 1) : h;
    let g2 = gray;
    if (ds === 2) {
      g2 = new Uint8Array(w2 * h2);
      for (let y = 0; y < h2; y++) {
        const sy0 = (y << 1) * w;
        const sy1 = sy0 + w;
        const dy = y * w2;
        for (let x = 0; x < w2; x++) {
          const sx = x << 1;
          g2[dy + x] = (gray[sy0 + sx] + gray[sy0 + sx + 1] + gray[sy1 + sx] + gray[sy1 + sx + 1]) >> 2;
        }
      }
    }

    // Fast integral-image local adaptive mean threshold on g2.
    // Unlike block min/max, a bright room lamp or window near a corner
    // cannot pull a dim white finder ring above threshold.
    const iw = w2 + 1;
    const integ = new Uint32Array(iw * (h2 + 1));
    for (let y = 0; y < h2; y++) {
      let rowSum = 0;
      const go = y * w2;
      const io = (y + 1) * iw;
      const ip = y * iw;
      for (let x = 0; x < w2; x++) {
        rowSum += g2[go + x];
        integ[io + x + 1] = integ[ip + x + 1] + rowSum;
      }
    }
    const R = Math.max(12, Math.round(Math.min(w2, h2) * 0.08));

    function isDark2(x, y) {
      const x0 = x > R ? x - R : 0;
      const x1 = x + R + 1 < w2 ? x + R + 1 : w2;
      const y0 = y > R ? y - R : 0;
      const y1 = y + R + 1 < h2 ? y + R + 1 : h2;
      const sum = integ[y1 * iw + x1] - integ[y0 * iw + x1] - integ[y1 * iw + x0] + integ[y0 * iw + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      return g2[y * w2 + x] < mean - 5;
    }

    function crossCheckVert(cx, startY, maxRun, origTot) {
      const c = [0, 0, 0, 0, 0];
      let y = startY;
      while (y >= 0 && isDark2(cx, y)) { c[2]++; y--; }
      if (y < 0 || c[2] > maxRun * 1.6) return null;
      while (y >= 0 && !isDark2(cx, y) && c[1] <= maxRun) { c[1]++; y--; }
      if (y < 0 || c[1] > maxRun) return null;
      while (y >= 0 && isDark2(cx, y) && c[0] <= maxRun) { c[0]++; y--; }
      if (c[0] === 0 || c[0] > maxRun) return null;
      y = startY + 1;
      while (y < h2 && isDark2(cx, y)) { c[2]++; y++; }
      if (y >= h2 || c[2] > maxRun * 2.5) return null;
      while (y < h2 && !isDark2(cx, y) && c[3] <= maxRun) { c[3]++; y++; }
      if (y >= h2 || c[3] > maxRun) return null;
      while (y < h2 && isDark2(cx, y) && c[4] <= maxRun) { c[4]++; y++; }
      if (c[4] === 0 || c[4] > maxRun) return null;
      const tot = c[0] + c[1] + c[2] + c[3] + c[4];
      if (Math.abs(tot - origTot) > origTot * 0.5) return null;
      if (!checkRatio(c)) return null;
      return { y: y - c[4] - c[3] - c[2] / 2, mod: tot / 7 };
    }

    function crossCheckHoriz(cy, startX, maxRun, origTot) {
      const c = [0, 0, 0, 0, 0];
      let x = startX;
      while (x >= 0 && isDark2(x, cy)) { c[2]++; x--; }
      if (x < 0) return null;
      while (x >= 0 && !isDark2(x, cy) && c[1] <= maxRun) { c[1]++; x--; }
      if (x < 0 || c[1] > maxRun) return null;
      while (x >= 0 && isDark2(x, cy) && c[0] <= maxRun) { c[0]++; x--; }
      if (c[0] === 0 || c[0] > maxRun) return null;
      x = startX + 1;
      while (x < w2 && isDark2(x, cy)) { c[2]++; x++; }
      if (x >= w2) return null;
      while (x < w2 && !isDark2(x, cy) && c[3] <= maxRun) { c[3]++; x++; }
      if (x >= w2 || c[3] > maxRun) return null;
      while (x < w2 && isDark2(x, cy) && c[4] <= maxRun) { c[4]++; x++; }
      if (c[4] === 0 || c[4] > maxRun) return null;
      const tot = c[0] + c[1] + c[2] + c[3] + c[4];
      if (Math.abs(tot - origTot) > origTot * 0.5) return null;
      if (!checkRatio(c)) return null;
      return { x: x - c[4] - c[3] - c[2] / 2, mod: tot / 7 };
    }

    function checkDiag(cx, cy, maxRun) {
      for (const [dx, dy] of [[1, 1], [1, -1]]) {
        const c = [0, 0, 0, 0, 0];
        let x = cx, y = cy;
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && isDark2(x, y)) { c[2]++; x -= dx; y -= dy; }
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && !isDark2(x, y) && c[1] <= maxRun) { c[1]++; x -= dx; y -= dy; }
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && isDark2(x, y) && c[0] <= maxRun) { c[0]++; x -= dx; y -= dy; }
        x = cx + dx; y = cy + dy;
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && isDark2(x, y)) { c[2]++; x += dx; y += dy; }
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && !isDark2(x, y) && c[3] <= maxRun) { c[3]++; x += dx; y += dy; }
        while (x >= 0 && y >= 0 && x < w2 && y < h2 && isDark2(x, y) && c[4] <= maxRun) { c[4]++; x += dx; y += dy; }
        if (!checkRatio(c)) return false;
      }
      return true;
    }

    function scanRegion(rx0, ry0, rx1, ry1, yStep) {
      const sx0 = Math.max(0, Math.floor(rx0));
      const sy0 = Math.max(0, Math.floor(ry0));
      const sx1 = Math.min(w2, Math.ceil(rx1));
      const sy1 = Math.min(h2, Math.ceil(ry1));
      const clusters = [];
      for (let y = sy0; y < sy1; y += yStep) {
        const c = [0, 0, 0, 0, 0];
        let state = 0;
        for (let x = sx0; x < sx1; x++) {
          if (isDark2(x, y)) {
            if ((state & 1) === 1) state++;
            c[state]++;
          } else {
            if ((state & 1) === 0) {
              if (state === 4) {
                if (checkRatio(c)) {
                  const tot = c[0] + c[1] + c[2] + c[3] + c[4];
                  const cx0 = x - c[4] - c[3] - c[2] / 2;
                  const icx = Math.max(0, Math.min(w2 - 1, Math.round(cx0)));
                  const v = crossCheckVert(icx, y, c[2], tot);
                  if (v) {
                    const icy = Math.max(0, Math.min(h2 - 1, Math.round(v.y)));
                    const hz = crossCheckHoriz(icy, icx, c[2], tot);
                    if (hz) {
                      const ihx = Math.max(0, Math.min(w2 - 1, Math.round(hz.x)));
                      if (checkDiag(ihx, icy, Math.ceil(c[2] * 1.4))) {
                        const mod = (tot / 7 + v.mod + hz.mod) / 3;
                        let merged = false;
                        for (let i = 0; i < clusters.length; i++) {
                          const cl = clusters[i];
                          if (Math.hypot(cl.x - hz.x, cl.y - v.y) < Math.max(mod * 2, cl.mod * 2)) {
                            const n = cl.count + 1;
                            cl.x = (cl.x * cl.count + hz.x) / n;
                            cl.y = (cl.y * cl.count + v.y) / n;
                            cl.mod = (cl.mod * cl.count + mod) / n;
                            cl.count = n;
                            merged = true;
                            break;
                          }
                        }
                        if (!merged) clusters.push({ x: hz.x, y: v.y, mod, count: 1 });
                      }
                    }
                  }
                }
                c[0] = c[2]; c[1] = c[3]; c[2] = c[4]; c[3] = 1; c[4] = 0;
                state = 3;
              } else {
                state++;
                c[state]++;
              }
            } else {
              c[state]++;
            }
          }
        }
      }
      clusters.sort((a, b) => b.count - a.count);
      return clusters;
    }

    // Tracking fast-path: scan small ROI around each previous corner.
    if (prevQuad && prevQuad.length === 4) {
      const half = Math.round(48 / ds);
      const tracked = [];
      let ok = true;
      for (let i = 0; i < 4; i++) {
        const px = prevQuad[i][0] / ds;
        const py = prevQuad[i][1] / ds;
        const cls = scanRegion(px - half, py - half, px + half, py + half, 1);
        if (!cls.length) { ok = false; break; }
        tracked.push(cls[0]);
      }
      if (ok) {
        let minM = Infinity, maxM = 0;
        for (const t of tracked) { if (t.mod < minM) minM = t.mod; if (t.mod > maxM) maxM = t.mod; }
        let distinct = true;
        for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
          if (Math.hypot(tracked[i].x - tracked[j].x, tracked[i].y - tracked[j].y) < minM * 4) distinct = false;
        }
        const pts = tracked.map((t) => [t.x, t.y]);
        if (distinct && maxM / Math.max(0.5, minM) <= 2.6 && isValidConvexQuad(pts, 0.015 * w2 * h2) > 0) {
          const quad = tracked.map((t) => refineFinderCenter(gray, w, h, t.x, t.y, t.mod, ds));
          const modPx = tracked.reduce((a, t) => a + t.mod, 0) * 0.25 * ds;
          return { quad, modPx };
        }
      }
    }

    // Full-frame scan fallback.
    const clusters = scanRegion(0, 0, w2, h2, 2);
    if (clusters.length < 4) return null;

    const top = clusters.slice(0, 8);
    let bestScore = -1;
    let bestQuad2 = null;
    const minArea = 0.015 * w2 * h2;
    for (let i = 0; i < top.length - 3; i++) {
      for (let j = i + 1; j < top.length - 2; j++) {
        for (let k = j + 1; k < top.length - 1; k++) {
          for (let l = k + 1; l < top.length; l++) {
            const set = [top[i], top[j], top[k], top[l]];
            let minM = Infinity, maxM = 0, cntSum = 0;
            for (const c of set) {
              if (c.mod < minM) minM = c.mod;
              if (c.mod > maxM) maxM = c.mod;
              cntSum += c.count;
            }
            if (maxM / Math.max(0.5, minM) > 2.6) continue;
            const cx = (set[0].x + set[1].x + set[2].x + set[3].x) * 0.25;
            const cy = (set[0].y + set[1].y + set[2].y + set[3].y) * 0.25;
            set.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
            const pts = set.map((c) => [c.x, c.y]);
            const area = isValidConvexQuad(pts, minArea);
            if (area <= 0) continue;
            const score = cntSum * Math.sqrt(area);
            if (score > bestScore) {
              bestScore = score;
              bestQuad2 = set;
            }
          }
        }
      }
    }
    if (!bestQuad2) return null;

    const quad = bestQuad2.map((c) => refineFinderCenter(gray, w, h, c.x, c.y, c.mod, ds));
    const modPx = bestQuad2.reduce((a, c) => a + c.mod, 0) * 0.25 * ds;
    return { quad, modPx };
  }

  function autoDetectQuad(img, prevQuad) {
    const det = detectFinderQuad(img, prevQuad);
    return det ? det.quad : null;
  }

  // Warp srcImg into a fresh camW x camH image such that src's unit square
  // lands on `quad` (px in camera coords). Used by the simulator/test rig.
  // opts: {noise, brightness, seed, banding, vignette, glare, crosstalk, blur}
  function simulateCamera(srcImg, quad, camW, camH, opts) {
    opts = opts || {};
    const H = homographyFromQuad(quad);
    if (!H) return null;
    const Hinv = invert3(H);
    if (!Hinv) return null;
    const out = { width: camW, height: camH, data: new Uint8ClampedArray(camW * camH * 4) };
    const bright = opts.brightness == null ? 1 : opts.brightness;
    const noise = opts.noise || 0;
    const glare = opts.glare || 0;
    const crosstalk = opts.crosstalk || 0;
    let seed = (opts.seed == null ? 1234567 : opts.seed) >>> 0;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const sw = srcImg.width, sh = srcImg.height, sdata = srcImg.data;
    for (let y = 0; y < camH; y++) {
      for (let x = 0; x < camW; x++) {
        const o = (y * camW + x) * 4;
        let r = 18 + (x / camW) * 20, g = 18 + (y / camH) * 16, b = 24;
        const [u, v] = applyH(Hinv, x, y);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          const sx = u * (sw - 1);
          const sy = v * (sh - 1);
          const x0 = Math.floor(sx), y0 = Math.floor(sy);
          const x1 = Math.min(sw - 1, x0 + 1);
          const y1 = Math.min(sh - 1, y0 + 1);
          const fx = sx - x0, fy = sy - y0;
          const o00 = (y0 * sw + x0) * 4, o10 = (y0 * sw + x1) * 4;
          const o01 = (y1 * sw + x0) * 4, o11 = (y1 * sw + x1) * 4;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy, w11 = fx * fy;
          let c0 = sdata[o00] * w00 + sdata[o10] * w10 + sdata[o01] * w01 + sdata[o11] * w11;
          let c1 = sdata[o00 + 1] * w00 + sdata[o10 + 1] * w10 + sdata[o01 + 1] * w01 + sdata[o11 + 1] * w11;
          let c2 = sdata[o00 + 2] * w00 + sdata[o10 + 2] * w10 + sdata[o01 + 2] * w01 + sdata[o11 + 2] * w11;
          if (crosstalk) {
            const k = typeof crosstalk === 'number' ? crosstalk : 1;
            const r0 = Math.pow(Math.max(0, c0) / 255, 2.0);
            const g0 = Math.pow(Math.max(0, c1) / 255, 2.0);
            const b0 = Math.pow(Math.max(0, c2) / 255, 2.0);
            const rm = ((0.85 * r0 + 0.12 * g0 + 0.05 * b0) * 1.08) * 255;
            const gm = ((0.08 * r0 + 0.84 * g0 + 0.10 * b0) * 0.96) * 255;
            const bm = ((0.05 * r0 + 0.14 * g0 + 0.78 * b0) * 0.85) * 255;
            c0 = c0 * (1 - k) + rm * k;
            c1 = c1 * (1 - k) + gm * k;
            c2 = c2 * (1 - k) + bm * k;
          }
          let gain = bright;
          if (opts.banding) gain *= 1 - opts.banding * (0.5 + 0.5 * Math.sin(y / 9.0));
          if (opts.vignette) {
            const ndx = (x - camW / 2) / (camW / 2), ndy = (y - camH / 2) / (camH / 2);
            gain *= 1 - opts.vignette * Math.min(1, (ndx * ndx + ndy * ndy) * 0.55);
          }
          r = c0 * gain + glare + (noise ? (rand() + rand() + rand() - 1.5) * noise : 0);
          g = c1 * gain + glare + (noise ? (rand() + rand() + rand() - 1.5) * noise : 0);
          b = c2 * gain + glare + (noise ? (rand() + rand() + rand() - 1.5) * noise : 0);
        } else if (noise) {
          r += (rand() - 0.5) * noise;
          g += (rand() - 0.5) * noise;
          b += (rand() - 0.5) * noise;
        }
        out.data[o] = Math.max(0, Math.min(255, r));
        out.data[o + 1] = Math.max(0, Math.min(255, g));
        out.data[o + 2] = Math.max(0, Math.min(255, b));
        out.data[o + 3] = 255;
      }
    }

    if (opts.blur) {
      const src = out.data;
      const dst = new Uint8ClampedArray(src.length);
      for (let y = 0; y < camH; y++) {
        const y0 = Math.max(0, y - 1), y1 = Math.min(camH - 1, y + 1);
        for (let x = 0; x < camW; x++) {
          const x0 = Math.max(0, x - 1), x1 = Math.min(camW - 1, x + 1);
          let rr = 0, gg = 0, bb = 0, n = 0;
          for (let yy = y0; yy <= y1; yy++) {
            for (let xx = x0; xx <= x1; xx++) {
              const oo = (yy * camW + xx) * 4;
              rr += src[oo]; gg += src[oo + 1]; bb += src[oo + 2]; n++;
            }
          }
          const o = (y * camW + x) * 4;
          dst[o] = rr / n; dst[o + 1] = gg / n; dst[o + 2] = bb / n; dst[o + 3] = 255;
        }
      }
      out.data = dst;
    }

    return out;
  }

  Glaze.Homography = {
    solveLinear, homographyFromQuad, applyH, invert3,
    splitQuad, pixelAt, samplePatch, detectFinderQuad, autoDetectQuad, simulateCamera,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
