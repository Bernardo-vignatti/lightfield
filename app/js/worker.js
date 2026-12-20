// Processing worker: keeps the UI responsive. Holds the last full-resolution result for encoding.
import { processSession, processEquirectSet } from './pipeline.js';
import { encodeEXR, encodeHDR } from './writers.js';

let last = null;

// maxW: optional size hint, the GPU scales while drawing (much cheaper than shrinking 12 MP in JS)
async function decode(blob, maxW) {
  const bmp = await createImageBitmap(blob), k = maxW && bmp.width > maxW ? maxW / bmp.width : 1;
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k)), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
  const d = x.getImageData(0, 0, c.width, c.height);
  return { w: d.width, h: d.height, data: d.data };
}

self.onmessage = async ({ data: msg }) => {
  try {
    if (msg.type === 'probe') { self.postMessage({ type: 'probe', ok: typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function' }); return; }
    if (msg.type === 'process' || msg.type === 'equirect') {
      last = null;
      const onProgress = p => self.postMessage({ type: 'progress', ...p });
      const res = msg.type === 'process'
        ? await processSession({ ...msg, decode, onProgress })
        : await processEquirectSet({ ...msg, decode, onProgress });
      last = res;
      const prev = res.preview;
      self.postMessage({ type: 'done', report: res.report, preview: prev }, [prev.rgb.buffer]);
    }
    if (msg.type === 'encode') {
      if (!last) throw new Error('Nada processado nesta sessão do app. Processe novamente.');
      const blob = msg.format === 'hdr' ? encodeHDR(last.pano) : await encodeEXR(last.pano);
      self.postMessage({ type: 'file', format: msg.format, blob });
    }
  } catch (e) {
    self.postMessage({ type: 'error', message: e?.message || String(e) });
  }
};
