// End-to-end: synthetic bracketed session → processSession → verdict and radiance. decode is the identity
// (the "blobs" are already RGBA images), so this runs in Node without a JPEG decoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../app/js/geometry.js';
import { processSession, processEquirectSet } from '../app/js/pipeline.js';

let SUN = 3; // −2 EV records up to 4.0 unclipped
const srgb = v => { v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)); };
function env(d) {
  const { yaw, pitch } = G.yawPitchFromDir(d);
  const t = 0.3 + 0.15 * Math.sin(yaw * 0.31) * Math.sin(pitch * 0.27) + 0.1 * Math.sin(yaw * 0.11 + pitch * 0.09);
  const sun = Math.hypot(G.wrap180(yaw - 100), pitch - 30) < 4 ? SUN : 0;
  return [t + sun, t * 0.9 + sun, t * 0.8 + sun];
}
function shoot(b, cam, w, h, ev) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const L = env(G.unproject(b, cam, (x + 0.5) / w * 2 - 1, 1 - (y + 0.5) / h * 2)), o = (y * w + x) * 4;
    data[o] = srgb(L[0] * 2 ** ev); data[o + 1] = srgb(L[1] * 2 ** ev); data[o + 2] = srgb(L[2] * 2 ** ev); data[o + 3] = 255;
  }
  return { w, h, data };
}
// opts: claimed (wrong) FOV stored in the session, per-direction auto-exposure spread (EV) and EXIF.
function session(evsShot, kind, { claimHfov = 50, aeSpread = 0, exif = false } = {}) {
  const hfov = 50, vfov = 63.2, cam = G.camFromFov(hfov, vfov), points = G.planPoints(hfov, vfov, 0.25), blobs = {}, captures = {};
  const ratio = Math.tan(vfov * G.D2R / 2) / Math.tan(hfov * G.D2R / 2);
  let drift = 0, s = 11; const u = () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5;
  for (const p of points) {
    const truth = G.basisLookAt(p.yaw, p.pitch);
    const basis = p.id ? G.rotateBasisYaw(truth, (drift += u() * 0.6)) : truth;
    const ae = p.id ? u() * 2 * aeSpread : 0; // this direction's auto-exposure offset, EV
    const frames = evsShot.map((ev, k) => {
      const key = `s/${p.id}_${k}`; blobs[key] = shoot(truth, cam, 96, 122, ev + ae);
      return { key, requestedEV: [-2, 0, 2][k] ?? 0, reported: {}, ...(exif ? { exif: { ExposureTime: 0.01 * 2 ** (ev + ae), ISO: 100, FNumber: 1.78 } } : {}) };
    });
    captures[p.id] = { label: p.label, basis, frames };
  }
  const claimV = 2 * Math.atan(ratio * Math.tan(claimHfov * G.D2R / 2)) * G.R2D;
  return { session: { mode: 'real', camera: { hfov: claimHfov, vfov: claimV, k1: 0, calibrated: claimHfov === hfov }, plan: { points }, captures, device: { exposure: { kind } } }, blobs };
}
function meanLogError(pano) {
  let e = 0, n = 0;
  for (let j = 30; j < pano.h - 30; j += 2) for (let i = 0; i < pano.w; i += 2) {
    const t = env(G.dirFromYawPitch((i + 0.5) / pano.w * 360 - 180, 90 - (j + 0.5) / pano.h * 180))[1];
    if (t > 1) continue; e += Math.abs(Math.log2(pano.rgb[(j * pano.w + i) * 3 + 1] / t)); n++;
  }
  return e / n;
}
const decode = async img => img;

test('real bracket session → HDR panorama with radiance above 1 (sun) recovered', async () => {
  const { session: s, blobs } = session([-2, 0, 2], 'compensation');
  const { pano, report } = await processSession({ session: s, blobs, W: 512, decode });
  assert.equal(report.verdict, 'hdr');
  assert.equal(report.bracketValid, s.plan.points.length);
  const evs = report.directions.flatMap(d => d.frames.map(f => f.usedEV)).filter(v => v !== 0);
  assert.ok(evs.every(v => Math.abs(Math.abs(v) - 2) < 0.15), 'measured EVs ≈ ±2: ' + evs.slice(0, 6));
  // sun = 3.0 (3× above the LDR clip level): the merge must recover it, not stop at 1
  let max = 0; for (let i = 1; i < pano.rgb.length; i += 3) max = Math.max(max, pano.rgb[i]);
  console.log(`  ${report.directions.length} directions · DR ${report.dynamicRange.stops} stops · sun ${max.toFixed(2)} (true ${SUN + 0.3}) · max yaw fix ${report.maxYawCorrectionDeg}°`);
  assert.ok(Math.abs(max - (SUN + 0.3)) / (SUN + 0.3) < 0.1, `sun radiance ${max}`);
  assert.equal(report.missingFraction, 0);
});

test('camera that ignores the exposure request → LDR, never labelled HDR', async () => {
  const { session: s, blobs } = session([0, 0, 0], 'compensation'); // requested −2/0/+2, got identical frames
  const { pano, report } = await processSession({ session: s, blobs, W: 256, decode });
  assert.equal(report.verdict, 'ldr');
  assert.ok(report.directions.every(d => !d.bracketValid && /não variou/.test(d.reason)));
  let max = 0; for (const v of pano.rgb) max = Math.max(max, v);
  assert.ok(max <= 1.2, 'LDR data stays near the clip level: ' + max);
});

test('external bracketed 360° set without EXIF: EVs measured, reference = median exposure', async () => {
  SUN = 20;
  const W = 256, H = 128, imgs = [4, 0, -4].map(ev => { // shuffled order on purpose
    const data = new Uint8ClampedArray(W * H * 4);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const L = env(G.dirFromYawPitch((i + 0.5) / W * 360 - 180, 90 - (j + 0.5) / H * 180)), o = (j * W + i) * 4; for (let c = 0; c < 3; c++) data[o + c] = srgb(L[c] * 2 ** ev); data[o + 3] = 255; }
    return { w: W, h: H, data };
  });
  const { pano, report } = await processEquirectSet({ blobs: imgs, exifEV: [null, null, null], W: 256, decode });
  assert.equal(report.verdict, 'hdr');
  // +4 EV is 99.8% saturated: not measurable and no EXIF → discarded, never guessed
  assert.deepEqual(report.exposures.map(e => e.usedEV == null ? null : Math.round(e.usedEV)), [null, 0, -4]);
  assert.match(report.exposures[0].source, /descartada/);
  let max = 0; for (let i = 1; i < pano.rgb.length; i += 3) max = Math.max(max, pano.rgb[i]);
  assert.ok(max > 10 && max < 30, `sun ≈ 20 in units of the median exposure, got ${max}`);
});

test('wrong FOV in the session is recovered from the images', async () => {
  SUN = 3;
  const { session: s, blobs } = session([0], 'none', { claimHfov: 43 }); // true 50°
  const { pano, report } = await processSession({ session: s, blobs, W: 512, decode });
  console.log(`  FOV claimed 43° → estimated ${report.fov.used.hfov}° (true 50°) from ${report.fov.estimated?.pairs} pairs · error ${meanLogError(pano).toFixed(3)} stops`);
  assert.ok(Math.abs(report.fov.used.hfov - 50) < 1.2, 'hfov ' + report.fov.used.hfov);
  assert.ok(meanLogError(pano) < 0.12);
});

test('auto-exposure differing per direction: EXIF normalizes radiance, no bracketing needed', async () => {
  const { session: s, blobs } = session([0], 'none', { aeSpread: 1.5, exif: true });
  const { pano, report } = await processSession({ session: s, blobs, W: 512, decode });
  assert.equal(report.verdict, 'ldr');
  assert.match(report.exposureNormalization, /EXIF/);
  const err = meanLogError(pano);
  console.log(`  ±1.5 EV auto-exposure, EXIF normalization: mean error ${err.toFixed(3)} stops, gain range ${report.gainRangeEV} EV`);
  assert.ok(err < 0.12, 'err ' + err);
});
