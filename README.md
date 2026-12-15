# GlazingData

**LocalSend, but the file travels as light.** One device's screen shows a
fast endless stream of color-matrix frames; another device's camera reads
them. No network, no cable, no account, no pairing server — just a screen
and a camera.

Open it on two devices (or use the built-in simulator) and try it:
**https://ycftbwc.github.io/glazingdata/**

Zero-build static HTML/CSS/JS. Everything runs locally in the browser;
files never leave the two devices.

## How it works

1. **Color-matrix frames (fastest mode).** Each frame is a grid of 16
   maximally-separated colors — 4 bits per cell — plus:
   - a **calibration strip** (all 16 colors) the receiver fingerprints under
     your actual lighting/screen to classify cells;
   - a **binary header strip** (grid size, error-correction level, frame
     length) repeated 3× with majority voting;
   - **Reed–Solomon parity** (GF(256), interleaved) over the whole frame.
2. **Fountain coding (LT).** The payload is cut into blocks and broadcast as
   an endless stream of XOR combinations (first `K` frames systematic,
   then Robust-Soliton LT frames). The receiver needs only *enough*
   distinct frames — dropped, blurred, or glared frames simply don't count,
   and decoding starts as soon as the linear system closes (peeling +
   Gaussian elimination fallback).
3. **Perspective sampling.** The receiver locates the screen's bright
   border (auto-detect) and maps it to a flat grid with a homography;
   corners can be dragged by hand. Low-confidence frames (cells whose
   nearest two palette colors are nearly tied) are rejected.
4. **Parallel lanes.** Show 2 or 4 independent frames side-by-side to
   multiply throughput (and combat rolling-shutter effects).
5. **Animated-QR mode.** The same fountain frames ride inside byte-mode QR
   codes when you prefer maximum compatibility.

Prior art that informed the design: **Cimbar** (color icon matrices for
screen-to-camera), **Decimen Optical Transfer** / **OMD** / **TXQR**
(fountain-coded animated QR file transfer — OMD reported ~33 KB/s
wall-clock in a browser), and **LocalSend** for the feature set.

## Throughput (display-side theoretical)

Payload bytes per frame × fps, per lane (balanced error correction):

| Grid | Payload/frame | @30 fps | @60 fps |
|------|--------------:|--------:|--------:|
| 28×20 (XS) | 206 B | ~6 KB/s | ~12 KB/s |
| 36×24 (S) | 358 B | ~10 KB/s | ~21 KB/s |
| 48×32 (M) | 667 B | ~20 KB/s | ~39 KB/s |
| 64×40 (L) | 1129 B | ~33 KB/s | ~66 KB/s |
| 84×52 (XL) | 1942 B | ~57 KB/s | ~114 KB/s |

Multiply by lane count. The 4-color mode carries half and the binary
(black & white) mode a quarter of these rates — use them when the screen/camera
color reproduction is too poor for 16 colors; binary cells are far larger
targets than QR modules at the same frame size.

Real-world rate is bounded by the receiver camera
(typically 30 fps capture), focus, distance, and decode CPU — expect a
fraction of the theoretical display rate, in the same range as other
browser screen-to-camera systems. The receiver UI shows measured
accepted-frame throughput live.

### Getting a reliable link on modest hardware

Monitor *resolution* per se is not the limiter — the **physical size of
each QR module / color cell on the screen** is (displayed code size ÷
modules per code, times pixel pitch), together with camera distance and
focus. A half-screen browser window on a 4K monitor still produces tiny
modules. For weak screens/cameras:

- Send **fullscreen** (`Fullscreen` button / F11) at max brightness, phone
  steady at 25–50 cm, screen filling the camera frame.
- Start with the most forgiving settings — XS/Small grid, **Black & white**
  modulation, 10–15 fps, High error correction, QR size **Reliable** — and
  only raise speed/density once frames flow steadily.
- Progress is fountain-coded: the receiver needs only a steady trickle of
  good frames, not every frame. If progress stalls, the usual causes are
  distance/focus, glare, or codes that are physically too small — not the
  transfer protocol.

## Features (LocalSend-style)

- Send **multiple files, a whole folder, or a text message** (drag & drop supported);
  images are auto-transcoded to small AVIF (max 1280px, WebP/JPEG fallback,
  original kept if nothing is smaller) so photos cross the link fast
- Receive: per-file save, **download all**, or **save into a chosen folder**
  (`showDirectoryPicker` where available)
- Optional **gzip compression** when smaller
- **SHA-256 verification** of every received file
- Transfer **history** with **favorites** (star entries), persisted in
  `localStorage`
- **Favorite send profiles** (saved transport presets)
- Pause/resume, loop toggle, fullscreen sender stage, screen wake-lock
- Camera selection, adaptive auto corner detection (Otsu threshold +
  largest bright component, median-smoothed and locked once headers decode —
  manual corner dragging is only a fallback), automatic alignment refinement
  search, header-bypass sampling once grid parameters are learned,
  gain-tolerant classification (PWM banding/vignetting), blur rejection
  threshold, rectified-preview feedback
- Color modulation ladder: 16 colors (fastest) → 4 colors → black & white
  (most robust on poor screens/cameras), auto-detected by the receiver from
  each frame's header strip
- Sender frames are vsync-locked (drawn only inside `requestAnimationFrame`)
  so rolling-shutter cameras don't capture half-old/half-new frames, and the
  stage aspect matches the grid so cells render square; defaults are
  modest-hardware friendly (Small grid, 15 fps)
- Landscape phones work on both sides (stage follows lane aspect, camera box
  follows video aspect); a Rotate-frame control handles cameras that deliver
  sideways frames, and gated temporal blending averages out screen flicker
- No encryption: payloads travel only as light between the two devices
  (nothing is uploaded), but anyone who can see the sender screen can read it
- **Loopback simulator**: fake camera with perspective warp, dimming and
  noise, decoded by the exact receiver code — no second device needed
- Works from any static host; camera access requires HTTPS or localhost

## Running locally

Any static file server works, e.g.:

```sh
python3 -m http.server 8000
# then open http://localhost:8000 (camera needs localhost or HTTPS)
```

## Tests

```sh
node tests/run.mjs        # or: deno run --allow-read tests/run.mjs
```

The suite covers GF(256) arithmetic, Reed–Solomon correction, LT fountain
coding under frame loss, gzip blob round-trips, frame packing,
color-matrix sampling, simulated-camera end-to-end transfers (single and
dual lane), corner auto-detection (incl. dim screen and bright-room
distractor cases), header alignment scoring, and the QR transport.

## Project layout

| Path | What |
|------|------|
| `index.html`, `styles.css` | UI shell |
| `src/gf256.js` | GF(256) + Reed–Solomon (interleaved) + CRC32/16 |
| `src/fountain.js` | LT fountain encoder/decoder (peeling + Gaussian elimination) |
| `src/protocol.js` | Manifest, framing, compression |
| `src/matrix.js` | 16-color palette, lane layout, rendering & sampling |
| `src/homography.js` | Perspective math, corner detection, camera simulator |
| `src/app.js` | Sender/receiver/simulator UI logic |
| `vendor/` | `qrcode-generator` (QR encode) and `jsQR` (QR decode) — see `THIRD_PARTY_NOTICES.md` |

## License

MIT — see [LICENSE](LICENSE). Vendored libraries keep their own licenses
(see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
