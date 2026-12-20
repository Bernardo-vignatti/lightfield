// Pure spherical stitching into an equirectangular accumulator. No DOM.
import { unproject, rotateBasisYaw } from './geometry.js';
import { luminance } from './hdr.js';

export function createPano(W) {
  const H = W / 2;
  const sinLon = new Float32Array(W), cosLon = new Float32Array(W), sinLat = new Float32Array(H), cosLat = new Float32Array(H);
  for (let i = 0; i < W; i++) { const l = ((i + 0.5) / W - 0.5) * 2 * Math.PI; sinLon[i] = Math.sin(l); cosLon[i] = Math.cos(l); }
  for (let j = 0; j < H; j++) { const l = (0.5 - (j + 0.5) / H) * Math.PI; sinLat[j] = Math.sin(l); cosLat[j] = Math.cos(l); }
  return { W, H, acc: new Float32Array(W * H * 3), wsum: new Float32Array(W * H), sinLon, cosLon, sinLat, cosLat };
}

function bilinear(src, x, y, out) {
  x = Math.max(0, Math.min(src.w - 1.001, x)); y = Math.max(0, Math.min(src.h - 1.001, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, w = src.w, d = src.rgb;
  const i00 = (y0 * w + x0) * 3, i10 = i00 + 3, i01 = i00 + w * 3, i11 = i01 + 3;
  for (let c = 0; c < 3; c++)
    out[c] = (d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) + (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy;
}

// Reproject an HDR frame into the pano. Feather weight peaks at the frame centre;
// a high power makes the most central frame dominate, which narrows seams and limits ghosting.
export function splat(pano, src, b, cam, gain = 1, sharp = 4) {
  const { W, H, acc, wsum, sinLon, cosLon, sinLat, cosLat } = pano;
  const half = Math.atan(Math.hypot(cam.tanH, cam.tanV) * (1 + Math.abs(cam.k1 || 0))), cosLim = Math.cos(half);
  const pitch = Math.asin(Math.max(-1, Math.min(1, b.f[2])));
  const j0 = Math.max(0, Math.floor((0.5 - (pitch + half) / Math.PI) * H)), j1 = Math.min(H - 1, Math.ceil((0.5 - (pitch - half) / Math.PI) * H));
  const px = [0, 0, 0], k1 = cam.k1 || 0;
  for (let j = j0; j <= j1; j++) {
    const sl = sinLat[j], cl = cosLat[j];
    for (let i = 0; i < W; i++) {
      const dx = sinLon[i] * cl, dy = cosLon[i] * cl, dz = sl;
      const z = dx * b.f[0] + dy * b.f[1] + dz * b.f[2];
      if (z < cosLim) continue;
      let x = (dx * b.r[0] + dy * b.r[1] + dz * b.r[2]) / z / cam.tanH, y = (dx * b.u[0] + dy * b.u[1] + dz * b.u[2]) / z / cam.tanV;
      if (k1) { const s = 1 + k1 * (x * x + y * y); x *= s; y *= s; }
      const ax = Math.abs(x), ay = Math.abs(y);
      if (ax >= 1 || ay >= 1) continue;
      const wt = ((1 - ax) * (1 - ay)) ** sharp;
      bilinear(src, (x + 1) / 2 * src.w - 0.5, (1 - y) / 2 * src.h - 0.5, px);
      const p = j * W + i;
      acc[p * 3] += wt * gain * px[0]; acc[p * 3 + 1] += wt * gain * px[1]; acc[p * 3 + 2] += wt * gain * px[2];
      wsum[p] += wt;
    }
  }
}

// Luminance lookup in a pano (normalized, bilinear on the weight-normalized value). NaN where empty.
function lookupLum(pano, d) {
  const lon = Math.atan2(d[0], d[1]), lat = Math.asin(Math.max(-1, Math.min(1, d[2])));
  const x = (lon / (2 * Math.PI) + 0.5) * pano.W - 0.5, y = (0.5 - lat / Math.PI) * pano.H - 0.5;
  const x0 = Math.floor(x), y0 = Math.max(0, Math.min(pano.H - 2, Math.floor(y))), fx = x - x0, fy = Math.max(0, Math.min(1, y - y0));
  let s = 0, ws = 0;
  for (const [dx, dy, k] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
    const p = (y0 + dy) * pano.W + ((x0 + dx) % pano.W + pano.W) % pano.W;
    const w = pano.wsum[p]; if (w < 1e-4) return NaN;
    s += k * luminance(pano.acc[p * 3], pano.acc[p * 3 + 1], pano.acc[p * 3 + 2]) / w; ws += k;
  }
  return s / ws;
}

// Yaw-drift correction. Gyroscope drift is a rotation about the world vertical axis (pitch and roll
// are referenced to gravity), so we search that single angle, maximizing normalized cross-correlation
// of log luminance against what is already in the guide pano. Also returns the exposure gain
// (median luminance ratio in the overlap). Keeps the sensor pose when the overlap is too small or the
// match unconvincing.
export function refinePose(guide, src, b, cam, { yawRange = 6, minOverlap = 150 } = {}) {
  const samples = [], GX = 48, GY = 36, px = [0, 0, 0];
  for (let gy = 0; gy < GY; gy++) for (let gx = 0; gx < GX; gx++) {
    const x = (gx + 0.5) / GX * 2 - 1, y = 1 - (gy + 0.5) / GY * 2;
    bilinear(src, (x + 1) / 2 * src.w - 0.5, (1 - y) / 2 * src.h - 0.5, px); // same pixel convention as splat
    const l = luminance(px[0], px[1], px[2]);
    if (l > 1e-5) samples.push({ dir: unproject(b, cam, x, y), l: Math.log(l) });
  }
  const score = deg => {
    const t = -deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), a = [], g = [];
    for (const p of samples) {
      const d = p.dir, v = lookupLum(guide, [c * d[0] - s * d[1], s * d[0] + c * d[1], d[2]]);
      if (v > 1e-8) { a.push(p.l); g.push(Math.log(v)); }
    }
    const n = a.length;
    if (n < minOverlap) return { ncc: -1, n, deg };
    const ma = a.reduce((p, q) => p + q) / n, mg = g.reduce((p, q) => p + q) / n;
    let sab = 0, saa = 0, sgg = 0;
    for (let i = 0; i < n; i++) { const da = a[i] - ma, dg = g[i] - mg; sab += da * dg; saa += da * da; sgg += dg * dg; }
    const diffs = a.map((v, i) => g[i] - v).sort((p, q) => p - q);
    return { ncc: sab / Math.sqrt(saa * sgg + 1e-12), n, deg, gain: Math.exp(diffs[n >> 1]) };
  };
  const base = score(0);
  if (base.n < minOverlap) return { basis: b, gain: 1, corrected: false, overlap: base.n, ncc: null };
  let best = base;
  for (const [step, span] of [[0.5, yawRange], [0.1, 0.5], [0.03, 0.1]]) {
    const c = best.deg;
    for (let k = -span; k <= span + 1e-9; k += step) { const s = score(c + k); if (s.ncc > best.ncc) best = s; }
  }
  const ok = best.ncc > 0.5 && best.ncc > base.ncc + 0.003 && Math.abs(best.deg) <= yawRange;
  const final = ok ? best : base;
  return { basis: ok ? rotateBasisYaw(b, best.deg) : b, gain: final.gain, corrected: ok, yawDeg: ok ? +best.deg.toFixed(2) : 0, overlap: final.n, ncc: +final.ncc.toFixed(3), nccSensor: +base.ncc.toFixed(3) };
}

// Normalize the accumulator; fill empty pixels by push-pull interpolation. Returns missing solid-angle fraction.
export function finalize(pano) {
  const { W, H, acc, wsum, cosLat } = pano, rgb = acc, mask = new Uint8Array(W * H); // normalize in place: saves a full float buffer on iPhone
  let missing = 0, total = 0;
  for (let p = 0; p < W * H; p++) {
    const w = wsum[p], area = cosLat[(p / W) | 0];
    total += area;
    if (w > 1e-8) { mask[p] = 1; rgb[p * 3] = acc[p * 3] / w; rgb[p * 3 + 1] = acc[p * 3 + 1] / w; rgb[p * 3 + 2] = acc[p * 3 + 2] / w; }
    else missing += area;
  }
  if (missing > 0) pushPull(rgb, mask, W, H);
  return { w: W, h: H, rgb, mask, missing: missing / total };
}

function pushPull(rgb, mask, w, h) {
  if (w <= 2 || h <= 1) return;
  const w2 = Math.ceil(w / 2), h2 = Math.ceil(h / 2), c = new Float32Array(w2 * h2 * 3), m = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const xx = 2 * x + i, yy = 2 * y + j; if (xx >= w || yy >= h) continue;
      const p = yy * w + xx; if (!mask[p]) continue;
      r += rgb[p * 3]; g += rgb[p * 3 + 1]; b += rgb[p * 3 + 2]; n++;
    }
    if (n) { const q = y * w2 + x; c[q * 3] = r / n; c[q * 3 + 1] = g / n; c[q * 3 + 2] = b / n; m[q] = 1; }
  }
  if (m.some(v => !v)) pushPull(c, m, w2, h2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; if (mask[p]) continue;
    const q = (y >> 1) * w2 + (x >> 1);
    rgb[p * 3] = c[q * 3]; rgb[p * 3 + 1] = c[q * 3 + 1]; rgb[p * 3 + 2] = c[q * 3 + 2];
  }
}

// Downsample a finished pano (area average) for previews.
export function shrinkPano(img, W) {
  const f = Math.max(1, Math.round(img.w / W)), w = Math.floor(img.w / f), h = Math.floor(img.h / f), rgb = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) { const s = ((y * f + j) * img.w + x * f + i) * 3; r += img.rgb[s]; g += img.rgb[s + 1]; b += img.rgb[s + 2]; }
    const o = (y * w + x) * 3, k = 1 / (f * f); rgb[o] = r * k; rgb[o + 1] = g * k; rgb[o + 2] = b * k;
  }
  return { w, h, rgb };
}
