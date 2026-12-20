// Session → linear equirectangular panorama. Runs in a Web Worker (or the main thread as fallback).
// decode(blob) → { w, h, data: RGBA } is injected so the same code works in both places.
import { camFromFov } from './geometry.js';
import { alignMTB, measureEV, mergeHDR, linearize, downscaleHDR, dynamicRange, LIN } from './hdr.js';
import { createPano, splat, refinePose, finalize, shrinkPano } from './stitch.js';

const MIN_SPREAD = 1; // EV: a bracket must show at least this much measured spread to count as HDR

// Bracket → HDR for one direction. Exposure used for each frame: reported shutter time ratio when the
// browser really controls the shutter, otherwise the exposure measured from the pixels themselves.
export function mergeDirection(imgs, meta, control) {
  const ref = meta.reduce((b, f, i) => Math.abs(f.requestedEV) < Math.abs(meta[b].requestedEV) ? i : b, 0);
  const info = meta.map(() => ({}));
  if (imgs.length < 2) return { hdr: linearize(imgs[ref]), ref, info, valid: false, spread: 0, reason: 'uma exposição' };
  const frames = [];
  imgs.forEach((img, k) => {
    const found = k === ref ? [0, 0] : alignMTB(imgs[ref], img), shift = found ?? [0, 0];
    const m = k === ref ? { ev: 0 } : measureEV(imgs[ref], img, shift);
    const tRef = meta[ref].reported?.exposureTime, tK = meta[k].reported?.exposureTime;
    const reportedEV = control === 'time' && tRef > 0 && tK > 0 ? Math.log2(tK / tRef) : null;
    // Only values the camera itself reported (shutter time, EXIF) may stand in for a measurement. A mere
    // request is not evidence: the browser may have ignored it. No evidence → the frame is left out.
    const exifEV = meta[k].exif ? meta[k].requestedEV : null;
    let ev = m ? m.ev : reportedEV ?? exifEV, source = m ? 'medido' : reportedEV != null ? 'informado pelo navegador' : exifEV != null ? 'EXIF' : null;
    if (reportedEV != null && m && Math.abs(m.ev - reportedEV) < 0.5) { ev = reportedEV; source = 'informado (confirmado pela medição)'; }
    info[k] = { shift, aligned: found ? 'MTB' : 'pulado (imagem saturada ou escura demais)', measuredEV: m ? +m.ev.toFixed(2) : null, reportedEV: reportedEV != null ? +reportedEV.toFixed(2) : null, usedEV: ev != null ? +ev.toFixed(2) : null, source: source ?? 'descartada: exposição não mensurável e não informada' };
    if (ev != null) frames.push({ img, ev, shift, k });
  });
  const evs = frames.map(f => f.ev), spread = Math.max(...evs) - Math.min(...evs);
  if (frames.length < 2 || spread < MIN_SPREAD) return { hdr: linearize(imgs[ref]), ref, info, valid: false, spread, reason: `exposição não variou de fato (${spread.toFixed(2)} EV medidos)` };
  const merged = mergeHDR(frames, frames.findIndex(f => f.k === ref));
  return { hdr: merged, ref, info, valid: true, spread, stats: merged.stats };
}

export async function processSession({ session, blobs, W, decode, onProgress = () => {} }) {
  const cam = camFromFov(session.camera.hfov, session.camera.vfov, session.camera.k1 || 0);
  const pano = createPano(W), guide = createPano(512);
  const caps = session.plan.points.map(p => session.captures[p.id]).filter(Boolean);
  if (!caps.length) throw new Error('Nenhuma direção capturada.');
  const report = { directions: [], width: W, height: W / 2, mode: session.mode };
  const control = session.device?.exposure?.kind ?? 'none';
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    onProgress({ step: `Direção ${i + 1}/${caps.length}: fusão`, value: i / caps.length });
    const imgs = [];
    for (const f of c.frames) imgs.push(await decode(blobs[f.key]));
    const m = mergeDirection(imgs, c.frames, control);
    imgs.length = 0;
    // prefilter to the pano's angular resolution (avoids aliasing), and a tiny copy for pose refinement
    const fine = downscaleHDR(m.hdr, Math.floor(m.hdr.w / Math.max(16, Math.ceil(session.camera.hfov / 360 * W * 1.5))));
    const small = downscaleHDR(fine, Math.floor(fine.w / Math.max(16, Math.ceil(session.camera.hfov / 360 * 512 * 1.5))));
    onProgress({ step: `Direção ${i + 1}/${caps.length}: alinhamento`, value: (i + 0.5) / caps.length });
    const r = i === 0 ? { basis: c.basis, gain: 1, corrected: false, overlap: 0 } : refinePose(guide, small, c.basis, cam);
    splat(guide, small, r.basis, cam, r.gain);
    splat(pano, fine, r.basis, cam, r.gain);
    report.directions.push({
      point: c.label, bracketValid: m.valid, spreadEV: +m.spread.toFixed(2), reason: m.reason ?? null, frames: m.info,
      ghostRejected: m.stats ? +m.stats.ghostRejected.toFixed(4) : null, unresolved: m.stats ? +m.stats.unresolved.toFixed(4) : null,
      yawCorrectionDeg: r.yawDeg ?? 0, poseCorrected: !!r.corrected, matchNCC: r.ncc ?? null, overlapSamples: r.overlap,
      gain: +r.gain.toFixed(3), shakeDegPerSec: c.shakeDegPerSec ?? null, movedDeg: c.movedDeg ?? null,
    });
    await new Promise(res => setTimeout(res, 0));
  }
  onProgress({ step: 'Preenchendo lacunas', value: 0.97 });
  const out = finalize(pano);
  Object.assign(report, summarize(report.directions, session, out));
  return { pano: out, report, preview: shrinkPano(out, Math.min(1024, W)) };
}

function summarize(dirs, session, out) {
  const valid = dirs.filter(d => d.bracketValid).length, total = session.plan.points.length;
  const verdict = session.mode === 'demo' ? 'demo' : valid >= Math.max(1, dirs.length * 0.9) ? 'hdr' : valid > 0 ? 'hdr-parcial' : 'ldr';
  const yaw = dirs.map(d => Math.abs(d.yawCorrectionDeg));
  return {
    verdict, directionsCaptured: dirs.length, directionsPlanned: total, bracketValid: valid,
    missingFraction: +out.missing.toFixed(4), maxYawCorrectionDeg: Math.max(0, ...yaw),
    gainRangeEV: +Math.log2(Math.max(...dirs.map(d => d.gain)) / Math.min(...dirs.map(d => d.gain))).toFixed(2),
    dynamicRange: dynamicRange(out),
    radiometry: 'Linear, relativo à exposição de referência da primeira direção. Curva de resposta assumida: sRGB.',
  };
}

// Bracketed 360° panoramas made elsewhere (already equirectangular). evs from EXIF or measured.
export async function processEquirectSet({ blobs, exifEV, W, decode, onProgress = () => {} }) {
  const imgs = [];
  for (let i = 0; i < blobs.length; i++) { onProgress({ step: `Decodificando ${i + 1}/${blobs.length}`, value: i / blobs.length / 2 }); imgs.push(await decode(blobs[i])); }
  const { w, h } = imgs[0];
  if (imgs.some(im => im.w !== w || im.h !== h)) throw new Error('As imagens precisam ter o mesmo tamanho.');
  if (Math.abs(w / h - 2) > 0.02) throw new Error(`Não é equiretangular 2:1 (${w}×${h}).`);
  // reference = median exposure by EXIF when present, else by brightness
  // Reference = median exposure (EXIF when every file has it, else mean brightness). Only picks the
  // reference; the merge itself uses the exposure measured from the pixels.
  const haveExif = exifEV.every(v => v != null);
  const key = haveExif ? exifEV : imgs.map(im => { let s = 0; for (let i = 0; i < im.data.length; i += 4 * 97) s += LIN[im.data[i + 1]]; return Math.log2(s + 1e-9); });
  const mid = [...key].sort((a, b) => a - b)[key.length >> 1];
  const meta = key.map(k => ({ requestedEV: k - mid, exif: haveExif }));
  onProgress({ step: 'Alinhando e fundindo', value: 0.6 });
  const m = mergeDirection(imgs, meta, 'none');
  const factor = Math.max(1, Math.floor(w / W));
  const pano = downscaleHDR(m.hdr, factor);
  const report = {
    mode: 'importado-360', verdict: m.valid ? 'hdr' : 'ldr', width: pano.w, height: pano.h, exposures: m.info.map((x, i) => ({ ...x, exifEV: exifEV[i] })),
    spreadEV: +m.spread.toFixed(2), reason: m.reason ?? null, dynamicRange: dynamicRange(pano), missingFraction: 0,
    radiometry: 'Linear, relativo à exposição mediana. Curva de resposta assumida: sRGB.',
  };
  return { pano, report, preview: shrinkPano(pano, Math.min(1024, pano.w)) };
}
