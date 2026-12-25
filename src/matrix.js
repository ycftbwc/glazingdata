(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  // 16-color extended palette (8 RGB cube corners + 8 bright-145 points).
  // White = index 7, Black = index 0.
  const PALETTE = [
    [0, 0, 0], [0, 0, 255], [0, 255, 0], [0, 255, 255],
    [255, 0, 0], [255, 0, 255], [255, 255, 0], [255, 255, 255],
    [145, 145, 145], [0, 145, 145], [145, 0, 145], [145, 145, 0],
    [0, 145, 255], [0, 255, 145], [145, 0, 255], [145, 145, 255],
  ];
  const css = (c) => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  const PALETTE_CSS = PALETTE.map(css);

  // 5 landscape square-cell profiles.
  const PROFILES = {
    XS: { id: 'XS', idx: 0, name: 'XS 36×14 — most forgiving', gridW: 36, gridH: 14 },
    S: { id: 'S', idx: 1, name: 'Small 48×20 — far / shaky', gridW: 48, gridH: 20 },
    M: { id: 'M', idx: 2, name: 'Medium 64×28', gridW: 64, gridH: 28 },
    L: { id: 'L', idx: 3, name: 'Large 84×38', gridW: 84, gridH: 38 },
    XL: { id: 'XL', idx: 4, name: 'XL 104×48 — close & steady', gridW: 104, gridH: 48 },
  };
  const PROFILE_LIST = [PROFILES.XS, PROFILES.S, PROFILES.M, PROFILES.L, PROFILES.XL];

  // 4 modulation rungs carried in the Golay(24,12) header.
  const MODES = {
    0: { id: 0, name: 'B/W', bpp: 1, palette: [[0, 0, 0], [255, 255, 255]] },
    1: { id: 1, name: '4-Color', bpp: 2, palette: [[0, 0, 0], [255, 255, 0], [255, 0, 255], [0, 255, 255]] },
    2: {
      id: 2, name: '8-Color', bpp: 3,
      palette: [
        [0, 0, 0], [0, 0, 255], [0, 255, 0], [0, 255, 255],
        [255, 0, 0], [255, 0, 255], [255, 255, 0], [255, 255, 255],
      ],
    },
    3: { id: 3, name: '16-Color', bpp: 4, palette: PALETTE },
  };

  const ECC_LEVELS = [
    { id: 0, name: 'Low', nsym: 16 },
    { id: 1, name: 'Balanced', nsym: 28 },
    { id: 2, name: 'High', nsym: 44 },
    { id: 3, name: 'Max', nsym: 64 },
  ];

  const HEADER_U0 = 0.20;
  const HEADER_U1 = 0.80;

  function capacityForMode(profile, mode) {
    const m = MODES[mode] || MODES[1];
    return Math.floor(profile.gridW * profile.gridH * m.bpp / 8);
  }
  function capacityBytes(profile) {
    return capacityForMode(profile, 3);
  }

  function frameParams(profileIdx, mode, eccIdx) {
    const profile = PROFILE_LIST[profileIdx] || PROFILE_LIST[1];
    const m = MODES[mode] || MODES[1];
    const ecc = ECC_LEVELS[eccIdx] || ECC_LEVELS[1];
    const cap = capacityForMode(profile, m.id);
    const maxNsym = Math.max(4, Math.floor((cap - 15) * 0.45) & ~1);
    const nsym = Math.min(ecc.nsym, maxNsym);
    const GF = Glaze.GF256;
    const hdrLen = Glaze.Protocol.FRAME_HEADER_LEN;
    const infoLen = GF.rsMaxPayloadForBudget(cap, nsym);
    const blockSize = Math.max(0, infoLen - hdrLen);
    const frameLen = blockSize > 0 ? GF.rsEncodedLength(blockSize + hdrLen, nsym) : 0;
    return { profile, profileIdx: profile.idx, mode: m.id, eccIdx: ecc.id, cap, nsym, blockSize, frameLen };
  }

  function layoutMetrics(profile) {
    const Q = 2, F = 7;
    const IW = profile.gridW + 4;
    const IH = profile.gridH + 16;
    const totalW = IW + 4;
    const totalH = IH + 4;
    return {
      Q, F, IW, IH, totalW, totalH,
      spanX: IW - 7,
      spanY: IH - 7,
      originX: Q + 3.5,
      originY: Q + 3.5,
      headerU0: HEADER_U0,
      headerU1: HEADER_U1,
    };
  }

  function frameAspect(profile) {
    const m = layoutMetrics(profile);
    return m.totalW / m.totalH;
  }
  const laneAspect = frameAspect;

  function calPalette(mode) {
    const m = MODES[mode] || MODES[1];
    return [[0, 0, 0], [255, 255, 255]].concat(m.palette);
  }

  function lerp(a, b, t) { return a + (b - a) * t; }
  function lerp3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function luminance(rgb) { return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]; }

  function readBits(bytes, bitPos, bpp) {
    let val = 0;
    for (let b = 0; b < bpp; b++) {
      const pos = bitPos + b;
      const bi = pos >> 3;
      const bit = bi < bytes.length ? ((bytes[bi] >> (7 - (pos & 7))) & 1) : 0;
      val = (val << 1) | bit;
    }
    return val;
  }

  function writeBits(bytes, bitPos, bpp, val) {
    for (let b = 0; b < bpp; b++) {
      const pos = bitPos + b;
      const bi = pos >> 3;
      if (bi >= bytes.length) return;
      if ((val >> (bpp - 1 - b)) & 1) bytes[bi] |= 1 << (7 - (pos & 7));
    }
  }

  // Draw the integer-module layer (background, 4 finders, pilots, data grid) into RGBA ImageData array.
  function fillModuleGrid(rgba, profile, wireBytes, mode) {
    const m = layoutMetrics(profile);
    const W = m.totalW, H = m.totalH;
    const mod = MODES[mode] || MODES[1];
    const pal = mod.palette;
    const Q = m.Q, IW = m.IW, IH = m.IH;

    // White background (quiet zone + separators).
    rgba.fill(255);

    const setPx = (mx, my, r, g, b) => {
      if (mx < 0 || my < 0 || mx >= W || my >= H) return;
      const o = (my * W + mx) * 4;
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255;
    };

    // 4 corner 7x7 finders (1:1:3:1:1 black-white-black-white-black).
    const corners = [
      [Q, Q],
      [Q + IW - 7, Q],
      [Q + IW - 7, Q + IH - 7],
      [Q, Q + IH - 7],
    ];
    for (const [fx, fy] of corners) {
      for (let dy = 0; dy < 7; dy++) {
        for (let dx = 0; dx < 7; dx++) {
          const edge = dx === 0 || dx === 6 || dy === 0 || dy === 6;
          const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
          const v = (edge || core) ? 0 : 255;
          setPx(fx + dx, fy + dy, v, v, v);
        }
      }
    }

    // Per-row B/W checkerboard pilots flanking the data grid.
    const gW = profile.gridW, gH = profile.gridH;
    for (let r = 0; r < gH; r++) {
      const my = Q + 8 + r;
      const odd = (r & 1) === 1;
      const l0 = odd ? 255 : 0;
      const l1 = odd ? 0 : 255;
      setPx(Q, my, l0, l0, l0);
      setPx(Q + 1, my, l1, l1, l1);
      setPx(Q + IW - 2, my, l1, l1, l1);
      setPx(Q + IW - 1, my, l0, l0, l0);
    }

    // Full-bleed 1x1 square data cells (no dark gaps that blur under defocus).
    const bpp = mod.bpp;
    let bitPos = 0;
    for (let r = 0; r < gH; r++) {
      const my = Q + 8 + r;
      for (let c = 0; c < gW; c++) {
        const val = readBits(wireBytes, bitPos, bpp);
        bitPos += bpp;
        const col = pal[val];
        setPx(Q + 2 + c, my, col[0], col[1], col[2]);
      }
    }
  }

  // Callback for fractional-module overlays: top/bottom Golay(24,12) headers + calibration strips.
  function overlayRects(w, h, profile, mode, eccIdx, cb) {
    const m = layoutMetrics(profile);
    const sx = w / m.totalW;
    const sy = h / m.totalH;
    const Q = m.Q, IH = m.IH;
    const cw = Glaze.Protocol.golayHeaderEncode({ profileIdx: profile.idx, mode, eccIdx });

    // Top (normal) and bottom (inverted) 24-bit Golay(24,12) header strips.
    const hx0 = m.originX + m.headerU0 * m.spanX;
    const hx1 = m.originX + m.headerU1 * m.spanX;
    const hCellW = (hx1 - hx0) / 24;
    for (let i = 0; i < 24; i++) {
      const bit = (cw >>> (23 - i)) & 1;
      const mx = hx0 + i * hCellW;
      const tv = bit ? 255 : 0;
      const bv = bit ? 0 : 255;
      cb(mx * sx, (Q + 2.1) * sy, hCellW * sx, 2.8 * sy, tv, tv, tv);
      cb(mx * sx, (Q + IH - 4.9) * sy, hCellW * sx, 2.8 * sy, bv, bv, bv);
    }

    // Top and bottom calibration strips (Black, White, ...mode palette).
    const cpal = calPalette(mode);
    const cCellW = (hx1 - hx0) / cpal.length;
    for (let i = 0; i < cpal.length; i++) {
      const col = cpal[i];
      const mx = hx0 + i * cCellW;
      cb(mx * sx, (Q + 5.3) * sy, cCellW * sx, 1.7 * sy, col[0], col[1], col[2]);
      cb(mx * sx, (Q + IH - 7.0) * sy, cCellW * sx, 1.7 * sy, col[0], col[1], col[2]);
    }
  }

  let _modCanvas = null;
  let _modCtx = null;
  let _modIm = null;

  function renderFrameCtx(ctx, x, y, w, h, wireBytes, profileIdx, mode, eccIdx) {
    const profile = PROFILE_LIST[profileIdx] || PROFILE_LIST[1];
    const m = layoutMetrics(profile);
    if (typeof document !== 'undefined') {
      if (!_modCanvas) {
        _modCanvas = document.createElement('canvas');
        _modCtx = _modCanvas.getContext('2d');
      }
      if (_modCanvas.width !== m.totalW || _modCanvas.height !== m.totalH) {
        _modCanvas.width = m.totalW;
        _modCanvas.height = m.totalH;
        _modIm = _modCtx.createImageData(m.totalW, m.totalH);
      }
      fillModuleGrid(_modIm.data, profile, wireBytes, mode);
      _modCtx.putImageData(_modIm, 0, 0);
      const prevSmooth = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(_modCanvas, x, y, w, h);
      ctx.imageSmoothingEnabled = prevSmooth;
    } else {
      const tmp = new Uint8ClampedArray(m.totalW * m.totalH * 4);
      fillModuleGrid(tmp, profile, wireBytes, mode);
      const sx = w / m.totalW, sy = h / m.totalH;
      for (let my = 0; my < m.totalH; my++) {
        for (let mx = 0; mx < m.totalW; mx++) {
          const o = (my * m.totalW + mx) * 4;
          ctx.fillStyle = 'rgb(' + tmp[o] + ',' + tmp[o + 1] + ',' + tmp[o + 2] + ')';
          ctx.fillRect(x + mx * sx, y + my * sy, sx + 0.5, sy + 0.5);
        }
      }
    }
    overlayRects(w, h, profile, mode, eccIdx, (rx, ry, rw, rh, r, g, b) => {
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
      ctx.fillRect(x + rx, y + ry, rw, rh);
    });
  }

  // Pure-JS rasterizer for tests and the loopback simulator.
  function rasterizeFrame(wPx, hPx, wireBytes, profileIdx, mode, eccIdx) {
    const profile = PROFILE_LIST[profileIdx] || PROFILE_LIST[1];
    const m = layoutMetrics(profile);
    const modRgba = new Uint8ClampedArray(m.totalW * m.totalH * 4);
    fillModuleGrid(modRgba, profile, wireBytes, mode);
    const img = { width: wPx, height: hPx, data: new Uint8ClampedArray(wPx * hPx * 4) };
    const d = img.data;
    for (let y = 0; y < hPx; y++) {
      const my = Math.min(m.totalH - 1, Math.floor((y + 0.5) * m.totalH / hPx));
      for (let x = 0; x < wPx; x++) {
        const mx = Math.min(m.totalW - 1, Math.floor((x + 0.5) * m.totalW / wPx));
        const so = (my * m.totalW + mx) * 4;
        const doff = (y * wPx + x) * 4;
        d[doff] = modRgba[so];
        d[doff + 1] = modRgba[so + 1];
        d[doff + 2] = modRgba[so + 2];
        d[doff + 3] = 255;
      }
    }
    overlayRects(wPx, hPx, profile, mode, eccIdx, (rx, ry, rw, rh, r, g, b) => {
      const x0 = Math.max(0, Math.floor(rx)), x1 = Math.min(wPx, Math.ceil(rx + rw));
      const y0 = Math.max(0, Math.floor(ry)), y1 = Math.min(hPx, Math.ceil(ry + rh));
      for (let yy = y0; yy < y1; yy++) {
        let o = (yy * wPx + x0) * 4;
        for (let xx = x0; xx < x1; xx++, o += 4) {
          d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
        }
      }
    });
    return img;
  }

  function sampleAtUV(img, Hg, H, u, v, wu, hv, maxR) {
    const p = Hg.applyH(H, u, v);
    let radius = 0;
    if (wu && hv) {
      const e = 0.01;
      const px = Hg.applyH(H, u + e, v);
      const py = Hg.applyH(H, u, v + e);
      const sx = Math.hypot(px[0] - p[0], px[1] - p[1]) / e;
      const sy = Math.hypot(py[0] - p[0], py[1] - p[1]) / e;
      const cellPx = Math.min(wu * sx, hv * sy);
      radius = Math.max(0, Math.min(maxR == null ? 3 : maxR, Math.round(cellPx * 0.20)));
    }
    return Hg.samplePatch(img, p[0], p[1], radius);
  }

  // Decode a Matrix v2 frame given the 4 detected finder centers (any cyclic order).
  // opts: { lastRot, smoothCalRefs, smoothMode }
  function sampleFrame(img, detectedQuad, opts) {
    opts = opts || {};
    const Hg = Glaze.Homography;
    const P = Glaze.Protocol;
    if (!detectedQuad || detectedQuad.length !== 4) return { ok: false, reason: 'quad' };

    const startRot = (opts.lastRot || 0) & 3;
    const rotOrder = [startRot];
    for (let i = 1; i < 4; i++) rotOrder.push((startRot + i) & 3);

    let bestHdr = null, bestRot = 0, bestQuad = null, bestH = null;
    const topL = new Float32Array(24);
    const botL = new Float32Array(24);
    const llrs = new Float32Array(24);
    const hStep = (HEADER_U1 - HEADER_U0) / 24;

    for (let ri = 0; ri < rotOrder.length; ri++) {
      const rot = rotOrder[ri];
      const rq = [
        detectedQuad[rot],
        detectedQuad[(rot + 1) & 3],
        detectedQuad[(rot + 2) & 3],
        detectedQuad[(rot + 3) & 3],
      ];
      const H = Hg.homographyFromQuad(rq);
      if (!H) continue;
      let tMin = 255, tMax = 0, bMin = 255, bMax = 0;
      for (let i = 0; i < 24; i++) {
        const u = lerp(HEADER_U0, HEADER_U1, (i + 0.5) / 24);
        const tl = luminance(sampleAtUV(img, Hg, H, u, 0.0, hStep, 0.06, 2));
        const bl = luminance(sampleAtUV(img, Hg, H, u, 1.0, hStep, 0.06, 2));
        topL[i] = tl;
        botL[i] = bl;
        if (tl < tMin) tMin = tl;
        if (tl > tMax) tMax = tl;
        if (bl < bMin) bMin = bl;
        if (bl > bMax) bMax = bl;
      }
      const tMid = (tMin + tMax) * 0.5;
      const bMid = (bMin + bMax) * 0.5;
      const tHalf = Math.max(8, (tMax - tMin) * 0.5);
      const bHalf = Math.max(8, (bMax - bMin) * 0.5);
      for (let i = 0; i < 24; i++) {
        llrs[i] = (topL[i] - tMid) / tHalf - (botL[i] - bMid) / bHalf;
      }
      const hdr = P.golayHeaderDecode(llrs);
      if (hdr && (!bestHdr || hdr.margin > bestHdr.margin)) {
        bestHdr = hdr;
        bestRot = rot;
        bestQuad = rq;
        bestH = H;
        if (ri === 0 && hdr.margin >= 2.0) break;
      }
    }

    if (!bestHdr) return { ok: false, reason: 'header' };

    const params = frameParams(bestHdr.profileIdx, bestHdr.mode, bestHdr.eccIdx);
    const profile = params.profile;
    const mod = MODES[params.mode];
    const m = layoutMetrics(profile);
    const invSpanX = 1 / m.spanX;
    const invSpanY = 1 / m.spanY;
    const cellWU = invSpanX;
    const cellHV = invSpanY;

    // Sample top & bottom calibration strips. Normalize each swatch against
    // the black reference plus the white separator row directly adjacent at
    // the SAME u coordinate so PWM row banding cancels even under 90° rotation!
    const cpal = calPalette(params.mode);
    const nCal = cpal.length;
    const cStep = (HEADER_U1 - HEADER_U0) / nCal;
    const topV = (m.Q + 6.15 - m.originY) * invSpanY;
    const topWV = (m.Q + 7.5 - m.originY) * invSpanY;
    const botV = (m.Q + m.IH - 6.15 - m.originY) * invSpanY;
    const botWV = (m.Q + m.IH - 7.5 - m.originY) * invSpanY;
    const uBlack = lerp(HEADER_U0, HEADER_U1, 0.5 / nCal);
    const bt = sampleAtUV(img, Hg, bestH, uBlack, topV, cStep, 1.5 * invSpanY, 1);
    const bb = sampleAtUV(img, Hg, bestH, uBlack, botV, cStep, 1.5 * invSpanY, 1);
    const calNormRefs = new Array(mod.palette.length);
    for (let k = 0; k < mod.palette.length; k++) {
      const u = lerp(HEADER_U0, HEADER_U1, (k + 2.5) / nCal);
      const st = sampleAtUV(img, Hg, bestH, u, topV, cStep, 1.5 * invSpanY, 1);
      const wt = sampleAtUV(img, Hg, bestH, u, topWV, cStep, 0.8 * invSpanY, 1);
      const sb = sampleAtUV(img, Hg, bestH, u, botV, cStep, 1.5 * invSpanY, 1);
      const wb = sampleAtUV(img, Hg, bestH, u, botWV, cStep, 0.8 * invSpanY, 1);
      calNormRefs[k] = [
        0.5 * ((st[0] - bt[0]) / Math.max(14, wt[0] - bt[0]) + (sb[0] - bb[0]) / Math.max(14, wb[0] - bb[0])),
        0.5 * ((st[1] - bt[1]) / Math.max(14, wt[1] - bt[1]) + (sb[1] - bb[1]) / Math.max(14, wb[1] - bb[1])),
        0.5 * ((st[2] - bt[2]) / Math.max(14, wt[2] - bt[2]) + (sb[2] - bb[2]) / Math.max(14, wb[2] - bb[2])),
      ];
    }

    let classifyRefs = calNormRefs;
    if (opts.smoothCalRefs && opts.smoothMode === params.mode &&
        opts.smoothCalRefs.length === calNormRefs.length) {
      classifyRefs = calNormRefs.map((cur, k) => [
        opts.smoothCalRefs[k][0] * 0.65 + cur[0] * 0.35,
        opts.smoothCalRefs[k][1] * 0.65 + cur[1] * 0.35,
        opts.smoothCalRefs[k][2] * 0.65 + cur[2] * 0.35,
      ]);
    }

    const gW = profile.gridW, gH = profile.gridH;
    const totalCells = gW * gH;
    const bytes = new Uint8Array(params.cap);
    const byteConf = new Float32Array(params.cap);
    byteConf.fill(1e9);

    const uL0 = (m.Q + 0.5 - m.originX) * invSpanX;
    const uL1 = (m.Q + 1.5 - m.originX) * invSpanX;
    const uR0 = (m.Q + m.IW - 1.5 - m.originX) * invSpanX;
    const uR1 = (m.Q + m.IW - 0.5 - m.originX) * invSpanX;
    const bpp = mod.bpp;
    const numColors = mod.palette.length;
    const confThr = params.mode === 0 ? 0.14 : 0.22;
    let lowConf = 0;
    let bitPos = 0;

    for (let r = 0; r < gH; r++) {
      const v = (m.Q + 8 + r + 0.5 - m.originY) * invSpanY;
      const odd = (r & 1) === 1;
      const pL0 = sampleAtUV(img, Hg, bestH, uL0, v, cellWU, cellHV, 2);
      const pL1 = sampleAtUV(img, Hg, bestH, uL1, v, cellWU, cellHV, 2);
      const pR0 = sampleAtUV(img, Hg, bestH, uR0, v, cellWU, cellHV, 2);
      const pR1 = sampleAtUV(img, Hg, bestH, uR1, v, cellWU, cellHV, 2);
      const B_L = odd ? pL1 : pL0;
      const W_L = odd ? pL0 : pL1;
      const B_R = odd ? pR0 : pR1;
      const W_R = odd ? pR1 : pR0;

      for (let c = 0; c < gW; c++) {
        const t = (c + 0.5) / gW;
        const B0 = lerp(B_L[0], B_R[0], t), B1 = lerp(B_L[1], B_R[1], t), B2 = lerp(B_L[2], B_R[2], t);
        const W0 = lerp(W_L[0], W_R[0], t), W1 = lerp(W_L[1], W_R[1], t), W2 = lerp(W_L[2], W_R[2], t);
        const u = (m.Q + 2 + c + 0.5 - m.originX) * invSpanX;
        const px = sampleAtUV(img, Hg, bestH, u, v, cellWU, cellHV, 3);
        const o0 = (px[0] - B0) / Math.max(14, W0 - B0);
        const o1 = (px[1] - B1) / Math.max(14, W1 - B1);
        const o2 = (px[2] - B2) / Math.max(14, W2 - B2);

        let sym, conf;
        if (params.mode === 0) {
          const yN = 0.299 * o0 + 0.587 * o1 + 0.114 * o2;
          sym = yN > 0.5 ? 1 : 0;
          conf = Math.abs(yN - 0.5);
        } else {
          let bestK = 0, bd = Infinity, sd = Infinity;
          for (let k = 0; k < numColors; k++) {
            const ref = classifyRefs[k];
            const d0 = o0 - ref[0], d1 = o1 - ref[1], d2 = o2 - ref[2];
            const dist = d0 * d0 + d1 * d1 + d2 * d2;
            if (dist < bd) { sd = bd; bd = dist; bestK = k; }
            else if (dist < sd) { sd = dist; }
          }
          sym = bestK;
          conf = Math.sqrt(sd) - Math.sqrt(bd);
        }

        if (conf < confThr) lowConf++;
        writeBits(bytes, bitPos, bpp, sym);
        const b0 = bitPos >> 3;
        const b1 = (bitPos + bpp - 1) >> 3;
        if (b0 < byteConf.length && conf < byteConf[b0]) byteConf[b0] = conf;
        if (b1 !== b0 && b1 < byteConf.length && conf < byteConf[b1]) byteConf[b1] = conf;
        bitPos += bpp;
      }
    }

    return {
      ok: true,
      rot: bestRot,
      quad: bestQuad,
      hdr: bestHdr,
      params,
      bytes,
      byteConf,
      calNormRefs,
      totalCells,
      lowConf,
      lowConfFrac: lowConf / totalCells,
    };
  }

  Glaze.Matrix = {
    PALETTE, PALETTE_CSS, PROFILES, PROFILE_LIST, MODES, ECC_LEVELS,
    HEADER_U0, HEADER_U1,
    capacityBytes, capacityForMode, frameParams, layoutMetrics, frameAspect, laneAspect,
    calPalette, readBits, writeBits, luminance,
    renderFrameCtx, rasterizeFrame, sampleFrame,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
