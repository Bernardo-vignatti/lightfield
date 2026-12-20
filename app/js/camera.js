// Rear camera via getUserMedia + real exposure bracketing when the browser exposes the controls.
// Nothing here simulates exposure: if a control is absent, the bracket is reported as unavailable.
import { LIN } from './hdr.js';
import { readExif } from './exif.js';

const EXIF_KEYS = ['ExposureTime', 'FNumber', 'ISO', 'ExposureBiasValue', 'FocalLength', 'FocalLengthIn35mmFilm', 'LensModel', 'Model', 'DateTimeOriginal'];
async function exifOf(blob) {
  const e = readExif(await blob.slice(0, 256 * 1024).arrayBuffer());
  return e ? Object.fromEntries(EXIF_KEYS.filter(k => e[k] != null).map(k => [k, e[k]])) : null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RES = { max43: { width: { ideal: 4032 }, height: { ideal: 3024 } }, uhd: { width: { ideal: 3840 }, height: { ideal: 2160 } }, hd: { width: { ideal: 1920 }, height: { ideal: 1080 } } };

export class Camera {
  constructor(video) { this.video = video; this.track = null; this.stream = null; this.caps = {}; }

  static async listDevices() {
    const all = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
    return all.filter(d => d.kind === 'videoinput').map(d => ({ id: d.deviceId, label: d.label || 'Câmera' }));
  }

  async start({ deviceId = '', resolution = 'max43', zoom = 1 } = {}) {
    if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Câmera indisponível: abra o app por HTTPS.');
    this.stop();
    const video = { ...RES[resolution], ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }) };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
    this.track = this.stream.getVideoTracks()[0];
    this.video.srcObject = this.stream;
    await this.video.play();
    for (let i = 0; i < 40 && !this.video.videoWidth; i++) await sleep(50);
    this.caps = this.track.getCapabilities?.() ?? {};
    if (this.caps.zoom && zoom !== 1) {
      const z = Math.max(this.caps.zoom.min, Math.min(this.caps.zoom.max, zoom));
      await this.track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
      await this.settle({ maxMs: 1500 });
    }
    this.imageCapture = typeof ImageCapture === 'function' ? new ImageCapture(this.track) : null;
    return this.describe();
  }

  stop() { this.stream?.getTracks().forEach(t => t.stop()); this.stream = this.track = null; if (this.video) this.video.srcObject = null; }
  settings() { try { return this.track?.getSettings?.() ?? {}; } catch { return {}; } }

  // Which exposure control is really advertised, and its usable EV range.
  exposureControl() {
    const c = this.caps, t = c.exposureTime, e = c.exposureCompensation;
    if (Array.isArray(c.exposureMode) && c.exposureMode.includes('manual') && t && t.max > t.min)
      return { kind: 'time', min: t.min, max: t.max };
    if (e && Number.isFinite(e.min) && Number.isFinite(e.max) && e.max > e.min)
      return { kind: 'compensation', minEV: e.min, maxEV: e.max, step: e.step || 0 };
    return { kind: 'none' };
  }

  // Feasible EV interval relative to the metered exposure.
  evRange() {
    const x = this.exposureControl();
    if (x.kind === 'compensation') return [x.minEV, x.maxEV];
    if (x.kind === 'time') { const base = this.settings().exposureTime; if (base > 0) return [Math.log2(x.min / base), Math.log2(x.max / base)]; return [-2, 2]; }
    return [0, 0];
  }

  describe() {
    const s = this.settings(), v = this.video;
    return { label: this.track?.label ?? '', width: v.videoWidth, height: v.videoHeight, settings: s, capabilities: this.caps, exposure: this.exposureControl(), takePhoto: !!this.imageCapture?.takePhoto };
  }

  // Lock focus / white balance / ISO when advertised. Returns what was really applied (from getSettings).
  async lock() {
    const c = this.caps, s = this.settings(), adv = {}, notes = [];
    if (c.focusMode?.includes('manual') && c.focusDistance) adv.focusMode = 'manual';
    else if (c.focusMode?.includes('single-shot')) adv.focusMode = 'single-shot';
    if (c.whiteBalanceMode?.includes('manual')) { adv.whiteBalanceMode = 'manual'; if (s.colorTemperature) adv.colorTemperature = s.colorTemperature; }
    if (c.iso && s.iso) adv.iso = s.iso;
    if (!Object.keys(adv).length) return { applied: {}, notes: ['Foco, balanço de branco e ISO não são controláveis neste navegador.'] };
    try { await this.track.applyConstraints({ advanced: [adv] }); } catch (e) { notes.push('Bloqueio recusado: ' + e.message); }
    const after = this.settings();
    return { applied: Object.fromEntries(Object.keys(adv).map(k => [k, after[k] ?? null])), notes };
  }

  async unlock() {
    const c = this.caps, adv = {};
    if (c.exposureMode?.includes('continuous')) adv.exposureMode = 'continuous';
    if (c.exposureCompensation) adv.exposureCompensation = 0;
    if (c.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
    if (c.whiteBalanceMode?.includes('continuous')) adv.whiteBalanceMode = 'continuous';
    if (Object.keys(adv).length) await this.track?.applyConstraints({ advanced: [adv] }).catch(() => {});
  }

  // Mean linear luminance of a tiny copy of the current frame (for settle detection and measured EV).
  meter() {
    const c = this._meter ??= Object.assign(document.createElement('canvas'), { width: 48, height: 64 }), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(this.video, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height).data; let s = 0, n = 0, clipped = 0;
    for (let i = 0; i < d.length; i += 4) { const z = Math.max(d[i], d[i + 1], d[i + 2]); if (z > 250) clipped++; s += 0.2126 * LIN[d[i]] + 0.7152 * LIN[d[i + 1]] + 0.0722 * LIN[d[i + 2]]; n++; }
    return { mean: s / n, clipped: clipped / n };
  }

  nextFrame() {
    return new Promise(r => this.video.requestVideoFrameCallback ? this.video.requestVideoFrameCallback(() => r()) : setTimeout(r, 34));
  }

  // Wait until the image stops changing after a constraint change (real auto-exposure settling).
  async settle({ minMs = 250, maxMs = 3000, tol = 0.015 } = {}) {
    const t0 = performance.now(); let prev = null, calm = 0;
    while (performance.now() - t0 < maxMs) {
      await this.nextFrame();
      const m = this.meter().mean;
      if (prev != null && Math.abs(m - prev) / Math.max(prev, 1e-4) < tol) calm++; else calm = 0;
      prev = m;
      if (calm >= 3 && performance.now() - t0 >= minMs) return { ms: Math.round(performance.now() - t0), settled: true };
    }
    return { ms: maxMs, settled: false };
  }

  async grab(method = 'frame') {
    if (method === 'photo' && this.imageCapture?.takePhoto) {
      const blob = await this.imageCapture.takePhoto();
      const bmp = await createImageBitmap(blob); const w = bmp.width, h = bmp.height; bmp.close?.();
      return { blob, method: 'ImageCapture.takePhoto', w, h, exif: await exifOf(blob) };
    }
    const v = this.video, c = this._full ??= document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Falha ao codificar o quadro')), 'image/jpeg', 0.95));
    return { blob, method: 'frame de vídeo → JPEG 95%', w: c.width, h: c.height };
  }

  // Field of view from a test photo's EXIF (35 mm-equivalent focal length refers to the 43.27 mm diagonal).
  async probeFov() {
    if (!this.imageCapture?.takePhoto) return null;
    try {
      const { w, h, exif } = await this.grab('photo'), f = exif?.FocalLengthIn35mmFilm;
      if (!(f > 0)) return null;
      const diag = Math.hypot(w, h), fov = side => 2 * Math.atan(43.27 * side / diag / 2 / f) * 180 / Math.PI;
      return { hfov: +fov(w).toFixed(2), vfov: +fov(h).toFixed(2), f35: f, model: exif.Model ?? null, lens: exif.LensModel ?? null };
    } catch { return null; }
  }

  // Real bracket. evs: requested offsets. Returns frames with requested, effective (reported) and measured exposure.
  async bracket(evs, { method = 'frame', onStep } = {}) {
    const x = this.exposureControl(), frames = [];
    const base = this.settings();
    if (x.kind === 'none') evs = [0];
    let meterRef = null;
    try {
      if (x.kind === 'time') await this.track.applyConstraints({ advanced: [{ exposureMode: 'manual', exposureTime: base.exposureTime, ...(base.iso ? { iso: base.iso } : {}) }] });
      // Middle exposure first so the reference is taken before anything drifts.
      const order = evs.map((ev, i) => i).sort((a, b) => Math.abs(evs[a]) - Math.abs(evs[b]));
      for (const i of order) {
        const ev = evs[i]; let requested = ev, constraint = null;
        if (x.kind === 'time') {
          const t = Math.min(x.max, Math.max(x.min, base.exposureTime * 2 ** ev));
          requested = Math.log2(t / base.exposureTime); constraint = { exposureMode: 'manual', exposureTime: t };
        } else if (x.kind === 'compensation') {
          let v = Math.min(x.maxEV, Math.max(x.minEV, ev)); if (x.step) v = Math.round(v / x.step) * x.step;
          requested = v; constraint = { exposureCompensation: v };
        }
        onStep?.({ ev, index: frames.length, total: evs.length, phase: 'apply' });
        if (constraint) await this.track.applyConstraints({ advanced: [constraint] });
        const settle = constraint ? await this.settle() : { ms: 0, settled: true };
        const meter = this.meter();
        const shot = await this.grab(method);
        const reported = this.settings();
        if (meterRef == null) meterRef = meter.mean;
        frames.push({
          requestedEV: requested, targetEV: ev, reported: pick(reported), settleMs: settle.ms, settled: settle.settled,
          quickMeasuredEV: meterRef > 0 && meter.mean > 0 ? +Math.log2(meter.mean / meterRef).toFixed(2) : null, clipped: +meter.clipped.toFixed(3),
          ...shot,
        });
        onStep?.({ ev, index: frames.length, total: evs.length, phase: 'done', frame: frames.at(-1) });
      }
    } finally {
      if (x.kind === 'time') await this.track.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] }).catch(() => {});
      if (x.kind === 'compensation') await this.track.applyConstraints({ advanced: [{ exposureCompensation: 0 }] }).catch(() => {});
    }
    return frames.sort((a, b) => a.requestedEV - b.requestedEV);
  }
}

const KEYS = ['exposureMode', 'exposureTime', 'exposureCompensation', 'iso', 'whiteBalanceMode', 'colorTemperature', 'focusMode', 'focusDistance', 'width', 'height', 'frameRate', 'zoom'];
const pick = s => Object.fromEntries(KEYS.filter(k => s[k] !== undefined).map(k => [k, s[k]]));
