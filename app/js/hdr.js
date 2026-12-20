// Pure radiometry: linearization, exposure measurement, bracket alignment, HDR merge, tone mapping.
// Images: { w, h, data: Uint8ClampedArray RGBA }. HDR: { w, h, rgb: Float32Array (linear, RGB) }.

// shortcut: assumes the camera encodes with the sRGB curve; iPhone video adds its own
// tone curve. Upgrade to Debevec CRF calibration if exposureTime control ever becomes available.
export const LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
// Tent weight on the brightest channel; zero near clipping and in the noise floor.
export const WEIGHT = Float32Array.from({ length: 256 }, (_, z) => (z < 4 || z > 249) ? 0 : 1 - Math.abs(2 * z / 255 - 1));

export const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// Measured exposure difference log2(E_b / E_a) from pixels well exposed in both frames.
// Returns null when there is not enough usable overlap. shift = [dx, dy] of b relative to a.
export function measureEV(a, b, shift = [0, 0], maxSamples = 40000) {
  const { w, h } = a, step = Math.max(1, Math.floor(Math.sqrt(w * h / maxSamples)));
  const logs = [];
  for (let y = 0; y < h; y += step) {
    const yb = y + shift[1]; if (yb < 0 || yb >= b.h) continue;
    for (let x = 0; x < w; x += step) {
      const xb = x + shift[0]; if (xb < 0 || xb >= b.w) continue;
      const i = (y * w + x) * 4, j = (yb * b.w + xb) * 4;
      for (let c = 0; c < 3; c++) {
        const za = a.data[i + c], zb = b.data[j + c];
        if (za < 20 || za > 235 || zb < 20 || zb > 235) continue;
        logs.push(Math.log2(LIN[zb] / LIN[za]));
      }
    }
  }
  if (logs.length < 300) return null;
  logs.sort((p, q) => p - q);
  return { ev: logs[logs.length >> 1], samples: logs.length };
}

// ---- Ward's median threshold bitmap alignment (robust to exposure differences) ----
function gray(img) {
  const g = new Uint8Array(img.w * img.h), d = img.data;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (54 * d[j] + 183 * d[j + 1] + 19 * d[j + 2]) >> 8;
  return { w: img.w, h: img.h, g };
}
function halve({ w, h, g }) {
  const w2 = w >> 1, h2 = h >> 1, o = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    o[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) >> 2;
  }
  return { w: w2, h: h2, g: o };
}
function bitmaps({ w, h, g }) {
  const hist = new Uint32Array(256); for (const v of g) hist[v]++;
  let med = 0, acc = 0; while (acc + hist[med] < g.length / 2) acc += hist[med++];
  const tb = new Uint8Array(g.length), eb = new Uint8Array(g.length);
  for (let i = 0; i < g.length; i++) { tb[i] = g[i] > med ? 1 : 0; eb[i] = Math.abs(g[i] - med) > 4 ? 1 : 0; }
  return { w, h, tb, eb };
}
function mtbError(A, B, dx, dy) {
  let err = 0;
  for (let y = Math.max(0, -dy); y < Math.min(A.h, B.h - dy); y++) {
    const ra = y * A.w, rb = (y + dy) * B.w;
    for (let x = Math.max(0, -dx); x < Math.min(A.w, B.w - dx); x++) {
      const i = ra + x, j = rb + x + dx;
      err += (A.tb[i] ^ B.tb[j]) & A.eb[i] & B.eb[j];
    }
  }
  return err;
}
// Fraction of pixels clipped (>250) or black (<5) on the brightest channel.
export function extremeFraction(img) {
  let n = 0; const d = img.data, step = 4 * 7;
  for (let i = 0; i < d.length; i += step) { const z = Math.max(d[i], d[i + 1], d[i + 2]); if (z > 250 || z < 5) n++; }
  return n / Math.ceil(d.length / step);
}
// Translation [dx, dy] such that img(x+dx, y+dy) ≈ ref(x, y). Returns null when either image is too
// saturated or too dark for the bitmaps to carry information (the median sits on the clip level).
export function alignMTB(ref, img, maxShift = 32) {
  if (extremeFraction(ref) > 0.5 || extremeFraction(img) > 0.5) return null;
  let levels = 0; while ((1 << (levels + 1)) <= maxShift && Math.min(ref.w, ref.h) >> (levels + 1) >= 32) levels++;
  const pa = [gray(ref)], pb = [gray(img)];
  for (let l = 0; l < levels; l++) { pa.push(halve(pa[l])); pb.push(halve(pb[l])); }
  let sx = 0, sy = 0;
  for (let l = levels; l >= 0; l--) {
    const A = bitmaps(pa[l]), B = bitmaps(pb[l]);
    sx *= 2; sy *= 2;
    let best = Infinity, bx = sx, by = sy;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const e = mtbError(A, B, sx + dx, sy + dy);
      if (e < best) { best = e; bx = sx + dx; by = sy + dy; }
    }
    sx = bx; sy = by;
  }
  return [sx, sy];
}

// ---- Radiometric merge ----
// frames: [{ img, ev, shift }], ev = log2 of the frame's exposure relative to the reference (ref ev = 0).
// Output radiance is in units of the reference exposure. Ghost rejection against the reference frame.
export function mergeHDR(frames, refIndex) {
  const { w, h } = frames[refIndex].img, n = w * h, rgb = new Float32Array(n * 3);
  const scale = frames.map(f => 2 ** -f.ev);
  const order = frames.map((f, k) => k).sort((a, b) => frames[a].ev - frames[b].ev); // darkest first
  const shortest = order[0], longest = order.at(-1);
  let ghosts = 0, clipped = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    // reference radiance for ghost test
    const rd = frames[refIndex].img.data, ri = p * 4;
    const rz = Math.max(rd[ri], rd[ri + 1], rd[ri + 2]), rw = WEIGHT[rz];
    const rl = luminance(LIN[rd[ri]], LIN[rd[ri + 1]], LIN[rd[ri + 2]]);
    let sr = 0, sg = 0, sb = 0, sw = 0;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k], xs = x + f.shift[0], ys = y + f.shift[1];
      if (xs < 0 || ys < 0 || xs >= f.img.w || ys >= f.img.h) continue;
      const d = f.img.data, i = (ys * f.img.w + xs) * 4;
      const z = Math.max(d[i], d[i + 1], d[i + 2]);
      let wk = WEIGHT[z];
      if (!wk) continue;
      const r = LIN[d[i]] * scale[k], g = LIN[d[i + 1]] * scale[k], b = LIN[d[i + 2]] * scale[k];
      if (k !== refIndex && rw > 0.2) {
        const l = luminance(r, g, b);
        if (l > 0 && rl > 0 && Math.abs(Math.log2(l / rl)) > 1) { ghosts++; continue; }
      }
      wk *= Math.min(4, 2 ** f.ev); // longer exposures have better SNR (Robertson-style w·t)
      sr += wk * r; sg += wk * g; sb += wk * b; sw += wk;
    }
    if (sw > 0) { rgb[p * 3] = sr / sw; rgb[p * 3 + 1] = sg / sw; rgb[p * 3 + 2] = sb / sw; continue; }
    // No usable sample: saturated everywhere → darkest frame; black everywhere → brightest frame.
    clipped++;
    const k = rz > 127 ? shortest : longest, f = frames[k];
    const xs = Math.min(f.img.w - 1, Math.max(0, x + f.shift[0])), ys = Math.min(f.img.h - 1, Math.max(0, y + f.shift[1]));
    const d = f.img.data, i = (ys * f.img.w + xs) * 4;
    rgb[p * 3] = LIN[d[i]] * scale[k]; rgb[p * 3 + 1] = LIN[d[i + 1]] * scale[k]; rgb[p * 3 + 2] = LIN[d[i + 2]] * scale[k];
  }
  return { w, h, rgb, stats: { ghostRejected: ghosts / n, unresolved: clipped / n } };
}

// Linearize a single LDR frame (no dynamic range gained).
export function linearize(img) {
  const n = img.w * img.h, rgb = new Float32Array(n * 3), d = img.data;
  for (let p = 0; p < n; p++) { rgb[p * 3] = LIN[d[p * 4]]; rgb[p * 3 + 1] = LIN[d[p * 4 + 1]]; rgb[p * 3 + 2] = LIN[d[p * 4 + 2]]; }
  return { w: img.w, h: img.h, rgb };
}

// Area-average downscale of an HDR image by an integer factor.
export function downscaleHDR(src, factor) {
  if (factor <= 1) return src;
  const w = Math.floor(src.w / factor), h = Math.floor(src.h / factor), rgb = new Float32Array(w * h * 3), k = 1 / (factor * factor);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < factor; j++) for (let i = 0; i < factor; i++) {
      const s = ((y * factor + j) * src.w + x * factor + i) * 3; r += src.rgb[s]; g += src.rgb[s + 1]; b += src.rgb[s + 2];
    }
    const o = (y * w + x) * 3; rgb[o] = r * k; rgb[o + 1] = g * k; rgb[o + 2] = b * k;
  }
  return { w, h, rgb };
}

// Dynamic range in stops between the 0.1% and 99.9% luminance percentiles (non-zero pixels).
export function dynamicRange(hdr) {
  const bins = new Uint32Array(800); let n = 0, max = 0;
  for (let p = 0; p < hdr.rgb.length; p += 3) {
    const l = luminance(hdr.rgb[p], hdr.rgb[p + 1], hdr.rgb[p + 2]);
    if (l <= 0) continue;
    max = Math.max(max, l);
    bins[Math.max(0, Math.min(799, Math.round((Math.log2(l) + 40) * 10)))]++; n++;
  }
  if (!n) return { stops: 0, max: 0 };
  const pct = q => { let a = 0; for (let i = 0; i < 800; i++) { a += bins[i]; if (a >= q * n) return i / 10 - 40; } return 40; };
  return { stops: +(pct(0.999) - pct(0.001)).toFixed(2), max };
}

// Preview only: exposure + filmic curve (Narkowicz ACES fit) + sRGB encode. Never used for export data.
export function toneMap(hdr, ev = 0, out = new Uint8ClampedArray(hdr.w * hdr.h * 4)) {
  const k = 2 ** ev, enc = v => {
    v = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    v = v <= 0 ? 0 : v >= 1 ? 1 : v;
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  };
  for (let p = 0, q = 0; q < out.length; p += 3, q += 4) {
    out[q] = enc(hdr.rgb[p] * k); out[q + 1] = enc(hdr.rgb[p + 1] * k); out[q + 2] = enc(hdr.rgb[p + 2] * k); out[q + 3] = 255;
  }
  return out;
}
