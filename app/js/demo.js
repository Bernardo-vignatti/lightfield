// Demonstration camera: renders a view of a bundled CC0 panorama (Ballawley Park, Poly Haven).
// Clearly simulated: single LDR exposure, no bracketing, sessions flagged mode = 'demo'.

// Perspective view of an equirectangular RGBA image ({ data, width, height }) for camera basis b.
export function renderView(src, b, cam, w, h, canvas) {
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d'), out = ctx.createImageData(w, h), d = out.data, s = src.data, sw = src.width, sh = src.height;
  for (let y = 0; y < h; y++) {
    const py = (1 - 2 * (y + 0.5) / h) * cam.tanV;
    for (let x = 0; x < w; x++) {
      const px = (2 * (x + 0.5) / w - 1) * cam.tanH;
      const vx = b.f[0] + px * b.r[0] + py * b.u[0], vy = b.f[1] + px * b.r[1] + py * b.u[1], vz = b.f[2] + px * b.r[2] + py * b.u[2];
      const lon = Math.atan2(vx, vy), lat = Math.atan2(vz, Math.hypot(vx, vy));
      // bilinear, wrapping in longitude
      const fx = (lon / (2 * Math.PI) + 0.5) * sw - 0.5, fy = Math.min(sh - 1.001, Math.max(0, (0.5 - lat / Math.PI) * sh - 0.5));
      const x0 = Math.floor(fx), y0 = fy | 0, ax = fx - x0, ay = fy - y0;
      const xa = ((x0 % sw) + sw) % sw, xb = (xa + 1) % sw, r0 = y0 * sw, r1 = r0 + sw;
      const i00 = (r0 + xa) * 4, i10 = (r0 + xb) * 4, i01 = (r1 + xa) * 4, i11 = (r1 + xb) * 4, j = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) d[j + c] = (s[i00 + c] * (1 - ax) + s[i10 + c] * ax) * (1 - ay) + (s[i01 + c] * (1 - ax) + s[i11 + c] * ax) * ay;
      d[j + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

export class DemoCamera {
  constructor(canvas) { this.canvas = canvas; this.src = null; }
  async load(url) {
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
    this.src = x.getImageData(0, 0, c.width, c.height);
  }
  render(b, cam, w, h, target = this.canvas) { renderView(this.src, b, cam, w, h, target); }
  async grab(b, cam, w, h) {
    const c = document.createElement('canvas'); this.render(b, cam, w, h, c);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95));
    return { blob, method: 'demonstração (render do panorama de exemplo)', w, h };
  }
}
