# GlazingData

**LocalSend, but the file travels as light.** One device's screen displays an
animated optical stream; another device's camera reads it back. Zero-build
static HTML/CSS/JS — no network, cable, account, or server.

Live site (once GitHub Pages is enabled in repo Settings):
**https://ycftbwc.github.io/glazingdata/**

## What's new in v2

GlazingData v2 replaces fragile border-thresholding and slow pure-JS byte QR
with a hardened screen-to-camera architecture:

1. **Matrix v2 (fastest & most reliable)**
   - **4 corner 1:1:3:1:1 fiducial finders** with block min/max adaptive
     thresholding, sub-pixel center refinement, fast ROI corner tracking, and
     automatic 0°/90°/180°/270° orientation detection — zero manual corner
     dragging and zero rotate button.
   - **Differential Extended Golay(24,12) headers** (top normal, bottom
     inverted) with fast soft-ML decoding and CRC-4 verification. The receiver
     auto-detects grid size, color modulation, and ECC level on every frame.
   - **Per-row B/W checkerboard pilots** flanking every data row to cancel PWM
     row banding, vignetting, and glare gradients locally row-by-row.
   - **Dual calibration strips** (top & bottom) normalizing display/camera color
     crosstalk and white balance for 4-color, 8-color, and 16-color modes.
   - **4 modulation rungs:** B/W (1 bpp), 4-Color tetrahedron (2 bpp, default),
     8-Color RGB cube (3 bpp), and 16-Color extended (4 bpp).
   - **Erasure-assisted interleaved Reed–Solomon:** per-cell margin confidence
     feeds directly into RS erasure+error decoding (`2e + s <= nsym`) instead
     of throwing away noisy frames before decoding.
2. **Turbo QR (universal compatibility & hardware-accelerated)**
   - **RFC 9285 Base45 Alphanumeric encoding** at EC Level L with zero redundant
     outer RS parity (`nsym = 0`), reducing module count and enabling safe UTF-8
     `rawValue` output.
   - **Native `BarcodeDetector` fast path** on Android Chrome / supported
     browsers — decodes 1, 2 (`2×1`), or 4 (`2×2`) QR tiles simultaneously in
     hardware.
   - **Off-main-thread `jsQR` Web Worker** fallback (`src/qr-worker.js`) with
     automatic multi-tile cropping and no broken pixel-diff stall gate.
3. **OFG Fountain Coding + Compact 15-byte Frames**
   - Frame header trimmed from 26 B → **15 B** (`MAGIC_VER = 0xA2`).
   - **Incremental On-The-Fly Gaussian Elimination (OFG)** over GF(2) for
     `K ≤ 512` gives **0–3% frame overhead** from frame 0 *and* on mid-stream
     late joins.
   - Periodic systematic blocks keep large-`K` (`K > 512`) peeling decodable
     even when joining late.
4. **Hands-free Receiver UX**
   - Default **Auto** mode scans for both Matrix v2 and Turbo QR and locks on
     automatically.
   - Hardware camera controls (`focusMode: 'continuous'`, zoom slider,
     exposure compensation slider + `-1 EV` anti-glare button) appear whenever
     the device camera exposes them.
   - Receiver wake lock, `requestVideoFrameCallback` loop, live green/cyan
     finder overlay, rectified preview, and live block-map visualizer.

## Throughput (display-side theoretical)

Payload bytes per frame × fps (Balanced ECC, `nsym = 28`):

| Grid | Mode | Payload/frame | @12 fps | @24 fps |
|------|------|--------------:|--------:|--------:|
| 36×14 (XS) | B/W (1 bpp) | 28 B | 0.3 KB/s | 0.7 KB/s |
| 48×20 (S) | 4-Color (2 bpp) | 197 B | 2.3 KB/s | 4.6 KB/s |
| 64×28 (M) | 8-Color (3 bpp) | 573 B | 6.7 KB/s | 13.4 KB/s |
| 84×38 (L) | 8-Color (3 bpp) | 1042 B | 12.2 KB/s | 24.4 KB/s |
| 104×48 (XL) | 16-Color (4 bpp) | 2201 B | 25.8 KB/s | 51.6 KB/s |

Turbo QR (Base45 Alphanumeric, EC L, `nsym = 0`, 220 B preset = 205 B payload):
- 1 tile @12 fps ≈ 2.4 KB/s · 2 tiles (`2×1`) @12 fps ≈ 4.8 KB/s · 4 tiles (`2×2`) @12 fps ≈ 9.6 KB/s.

Actual transfer speed depends on camera capture rate, focus, glare, and CPU.

## Features

- Quick 1-click sender presets (`Reliable QR`, `Fast 2× QR`, `4-Color Matrix`,
  `Turbo 8-Color`, `Max Speed`)
- Send multiple files, folders, or text; optional automatic AVIF image shrinking
  (max 1280px, WebP/JPEG fallback)
- Optional gzip compression, loop toggle, pause/resume, fullscreen stage,
  wake lock, saved send profiles, and local transfer history with favorites
- Per-file download, Download All, Save to Folder (`showDirectoryPicker`), and
  SHA-256 verification
- Built-in **Loopback simulator** using the real `detectFinderQuad` + Matrix v2
  decoder under configurable noise, brightness, PWM banding, glare, crosstalk,
  and 90° rotation
- No encryption: data moves strictly locally as visible light (never uploaded),
  but anyone who can see the screen can read it

## Running locally

```sh
python3 -m http.server 8000
# open http://localhost:8000 (camera requires localhost or HTTPS)
```

## Tests

```sh
deno run --allow-read tests/run.mjs   # or: node tests/run.mjs
```

Tests cover GF(256), RS errors & erasures (`20 erasures + 2 unknown errors`),
interleaved RS erasure rescue, Extended Golay(24,12) min-weight & soft-ML
header decoding, RFC 9285 Base45 & Alphanumeric QR round-trip, OFG fountain
(including late joins under 25–30% loss), large-`K` peeling, v2 compact frames,
cross-byte 3-bpp bit packing, `detectFinderQuad` under perspective / 90° / 180°
/ dim+glare+banding+vignette+lamp clutter / tracking fast-path, and full
Matrix v2 E2E transfers across B/W, 4-Color, 8-Color, and 16-Color with 90°
rotation, 0.40 PWM banding, +30 glare, crosstalk, and noise.

## Project layout

| Path | What |
|------|------|
| `index.html`, `styles.css` | UI shell (cache-busted `?v=2`) |
| `src/gf256.js` | GF(256), interleaved RS error+erasure, Extended Golay(24,12), CRC |
| `src/fountain.js` | OFG GF(2) fountain codec (`K ≤ 512`) + periodic-systematic LT (`K > 512`) |
| `src/protocol.js` | Compact v2 framing, Golay headers, Base45, manifest/gzip |
| `src/homography.js` | Homography math, 4-corner 1:1:3:1:1 finder detector, camera simulator |
| `src/matrix.js` | Matrix v2 layout, pilots, calibration strips, rendering & sampling |
| `src/qr-worker.js` | Off-main-thread multi-tile `jsQR` fallback worker |
| `src/app.js` | Sender, auto-tracking receiver, hardware controls, simulator UI |
| `vendor/` | `qrcode-generator` & `jsQR` (see `THIRD_PARTY_NOTICES.md`) |

## License

MIT — see [LICENSE](LICENSE). Vendored libraries keep their own licenses
(see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
