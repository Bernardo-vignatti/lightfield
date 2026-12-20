// Session → linear equirectangular panorama. Runs in a Web Worker (or the main thread as fallback).
// decode(blob) → { w, h, data: RGBA } is injected so the same code works in both places.
import { camFromFov } from './geometry.js';
import { alignMTB, measureEV, mergeHDR, linearize, downscaleHDR, dynamicRange, LIN } from './hdr.js';
import { createPano, splat, refinePose, finalize, shrinkPano, estimateFov } from './stitch.js';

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

// Box-shrink an RGBA image so its width is ≤ maxW (for decoders that ignore the size hint).
function shrinkRGBA(img, maxW) {
  const f = Math.ceil(img.w / maxW); if (f <= 1) return img;
  const w = Math.floor(img.w / f), h = Math.floor(img.h / f), data = new Uint8ClampedArray(w * h * 4), k = 1 / (f * f);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
    let s = 0; for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += img.data[((y * f + j) * img.w + x * f + i) * 4 + c];
    data[(y * w + x) * 4 + c] = s * k;
  }
  return { w, h, data };
}
const CLIP = LIN[250]; // linear value of an 8-bit pixel at the clip level
// Exposure of a frame from its EXIF (t·ISO/N²), null when the camera did not report it.
const exifExposure = f => f?.exif?.ExposureTime > 0 && f.exif.ISO > 0 ? f.exif.ExposureTime * f.exif.ISO / ((f.exif.FNumber || 1) ** 2) : null;

export async function processSession({ session, blobs, W, decode, onProgress = () => {} }) {
  const caps = session.plan.points.map(p => session.captures[p.id]).filter(Boolean);
  if (!caps.length) throw new Error('Nenhuma direção capturada.');
  const report = { directions: [], width: W, height: W / 2, mode: session.mode };
  const control = session.device?.exposure?.kind ?? 'none';
  let hfov = session.camera.hfov, vfov = session.camera.vfov;

  // Phase 1 — small copies of every direction: FOV estimation, pose and gain.
  const items = [];
  for (let i = 0; i < caps.length; i++) {
    onProgress({ step: `Análise ${i + 1}/${caps.length}`, value: 0.3 * i / caps.length });
    const imgs = [];
    for (const f of caps[i].frames) imgs.push(shrinkRGBA(await decode(blobs[f.key], 320), 320));
    const m = mergeDirection(imgs, caps[i].frames, control);
    const img = downscaleHDR(m.hdr, Math.floor(m.hdr.w / 160)); img.clip = m.valid ? 0 : CLIP;
    items.push({ img, basis: caps[i].basis, ref: m.ref });
  }
  const fov = { initial: { hfov, vfov }, source: session.camera.source };
  if (session.mode === 'real' && !session.camera.calibrated) {
    onProgress({ step: 'Estimando o campo de visão pelas imagens', value: 0.32 });
    const est = estimateFov(items, hfov, vfov);
    if (est) { hfov = est.hfov; vfov = est.vfov; Object.assign(fov, { estimated: est, source: `estimado pelas sobreposições (${est.pairs} pares)` }); }
    else fov.note = 'Poucas sobreposições com textura: mantido o FOV da sessão. Calibre em Configurações.';
  }
  report.fov = { ...fov, used: { hfov, vfov } };
  const cam = camFromFov(hfov, vfov, session.camera.k1 || 0);

  // Exposure between directions: EXIF when every reference frame has it (physical), else overlap ratio.
  const E = caps.map((c, i) => exifExposure(c.frames[items[i].ref]));
  const useExif = E.every(e => e != null);
  report.exposureNormalization = useExif ? 'EXIF (tempo × ISO / N²)' : 'razão medida nas sobreposições';
  const guide = createPano(512);
  const poses = items.map((it, i) => {
    const r = i === 0 ? { basis: it.basis, gain: 1, corrected: false, overlap: 0 } : refinePose(guide, it.img, it.basis, cam);
    const gain = useExif ? E[0] / E[i] : r.gain;
    splat(guide, it.img, r.basis, cam, gain);
    return { ...r, overlapGain: r.gain, gain };
  });

  // Phase 2 — full resolution with the final geometry.
  const pano = createPano(W);
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i], r = poses[i];
    onProgress({ step: `Direção ${i + 1}/${caps.length}: fusão e projeção`, value: 0.35 + 0.6 * i / caps.length });
    const imgs = [];
    for (const f of c.frames) imgs.push(await decode(blobs[f.key]));
    const m = mergeDirection(imgs, c.frames, control);
    imgs.length = 0;
    // prefilter to the pano's angular resolution (avoids aliasing)
    const fine = downscaleHDR(m.hdr, Math.floor(m.hdr.w / Math.max(16, Math.ceil(hfov / 360 * W * 1.5)))); fine.clip = m.valid ? 0 : CLIP;
    splat(pano, fine, r.basis, cam, r.gain);
    report.directions.push({
      point: c.label, bracketValid: m.valid, spreadEV: +m.spread.toFixed(2), reason: m.reason ?? null, frames: m.info,
      ghostRejected: m.stats ? +m.stats.ghostRejected.toFixed(4) : null, unresolved: m.stats ? +m.stats.unresolved.toFixed(4) : null,
      yawCorrectionDeg: r.yawDeg ?? 0, poseCorrected: !!r.corrected, matchNCC: r.ncc ?? null, overlapSamples: r.overlap,
      gain: +r.gain.toFixed(3), overlapGain: +r.overlapGain.toFixed(3), exifExposure: E[i], shakeDegPerSec: c.shakeDegPerSec ?? null, movedDeg: c.movedDeg ?? null,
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
    // without bracketing, range beyond one frame can only come from auto-exposure differing between directions
    note: valid ? null : 'Sem bracketing: a faixa além de um quadro vem só da autoexposição variar entre direções (dado real, medido). Fontes de luz intensas ficam cortadas.',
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
