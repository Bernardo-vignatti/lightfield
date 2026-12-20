import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../app/js/geometry.js';
import * as H from '../app/js/hdr.js';
import * as S from '../app/js/stitch.js';
import { encodeEXR, encodeHDR, toHalf } from '../app/js/writers.js';
import { writeZip, readZip, crc32 } from '../app/js/zip.js';
import { readExif, exposureLog2 } from '../app/js/exif.js';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test('orientation: W3C Euler angles give the right camera direction', () => {
  let b = G.basisFromEuler(0, 0, 0); // flat on table, screen up → rear camera looks down
  near(b.f[2], -1, 1e-9, 'nadir');
  b = G.basisFromEuler(0, 90, 0); // upright portrait, facing north
  let d = G.describeBasis(b); near(d.pitch, 0, 1e-6, 'pitch'); near(G.wrap180(d.yaw), 0, 1e-6, 'yaw north'); near(d.roll, 0, 1e-6, 'roll');
  b = G.basisFromEuler(-90, 90, 0); // turned right (alpha decreases clockwise) → east
  near(G.describeBasis(b).yaw, 90, 1e-6, 'yaw east');
  b = G.basisFromEuler(0, 120, 0); // tilted back → looking up
  near(G.describeBasis(b).pitch, 30, 1e-6, 'pitch up');
});

test('camera model: project ∘ unproject is identity (with k1)', () => {
  const b = G.perturbBasis(G.basisLookAt(37, 21), 0, 0, 7), cam = G.camFromFov(45, 70, -0.03);
  for (const [x, y] of [[0, 0], [0.5, -0.3], [-0.9, 0.8]]) {
    const p = G.project(b, cam, G.unproject(b, cam, x, y));
    near(p[0], x, 0.02, 'x'); near(p[1], y, 0.02, 'y');
  }
});

test('capture plan covers the full sphere with real overlap', () => {
  for (const [h, v, ov] of [[41, 67, 0.25], [48, 63, 0.3], [63, 48, 0.25], [100, 120, 0.25]]) {
    const pts = G.planPoints(h, v, ov), cam = G.camFromFov(h, v), bases = pts.map(p => G.basisLookAt(p.yaw, p.pitch));
    const samples = G.sphereSamples(6000);
    assert.equal(G.coverage(bases, cam, samples, 0), 1, `full coverage ${h}x${v}`);
    assert.ok(G.coverage(bases, cam, samples, ov / 2) > 0.985, `overlap kept ${h}x${v}`);
    assert.ok(pts.some(p => p.pitch === 90) && pts.some(p => p.pitch === -90), 'zenith and nadir');
    console.log(`  plan ${h}°×${v}° overlap ${ov}: ${pts.length} directions`);
  }
});

// Synthetic radiance: 14 stops horizontally, texture vertically.
function scene(w, h) {
  const rgb = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const L = 2 ** (-8 + 14 * x / (w - 1)) * (1 + 0.3 * Math.sin(y * 0.7) * Math.cos(x * 0.3));
    rgb.set([L, L * 0.8, L * 0.6], (y * w + x) * 3);
  }
  return { w, h, rgb };
}
const srgb = v => { v = Math.min(1, Math.max(0, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); };
function expose(hdr, ev, shift = [0, 0]) {
  const { w, h } = hdr, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(w - 1, Math.max(0, x - shift[0])), sy = Math.min(h - 1, Math.max(0, y - shift[1])), s = (sy * w + sx) * 3, o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) data[o + c] = Math.round(srgb(hdr.rgb[s + c] * 2 ** ev));
    data[o + 3] = 255;
  }
  return { w, h, data };
}

test('bracket: measured EV recovers the real exposure difference', () => {
  const sc = scene(256, 64), a = expose(sc, 0);
  for (const ev of [-2, 2, -1.3]) near(H.measureEV(a, expose(sc, ev)).ev, ev, 0.05, `ev ${ev}`);
  assert.equal(H.measureEV(a, { ...a, data: new Uint8ClampedArray(a.data.length) }), null, 'no overlap → null, not a guess');
});

test('merge: −2/0/+2 recovers linear radiance over a wider range than one frame', () => {
  const sc = scene(256, 64), frames = [-2, 0, 2].map(ev => ({ img: expose(sc, ev), ev, shift: [0, 0] }));
  const m = H.mergeHDR(frames, 1), single = H.linearize(frames[1].img);
  let errM = 0, errS = 0, n = 0;
  for (let p = 0; p < sc.w * sc.h; p++) {
    const L = sc.rgb[p * 3 + 1]; if (L < 2 ** -6 || L > 2 ** 1.8) continue; // inside the bracket's range (−2 EV clips above ~2^1.96)
    errM = Math.max(errM, Math.abs(Math.log2(m.rgb[p * 3 + 1] / L)));
    errS = Math.max(errS, Math.abs(Math.log2(Math.max(1e-9, single.rgb[p * 3 + 1]) / L)));
    n++;
  }
  assert.ok(n > 1000);
  assert.ok(errM < 0.12, `merged max error ${errM} stops`);
  assert.ok(errS > 1, `single frame clips (${errS} stops) — merge must be the one adding range`);
  const drM = H.dynamicRange(m).stops, drS = H.dynamicRange(single).stops;
  console.log(`  dynamic range: single ${drS} stops, merged ${drM} stops`);
  assert.ok(drM > drS + 1, 'merge extends dynamic range');
});

// Non-periodic texture: random gaussian blobs over 8 stops.
function blobs(w, h) {
  let s = 3; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const g = Array.from({ length: 60 }, () => [r() * w, r() * h, 4 + r() * 20, (r() - 0.5) * 8]);
  const rgb = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let e = -3; for (const [cx, cy, rad, a] of g) e += a * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (rad * rad));
    rgb.fill(2 ** e, (y * w + x) * 3, (y * w + x) * 3 + 3);
  }
  return { w, h, rgb };
}
test('MTB alignment finds handheld shift across exposures', () => {
  const sc = blobs(320, 240), ref = expose(sc, 0), moved = expose(sc, 2, [5, -3]);
  assert.deepEqual(H.alignMTB(ref, moved), [5, -3]);
  const blown = expose(sc, 9); // almost all clipped: no information → null, not a random shift
  assert.equal(H.alignMTB(ref, blown), null);
});

// Analytic environment for stitching tests (direction → radiance with detail).
function env(d) {
  const { yaw, pitch } = G.yawPitchFromDir(d);
  const t = 1 + 0.5 * Math.sin(yaw * 0.31) * Math.sin(pitch * 0.27) + 0.3 * Math.sin(yaw * 0.11 + pitch * 0.09);
  const sun = Math.exp(-((G.wrap180(yaw - 120) / 6) ** 2 + ((pitch - 35) / 6) ** 2)) * 50;
  return [t + sun, t * 0.9 + sun, t * 0.7 + sun * 0.9];
}
function render(b, cam, w, h) {
  const rgb = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(env(G.unproject(b, cam, (x + 0.5) / w * 2 - 1, 1 - (y + 0.5) / h * 2)), (y * w + x) * 3);
  return { w, h, rgb };
}

test('stitch: gyro error is corrected and the panorama matches the scene', () => {
  const hf = 50, vf = 65, cam = G.camFromFov(hf, vf), pts = G.planPoints(hf, vf, 0.3);
  const W = 512, pano = S.createPano(W), guide = S.createPano(512);
  // Realistic phone error: yaw drifts (random walk, gyro integration); pitch/roll come from gravity (small jitter).
  let rnd = 7; const u = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647 - 0.5; let drift = 0;
  let corrected = 0, errBefore = 0, errAfter = 0;
  const angle = (a, b) => Math.acos(Math.min(1, G.dot(a.f, b.f))) * G.R2D;
  pts.forEach((p, i) => {
    const truth = G.basisLookAt(p.yaw, p.pitch);
    const img = render(truth, cam, 120, 156), gain = i === 0 ? 1 : 0.7; // auto-exposure drift between directions
    for (let k = 0; k < img.rgb.length; k++) img.rgb[k] *= gain;
    drift += u() * 0.8;
    const sensor = i === 0 ? truth : G.perturbBasis(G.rotateBasisYaw(truth, drift + u() * 0.6), 0, u() * 0.4, u() * 0.4); // frame 0 anchors the pano
    const r = i === 0 ? { basis: sensor, gain: 1 } : S.refinePose(guide, img, sensor, cam);
    if (r.corrected) corrected++;
    errBefore += angle(sensor, truth); errAfter += angle(r.basis, truth);
    S.splat(guide, img, r.basis, cam, r.gain); S.splat(pano, img, r.basis, cam, r.gain);
  });
  const out = S.finalize(pano);
  assert.ok(out.missing < 0.001, `missing ${out.missing}`);
  // compare against the truth, relative to the first frame's exposure (gain 1)
  let err = 0, n = 0;
  for (let j = 20; j < out.h - 20; j += 3) for (let i = 0; i < out.w; i += 3) {
    const lon = ((i + 0.5) / out.w - 0.5) * 360, lat = 90 - (j + 0.5) / out.h * 180, t = env(G.dirFromYawPitch(lon, lat));
    if (t[0] > 3) continue; // skip the sun core: tiny misregistration dominates there
    err += Math.abs(Math.log2(out.rgb[(j * out.w + i) * 3] / t[0])); n++;
  }
  console.log(`  ${pts.length} directions, ${corrected} pose corrections, mean |radiance error| ${(err / n).toFixed(3)} stops`);
  console.log(`  pose error: ${(errBefore / pts.length).toFixed(2)}° sensor → ${(errAfter / pts.length).toFixed(2)}° refined`);
  assert.ok(errAfter < errBefore * 0.7, 'refinement reduces pose error');
  assert.ok(err / n < 0.08, `mean log error ${err / n}`);
});

// Test-only EXR decoder for the ZIP path (validates reorder + predictor round trip).
async function decodeEXR(blob) {
  const u8 = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(u8.buffer);
  let p = 8; const attrs = {};
  while (u8[p]) {
    let e = p; while (u8[e]) e++; const name = new TextDecoder().decode(u8.subarray(p, e)); p = e + 1;
    e = p; while (u8[e]) e++; p = e + 1; const size = dv.getInt32(p, true); attrs[name] = u8.slice(p + 4, p + 4 + size); p += 4 + size;
  }
  p++;
  const box = new DataView(attrs.dataWindow.buffer), w = box.getInt32(8, true) + 1, h = box.getInt32(12, true) + 1, zip = attrs.compression[0] === 3;
  const chunks = Math.ceil(h / (zip ? 16 : 1)), rgb = new Float32Array(w * h * 3);
  const half = v => { const s = v >> 15 ? -1 : 1, e = (v >> 10) & 31, m = v & 1023; return s * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * m / 1024); };
  for (let c = 0; c < chunks; c++) {
    const off = Number(dv.getBigUint64(p + c * 8, true)), y0 = dv.getInt32(off, true), size = dv.getInt32(off + 4, true), lines = Math.min(zip ? 16 : 1, h - y0);
    let data = u8.slice(off + 8, off + 8 + size);
    if (size < lines * w * 6) {
      const t = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      for (let i = 1; i < t.length; i++) t[i] = (t[i - 1] + t[i] - 128) & 0xff;
      data = new Uint8Array(t.length); const hh = (t.length + 1) >> 1;
      for (let i = 0; i < t.length; i++) data[i] = i % 2 ? t[hh + (i >> 1)] : t[i >> 1];
    }
    const d = new DataView(data.buffer);
    for (let l = 0; l < lines; l++) for (let ci = 0; ci < 3; ci++) for (let x = 0; x < w; x++)
      rgb[((y0 + l) * w + x) * 3 + (2 - ci)] = half(d.getUint16(((l * 3 + ci) * w + x) * 2, true));
  }
  return { w, h, rgb };
}

test('EXR: half float, ZIP compressed, round trips linear values', async () => {
  const img = scene(70, 37); // odd sizes exercise partial chunks
  img.rgb[5] = 70000; // above half range → clamped, never Inf
  for (const compression of ['zip', 'none']) {
    const back = await decodeEXR(await encodeEXR(img, { compression }));
    assert.equal(back.w, 70); assert.equal(back.h, 37);
    for (let i = 0; i < img.rgb.length; i++) {
      const want = Math.min(65504, img.rgb[i]);
      assert.ok(Math.abs(back.rgb[i] - want) <= want * 1e-3 + 1e-7, `px ${i}: ${back.rgb[i]} vs ${want}`);
    }
  }
  assert.equal(toHalf(1), 0x3c00); assert.equal(toHalf(65504), 0x7bff); assert.equal(toHalf(2 ** -24), 1);
});

test('Radiance HDR: RGBE round trip within 1%', async () => {
  const img = scene(40, 10), u8 = new Uint8Array(await encodeHDR(img).arrayBuffer());
  const text = new TextDecoder().decode(u8.subarray(0, 80)), start = text.indexOf('+X 40\n') + 6;
  assert.ok(text.startsWith('#?RADIANCE') && start > 6);
  for (let p = 0; p < 400; p++) {
    const e = u8[start + p * 4 + 3] - 128, v = (u8[start + p * 4 + 1] + 0.5) * 2 ** (e - 8), want = img.rgb[p * 3 + 1];
    assert.ok(Math.abs(v - want) / want < 0.01, `px ${p}`);
  }
});

test('ZIP: CRC and round trip', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const big = new Uint8Array(100000).map((_, i) => i * 7);
  const zip = await writeZip([{ name: 'session.json', data: '{"a":1}' }, { name: 'frames/ação.jpg', data: new Blob([big]) }]);
  const back = await readZip(await zip.arrayBuffer());
  assert.equal(new TextDecoder().decode(back.get('session.json')), '{"a":1}');
  assert.deepEqual(back.get('frames/ação.jpg'), big);
});

test('EXIF: reads exposure tags, null when absent', () => {
  // Minimal JPEG with an Exif IFD0 → ExifIFD containing ExposureTime 1/250, FNumber 1.8, ISO 50.
  const tiff = [], u16 = v => tiff.push(v & 255, v >> 8), u32 = v => { u16(v & 0xffff); u16(v >>> 16); };
  tiff.push(0x49, 0x49); u16(42); u32(8);
  u16(1); u16(0x8769); u16(4); u32(1); u32(26); u32(0);            // IFD0 → Exif IFD at 26
  u16(3); u16(0x829a); u16(5); u32(1); u32(68); u16(0x829d); u16(5); u32(1); u32(76); u16(0x8827); u16(3); u32(1); u32(50); u32(0);
  u32(1); u32(250); u32(18); u32(10);                                // rationals at 68 and 76
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff], len = app1.length + 2;
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xd9]);
  const ex = readExif(jpg.buffer);
  near(ex.ExposureTime, 1 / 250, 1e-12, 't'); near(ex.FNumber, 1.8, 1e-12, 'N'); assert.equal(ex.ISO, 50);
  near(exposureLog2(ex), Math.log2(1 / 250 * 0.5 / 3.24), 1e-9, 'EV');
  assert.equal(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer), null);
});
