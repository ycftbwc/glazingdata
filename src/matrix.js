(function (root) {
  'use strict';
  const Glaze = root.Glaze || (root.Glaze = {});

  // 16 colors: 8 RGB cube corners + 8 brighter interior points at 145
  // (min pairwise distance 110). The 145 set avoids near-black colors that
  // crush into ambient glare on real cameras. 4 bits per cell.
  // NOTE: white = index 7, black = index 0.
  const PALETTE = [
    [0, 0, 0], [0, 0, 255], [0, 255, 0], [0, 255, 255],
    [255, 0, 0], [255, 0, 255], [255, 255, 0], [255, 255, 255],
    [145, 145, 145], [0, 145, 145], [145, 0, 145], [145, 145, 0],
    [0, 145, 255], [0, 255, 145], [145, 0, 255], [145, 145, 255],
  ];
  const css = (c) => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  const PALETTE_CSS = PALETTE.map(css);

  const PROFILES = {
    XS: { id: 'XS', name: 'XS 28×20 — most forgiving', gridW: 28, gridH: 20 },
    S: { id: 'S', name: 'Small 36×24', gridW: 36, gridH: 24 },
    M: { id: 'M', name: 'Medium 48×32', gridW: 48, gridH: 32 },
    L: { id: 'L', name: 'Large 64×40', gridW: 64, gridH: 40 },
    XL: { id: 'XL', name: 'XL 84×52', gridW: 84, gridH: 52 },
  };
  function capacityBytes(profile) {
    return Math.floor(profile.gridW * profile.gridH / 2);
  }

  // Modulation modes (carried in the strip header's mode field):
  // 0 = 16 colors (4 bits/cell, fastest, needs decent color reproduction)
  // 1 = 4 colors (2 bits/cell): black, white, red, cyan
  // 2 = binary (1 bit/cell): black/white only — survives screens/cameras
  //     whose color handling destroys hue distinctions (like QR does)
  const MODES = {
    0: { bpp: 4, colors: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
    1: { bpp: 2, colors: [0, 7, 4, 3] },
    2: { bpp: 1, colors: [0, 7] },
  };
  function capacityForMode(profile, mode) {
    const m = MODES[mode] || MODES[0];
    return Math.floor(profile.gridW * profile.gridH * m.bpp / 8);
  }

  // Lane aspect ratio (width/height) that makes data cells square.
  // Rendering lanes at any other aspect stretches cells (wasting camera
  // resolution in one axis); the sender stage should use lanes*this.
  function laneAspect(profile) {
    const D = LAYOUT.data;
    return ((D.y1 - D.y0) / profile.gridH) / ((D.x1 - D.x0) / profile.gridW);
  }

  // Lane layout in unit-square fractions.
  const LAYOUT = {
    ring: 0.03,               // white outer ring thickness (auto-detect)
    calib: { x0: 0.06, x1: 0.94, y0: 0.05, y1: 0.13 },
    header: { x0: 0.06, x1: 0.94, y0: 0.155, y1: 0.265, cols: 24, rows: 9 },
    data: { x0: 0.045, x1: 0.955, y0: 0.29, y1: 0.955 },
  };

  function lerp(a, b, t) { return a + (b - a) * t; }

  // Iterate every filled rect of a lane. cb(x,y,w,h,r,g,b) in px.
  // frameBytes: wire bytes (padded by caller to capacity; missing = 0).
  // stripBytes: 9-byte Protocol.stripEncode output.
  function laneRects(w, h, frameBytes, profile, stripBytes, cb, mode) {
    const mod = MODES[mode] || MODES[0];
    const white = PALETTE[7], black = PALETTE[0]; // palette idx7 = white, idx0 = black
    // White ring (full), then black interior.
    cb(0, 0, w, h, white[0], white[1], white[2]);
    const inset = LAYOUT.ring;
    cb(inset * w, inset * h, (1 - 2 * inset) * w, (1 - 2 * inset) * h,
      black[0], black[1], black[2]);
    // Calibration strip: palette 0..15
    const C = LAYOUT.calib;
    for (let i = 0; i < 16; i++) {
      const x = lerp(C.x0, C.x1, i / 16) * w;
      const cw = ((C.x1 - C.x0) / 16) * w;
      const c = PALETTE[i];
      cb(x, C.y0 * h, cw, (C.y1 - C.y0) * h, c[0], c[1], c[2]);
    }
    // Header strip: 72 bits, each bit in 3 stacked copies (rows grouped by 3).
    const Hd = LAYOUT.header;
    for (let row = 0; row < Hd.rows; row++) {
      const group = Math.floor(row / 3);
      for (let col = 0; col < Hd.cols; col++) {
        const bitIdx = group * Hd.cols + col;
        const byte = stripBytes[bitIdx >> 3] || 0;
        const bit = (byte >> (7 - (bitIdx & 7))) & 1;
        const c = bit ? white : black;
        const x = lerp(Hd.x0, Hd.x1, col / Hd.cols) * w;
        const y = lerp(Hd.y0, Hd.y1, row / Hd.rows) * h;
        cb(x, y, ((Hd.x1 - Hd.x0) / Hd.cols) * w,
          ((Hd.y1 - Hd.y0) / Hd.rows) * h, c[0], c[1], c[2]);
      }
    }
    // Data grid.
    const D = LAYOUT.data;
    const W = profile.gridW, Hh = profile.gridH;
    const cw0 = ((D.x1 - D.x0) / W) * w;
    const ch0 = ((D.y1 - D.y0) / Hh) * h;
    const insetFrac = 0.88; // shrink cells slightly for grid separation
    const gx = cw0 * (1 - insetFrac) / 2;
    const gy = ch0 * (1 - insetFrac) / 2;
    for (let idx = 0; idx < W * Hh; idx++) {
      const bitPos = idx * mod.bpp;
      const byte = frameBytes[bitPos >> 3] || 0;
      const val = (byte >> (8 - mod.bpp - (bitPos & 7))) & ((1 << mod.bpp) - 1);
      const c = PALETTE[mod.colors[val]];
      const col = idx % W, row = Math.floor(idx / W);
      cb(D.x0 * w + col * cw0 + gx, D.y0 * h + row * ch0 + gy,
        cw0 * insetFrac, ch0 * insetFrac, c[0], c[1], c[2]);
    }
  }

  function renderLaneCtx(ctx, x, y, w, h, frameBytes, profile, stripBytes, mode) {
    laneRects(w, h, frameBytes, profile, stripBytes, (rx, ry, rw, rh, r, g, b) => {
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
      ctx.fillRect(x + rx, y + ry, rw, rh);
    }, mode);
  }

  // Pure-JS rasterizer (tests / simulator). Returns {width,height,data}.
  function rasterizeLane(wPx, hPx, frameBytes, profile, stripBytes, mode) {
    const img = { width: wPx, height: hPx, data: new Uint8ClampedArray(wPx * hPx * 4) };
    laneRects(wPx, hPx, frameBytes, profile, stripBytes, (x, y, rw, rh, r, g, b) => {
      const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(wPx, Math.ceil(x + rw));
      const y0 = Math.max(0, Math.floor(y)), y1 = Math.min(hPx, Math.ceil(y + rh));
      for (let yy = y0; yy < y1; yy++) {
        let o = (yy * wPx + x0) * 4;
        for (let xx = x0; xx < x1; xx++, o += 4) {
          img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
        }
      }
    }, mode);
    return img;
  }

  // Penalized gain-fit classification: cell ≈ s * ref with s clamped to
  // [0.55, 1.45] and a prior penalty λ(s-1)²|ref|². Pure gain invariance
  // would be catastrophic (palette colors share hue rays — white/gray/
  // black, cyan/teal — and differ only in brightness), but free gain
  // absorbs screen/camera brightness variation across the frame (PWM
  // banding, vignetting, exposure gradients) while the penalty keeps
  // same-ray colors apart. λ=0.15 measured best in simulation sweeps.
  function classifyColor(rgb, refs, subset) {
    const indices = subset || PALETTE.map((_, i) => i);
    let best = -1, second = -1, bestPos = -1;
    let bd = Infinity, sd = Infinity;
    for (let pos = 0; pos < indices.length; pos++) {
      const i = indices[pos];
      const ref = refs[i];
      const denom = ref[0] * ref[0] + ref[1] * ref[1] + ref[2] * ref[2];
      let d;
      if (denom < 900) {
        const dr = rgb[0] - ref[0], dg = rgb[1] - ref[1], db = rgb[2] - ref[2];
        d = dr * dr + dg * dg + db * db;
      } else {
        let s = (rgb[0] * ref[0] + rgb[1] * ref[1] + rgb[2] * ref[2]) / denom;
        s = Math.max(0.55, Math.min(1.45, s));
        const dr = rgb[0] - s * ref[0], dg = rgb[1] - s * ref[1], db = rgb[2] - s * ref[2];
        d = dr * dr + dg * dg + db * db + 0.15 * (s - 1) * (s - 1) * denom;
      }
      if (d < bd) { sd = bd; second = best; bd = d; best = i; bestPos = pos; }
      else if (d < sd) { sd = d; second = i; }
    }
    return { idx: best, pos: bestPos, second, bestDist: bd, secondDist: sd };
  }

  function luminance(rgb) { return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]; }

  // Sample one lane out of a camera image. img: {width,height,data(RGBA)}.
  // quad: [TL,TR,BR,BL] px points of THIS lane.
  // opts: {knownParams: {gridW,gridH,nsym,frameLen} — skip header decoding
  //        when the strip is unreadable (params learned from earlier frames),
  //        refs: smoothed calibration refs to classify with instead of this
  //        frame's measured refs}
  // Returns {ok, strip, bytes, lowConf, totalCells, refs} or {ok:false, reason}
  // (strip failures also carry magicMatches/headerMargin for alignment scoring).
  function sampleLane(img, quad, opts) {
    opts = opts || {};
    const Hg = Glaze.Homography;
    const H = Hg.homographyFromQuad(quad);
    if (!H) return { ok: false, reason: 'homography' };
    // Adaptive patch radius: average over the central part of each cell,
    // sized from the local homography Jacobian. A fixed 3x3 patch is
    // vulnerable to screen-pixel moire and sensor noise on real cameras.
    const sampleUV = (u, v, wu, hv) => {
      const p = Hg.applyH(H, u, v);
      let radius = 1;
      if (wu && hv) {
        const e = 0.01;
        const px = Hg.applyH(H, u + e, v);
        const py = Hg.applyH(H, u, v + e);
        const sx = Math.hypot(px[0] - p[0], px[1] - p[1]) / e;
        const sy = Math.hypot(py[0] - p[0], py[1] - p[1]) / e;
        const cellPx = Math.min(wu * sx, hv * sy);
        radius = Math.max(0, Math.min(4, Math.round(cellPx * 0.18)));
      }
      return Hg.samplePatch(img, p[0], p[1], radius);
    };
    // Calibration refs.
    const C = LAYOUT.calib;
    const refs = [];
    for (let i = 0; i < 16; i++) {
      refs.push(sampleUV(lerp(C.x0, C.x1, (i + 0.5) / 16), (C.y0 + C.y1) / 2,
        (C.x1 - C.x0) / 16, C.y1 - C.y0));
    }
    const classifyRefs = opts.refs || refs;
    // Header bits with luminance threshold between measured black/white.
    const lumBlack = luminance(refs[0]), lumWhite = luminance(refs[7]);
    const thr = (lumBlack + lumWhite) / 2; // idx0=black ref, idx7=white ref
    const halfRange = Math.max(1, (lumWhite - lumBlack) / 2);
    const Hd = LAYOUT.header;
    const bits = new Uint8Array(72);
    let marginSum = 0, marginN = 0;
    for (let j = 0; j < 72; j++) {
      const col = j % Hd.cols;
      const group = Math.floor(j / Hd.cols);
      let votes = 0;
      for (let r = 0; r < 3; r++) {
        const row = group * 3 + r;
        const u = lerp(Hd.x0, Hd.x1, (col + 0.5) / Hd.cols);
        const v = lerp(Hd.y0, Hd.y1, (row + 0.5) / Hd.rows);
        const lum = luminance(sampleUV(u, v, (Hd.x1 - Hd.x0) / Hd.cols, (Hd.y1 - Hd.y0) / Hd.rows));
        if (lum > thr) votes++;
        marginSum += Math.min(1, Math.abs(lum - thr) / halfRange);
        marginN++;
      }
      bits[j] = votes >= 2 ? 1 : 0;
    }
    const headerMargin = marginN ? marginSum / marginN : 0;
    const stripByteArr = new Uint8Array(9);
    for (let j = 0; j < 72; j++) {
      if (bits[j]) stripByteArr[j >> 3] |= 1 << (7 - (j & 7));
    }
    // Alignment score for quad refinement: how many of the 16 magic bits
    // ('G','Z') decoded correctly, plus average header-bit margin.
    let magicXor = (stripByteArr[0] ^ 0x47) | (stripByteArr[1] ^ 0x5a);
    let magicBad = 0;
    while (magicXor) { magicBad += magicXor & 1; magicXor >>= 1; }
    const magicMatches = 16 - magicBad;
    let strip = Glaze.Protocol.stripDecode(stripByteArr);
    if (!strip && opts.knownParams) {
      // Header unreadable this frame, but grid/nsym/frameLen are known from
      // earlier successful frames (frameLen is constant per session), so
      // sample the data area directly. RS + frame CRC still guard errors.
      strip = opts.knownParams;
    }
    if (!strip) {
      return { ok: false, reason: 'strip', refs, stripBytes: stripByteArr, magicMatches, headerMargin };
    }
    const W = strip.gridW, Hh = strip.gridH;
    if (W < 8 || W > 220 || Hh < 8 || Hh > 220) return { ok: false, reason: 'grid-dims' };
    const mod = MODES[strip.mode] || MODES[0];
    const D = LAYOUT.data;
    const cap = Math.floor(W * Hh * mod.bpp / 8);
    const bytes = new Uint8Array(cap);
    let lowConf = 0;
    const totalCells = W * Hh;
    for (let idx = 0; idx < totalCells; idx++) {
      const col = idx % W, row = Math.floor(idx / W);
      const u = lerp(D.x0, D.x1, (col + 0.5) / W);
      const v = lerp(D.y0, D.y1, (row + 0.5) / Hh);
      const cl = classifyColor(sampleUV(u, v, (D.x1 - D.x0) / W, (D.y1 - D.y0) / Hh), classifyRefs, mod.colors);
      // Low confidence: runner-up nearly as close as winner.
      if (cl.secondDist < cl.bestDist * 2.25) lowConf++;
      const bitPos = idx * mod.bpp;
      bytes[bitPos >> 3] |= cl.pos << (8 - mod.bpp - (bitPos & 7));
    }
    return {
      ok: true, strip, bytes, refs, lowConf, totalCells,
      lowConfFrac: lowConf / totalCells, magicMatches, headerMargin,
    };
  }

  Glaze.Matrix = {
    PALETTE, PALETTE_CSS, PROFILES, capacityBytes, capacityForMode, laneAspect, MODES, LAYOUT,
    laneRects, renderLaneCtx, rasterizeLane, classifyColor, luminance, sampleLane,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
