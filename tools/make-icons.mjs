// Generates the PWA icons (aperture mark, prototype colours) as PNG with no dependencies.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out;
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // 4×4 supersampling for smooth edges
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) { const c = pixel((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size); r += c[0]; g += c[1]; b += c[2]; }
    raw.set([r / 16, g / 16, b / 16, 255], y * (size * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BG = [20, 25, 29], ACC = [93, 224, 189], SOFT = [34, 60, 54];
function icon(u, v) {
  const x = u - 0.5, y = v - 0.5, r = Math.hypot(x, y), a = Math.atan2(y, x);
  if (r > 0.3 || r < 0.1) return r < 0.34 && r > 0.3 ? SOFT : BG;
  // six aperture blades: a pinwheel of straight edges
  const k = ((a + Math.PI) / (Math.PI / 3)) % 1;
  return r * Math.cos((k - 0.5) * Math.PI / 3) > 0.1 + 0.2 * k ? ACC : (k < 0.06 ? BG : ACC.map(c => c * 0.75));
}
mkdirSync('app/icons', { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) writeFileSync('app/icons/' + name, png(size, icon));
console.log('icons ok');
