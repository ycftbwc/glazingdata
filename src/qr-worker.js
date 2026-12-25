(function () {
  'use strict';
  importScripts('../vendor/jsQR.js');

  function cropRgba(src, srcW, x0, y0, cw, ch) {
    const out = new Uint8ClampedArray(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const sOff = ((y0 + y) * srcW + x0) * 4;
      const dOff = y * cw * 4;
      out.set(src.subarray(sOff, sOff + cw * 4), dOff);
    }
    return out;
  }

  function tryDecode(data, w, h, seen) {
    try {
      const res = self.jsQR(data, w, h, { inversionAttempts: 'attemptBoth' });
      if (res && res.data && res.data.startsWith('GZ')) seen.add(res.data);
    } catch (e) { /* ignore malformed tile */ }
  }

  self.onmessage = function (ev) {
    const { id, width, height, buffer, multiTile } = ev.data;
    const data = new Uint8ClampedArray(buffer);
    const seen = new Set();

    // Always try the full frame first.
    tryDecode(data, width, height, seen);

    // For multi-tile QR streams (or if full frame missed), also check 2 halves and 4 quadrants.
    if (multiTile || seen.size === 0) {
      const padX = Math.round(width * 0.03);
      const padY = Math.round(height * 0.03);
      const halfW = Math.min(width, Math.floor(width / 2) + padX);
      const halfH = Math.min(height, Math.floor(height / 2) + padY);

      if (halfW > 40 && height > 40) {
        tryDecode(cropRgba(data, width, 0, 0, halfW, height), halfW, height, seen);
        tryDecode(cropRgba(data, width, width - halfW, 0, halfW, height), halfW, height, seen);
      }

      if (halfW > 40 && halfH > 40) {
        tryDecode(cropRgba(data, width, 0, 0, halfW, halfH), halfW, halfH, seen);
        tryDecode(cropRgba(data, width, width - halfW, 0, halfW, halfH), halfW, halfH, seen);
        tryDecode(cropRgba(data, width, 0, height - halfH, halfW, halfH), halfW, halfH, seen);
        tryDecode(cropRgba(data, width, width - halfW, height - halfH, halfW, halfH), halfW, halfH, seen);
      }
    }

    self.postMessage({ id, texts: Array.from(seen) });
  };
})();
