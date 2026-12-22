<div align="center">

<img src="app/icons/icon-192.png" width="88" alt="LightField">

# LightField

**360° HDRI capture on the iPhone, straight from the browser.**<br>
Real exposure bracketing, linear HDR merge and OpenEXR / Radiance export for Blender. No native app, no server, no cost.

[![Tests and deploy](https://github.com/Bernardo-vignatti/lightfield/actions/workflows/pages.yml/badge.svg)](https://github.com/Bernardo-vignatti/lightfield/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5de0bd)](LICENSE)
![PWA](https://img.shields.io/badge/PWA-Safari%20iOS-14191d)
![Dependencies](https://img.shields.io/badge/dependencies-0-5de0bd)
![Blender](https://img.shields.io/badge/Blender-5.3-e87d0d?logo=blender&logoColor=white)

[**Open the app**](https://bernardo-vignatti.github.io/lightfield/) · [Leia em português](README.pt-BR.md) · [iPhone diagnostics](https://bernardo-vignatti.github.io/lightfield/diagnostico.html) · [Technical plan (pt-BR)](docs/PLANO_TECNICO.md)

<img src="docs/images/hero.png" alt="LightField screens: guided capture, processed panorama and coverage map" width="100%">

</div>

## Why it exists

An HDRI shot on set lights and reflects CGI with the real light of the place. The usual tools need a dedicated camera, a panoramic tripod and paid software. LightField tries the most accessible path: the iPhone already in your pocket, guided point by point, with all processing done on the device.

The project follows one rule: **never fake HDR**. The exposure of each photo is measured from its own pixels. If the browser ignores the exposure request, the result is labeled LDR in the file name and in the report.

## Features

| | |
|---|---|
| 🎯 **Guided capture** | Targets on a virtual sphere, planned from the camera's real field of view. The shutter fires when you are aligned and steady. |
| 📸 **Real bracketing** | Uses shutter or exposure compensation when the browser exposes them, and records requested, reported and **measured** EV. |
| 🧮 **Linear HDR merge** | MTB alignment, confidence weights, ghost rejection and EV checked in the pixels. |
| 🌐 **Spherical stitching** | 2:1 equirectangular projection, gyroscope drift correction, exposure matching and gap filling. |
| 🔭 **Self-calibration** | The real field of view is estimated from the overlaps or read from EXIF. |
| 🌗 **EXIF exposure** | With `takePhoto`, directions are normalized with the real exposure time and ISO. |
| 💾 **Export** | Linear **OpenEXR** and **Radiance .hdr**, JPEG preview and a ZIP with originals and metadata. |
| 📴 **Offline and private** | Installable PWA. No photo, location or metadata leaves the device. |
| 🧪 **Demo mode** | The full flow with a sample panorama, marked as **simulated** on every screen. |
| 🩺 **Diagnostics** | Tests what Safari really allows by measuring brightness, not just by reading the API. |

<table>
<tr>
<td width="25%"><img src="docs/images/screen-capture.png" alt="Guided capture"></td>
<td width="25%"><img src="docs/images/screen-coverage.png" alt="Spherical coverage"></td>
<td width="25%"><img src="docs/images/screen-result.png" alt="Processed panorama"></td>
<td width="25%"><img src="docs/images/screen-settings.png" alt="Settings"></td>
</tr>
<tr align="center"><td>Guided capture</td><td>Measured coverage</td><td>360° result</td><td>Settings</td></tr>
</table>

## Tested on a real iPhone

Diagnostics from December 20, 2026 (iOS 18.7, Safari 27.2), plus a full session of 32 directions:

| Capability | Result on the device |
|---|---|
| Rear camera | 3024 × 4032 (12 MP) for video and photo |
| `takePhoto` | ✅ works, with EXIF (exposure time, ISO, focal length) |
| Gyroscope / motion | ✅ 60 Hz, with permission |
| Locked white balance | ✅ `whiteBalanceMode: manual` |
| 0.5× zoom (ultra-wide) | ✅ reported (0.5× to 10×) |
| Exposure control (`exposureTime`, `exposureCompensation`, `iso`) | ❌ **not exposed by Safari** |
| 4K processing on the iPhone | ✅ 4.7 s (Web Worker) |

**Conclusion:** Safari does not allow real bracketing today. LightField detects this and delivers an **LDR** panorama, labeled as LDR. True HDR is still available by merging external 360° panoramas, and bracketing will start working by itself if WebKit exposes the controls.

## How it works

```mermaid
flowchart LR
  A[DeviceOrientation<br>pose of each photo] --> C
  B[getUserMedia<br>bracket −2 / 0 / +2 EV] --> C[Session<br>IndexedDB]
  C --> D[MTB alignment<br>+ measured EV]
  D --> E[Linear HDR<br>merge]
  E --> F[Drift correction<br>NCC on yaw]
  F --> G[Equirectangular<br>projection]
  G --> H[EXR / HDR]
  H --> I[Blender<br>Environment Texture]
```

Processing runs in a **Web Worker**, so the interface does not freeze.

## Using it on the iPhone

1. Open **[bernardo-vignatti.github.io/lightfield](https://bernardo-vignatti.github.io/lightfield/)** in Safari.
2. **Share › Add to Home Screen** (on iOS 26, enable *Open as Web App*).
3. Open it from the icon and allow **Camera** and **Motion & Orientation**.
4. Before the first session, calibrate the field of view in the app's settings.
5. Start a new real capture: stay at the center of the scene and turn your body around the iPhone, held vertically.
6. Process the result and export the EXR. Export the **session ZIP** too, because Safari may delete website data.

For 8K, open the app in Edge or Chrome on a PC, import the ZIP and process it there.

## In Blender

```powershell
blender --python tools\blender\lightfield_world.py -- "LightField_sessao_4096x2048_HDR.exr" 0 1
```

The script builds the World with an *Environment Texture* in **Linear Rec.709**, *Mapping* (rotation in degrees) and *Strength*. To inspect a file:

```powershell
blender --background --factory-startup --python tools\blender\check_hdri.py -- file.exr
```

Files ending in `_LDR` or `_DEMO` are not true HDRIs.

## Development

Requires only **Node.js 20+**. There are no npm dependencies.

```powershell
npm.cmd run dev          # http://localhost:5173
npm.cmd test             # 16 tests: geometry, merge, stitching, FOV, EXR/HDR, ZIP, full pipeline
npm.cmd run build        # checks the offline cache and creates dist/
npm.cmd run screenshots  # regenerates the images in this README (headless Edge)
```

> The iPhone camera and gyroscope require **HTTPS**. Use the local server for the demo and for processing ZIPs on the PC.

Every push to `main` runs the tests, builds and publishes to GitHub Pages.

<details>
<summary><b>Project structure</b></summary>

```
app/                    published site (PWA)
├─ index.html           interface
├─ diagnostico.html     iPhone hardware test
├─ sw.js                offline cache (network-first)
└─ js/
   ├─ geometry.js       W3C orientation → camera, point plan, coverage
   ├─ hdr.js            linearization, measured EV, MTB alignment, merge
   ├─ stitch.js         projection, drift correction, gain, filling
   ├─ pipeline.js       session → panorama (Web Worker)
   ├─ writers.js        OpenEXR (half + ZIP) and Radiance RGBE
   └─ camera.js · sensors.js · store.js · zip.js · exif.js · demo.js · main.js
tests/                  node --test
tools/                  local server, build, icons, screenshots, Blender scripts
docs/                   technical plan and images
```
</details>

## Validation

| Check | Result |
|---|---|
| Capture plan coverage | 100% of the sphere in 4 different fields of view |
| Measured vs. real EV | error < 0.05 EV |
| −2/0/+2 EV merge | maximum error of 0.12 stop in the covered range |
| Gyroscope drift (up to 4°, real images) | average residual of 0.09° |
| Camera that ignores the exposure request | classified as **LDR** |
| Wrong FOV in the session (43° vs. 50° real) | estimated at 49.98° from the images |
| ±1.5 EV auto-exposure between directions + EXIF | average error of 0.019 stop |
| Real iPhone session (32 directions) | FOV estimated from 27 pairs; drift of up to 3.9° corrected |
| EXR/HDR in Blender 5.3.1 | linear float, 5000× sun preserved, no NaN/Inf |

## Known limitations

- **Safari on iPhone does not expose exposure control.** Without bracketing the result is LDR, so the sun and strong lamps are clipped.
- No RAW: the browser delivers processed 8-bit frames, and linearization assumes the sRGB curve.
- Pitch and roll come from gravity and are not refined. Only yaw is corrected from the image.
- Parallax only disappears when turning around the optical center. A panoramic tripod is ideal.
- The iPhone processes up to 4K. 8K needs a PC.

## Roadmap

- [x] Guided capture, bracketing, merge, stitching, EXR/HDR and offline PWA
- [x] Blender validation and automated tests
- [x] Diagnostics on a real iPhone; automatic FOV, EXIF and ultra-wide
- [ ] Parallax removal for nearby objects
- [ ] Response curve calibration (Debevec) when the shutter becomes controllable
- [ ] Operator removal at the nadir

## Privacy and security

No accounts, analytics or third-party requests. The Content-Security-Policy restricts scripts, styles, workers and connections to the app's own origin. Sessions stay in the device's IndexedDB until you export them. See [SECURITY.md](SECURITY.md).

## Credits

- Demo panorama: *Ballawley Park*, Savva Zakharov / [Poly Haven](https://polyhaven.com/a/ballawley_park) (CC0).
- Icons: [Lucide](https://lucide.dev) (ISC), in `app/assets/LUCIDE-LICENSE`.
- Code under the [MIT](LICENSE) license.
