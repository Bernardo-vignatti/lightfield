// Writes a synthetic linear HDR sky (sky ≈ 1, sun disc = 5000) as EXR and HDR, to validate Blender import.
import { writeFileSync, mkdirSync } from 'node:fs';
import { encodeEXR, encodeHDR } from '../app/js/writers.js';
const W = 1024, H = 512, rgb = new Float32Array(W * H * 3);
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
  const lon = ((i + 0.5) / W - 0.5) * 360, lat = 90 - (j + 0.5) / H * 180, o = (j * W + i) * 3;
  const sun = Math.hypot(lon - 90, lat - 40) < 2.5;                       // sun at azimuth +90°, elevation 40°
  const sky = lat > 0 ? [0.6 + 0.4 * lat / 90, 0.8 + 0.2 * lat / 90, 1.0] : [0.15, 0.12, 0.1]; // ground darker
  rgb.set(sun ? [5000, 4800, 4500] : sky, o);
}
mkdirSync('test-output', { recursive: true });
writeFileSync('test-output/synthetic_sun.exr', Buffer.from(await (await encodeEXR({ w: W, h: H, rgb })).arrayBuffer()));
writeFileSync('test-output/synthetic_sun.hdr', Buffer.from(await encodeHDR({ w: W, h: H, rgb }).arrayBuffer()));
console.log('synthetic written');
