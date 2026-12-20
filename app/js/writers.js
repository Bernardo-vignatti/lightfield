// HDR file writers for linear float data. Pure (uses CompressionStream, available in Safari 16.4+ and Node 18+).
// img: { w, h, rgb: Float32Array } linear scene-referred radiance. Nothing here tone maps.

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
// IEEE half with round-to-nearest-even; clamps to the largest finite half (65504) instead of producing Inf.
export function toHalf(v) {
  if (!(v > 0)) return v < 0 ? 0x8000 | toHalf(-v) : 0; // NaN and 0 → 0
  if (v >= 65504) return 0x7bff;
  f32[0] = v; const x = u32[0];
  const e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
  if (e <= 0) return Math.round(v * 16777216); // subnormal half: units of 2^-24
  let h = (e << 10) | (m >>> 13);
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (h & 1))) h++;
  return Math.min(h, 0x7bff);
}

async function zlib(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// OpenEXR scanline, HALF channels B,G,R (alphabetical, as the format requires), ZIP compression (16 lines/chunk).
export async function encodeEXR({ w, h, rgb }, { compression = 'zip' } = {}) {
  const attrs = [];
  const enc = new TextEncoder();
  const attr = (name, type, data) => attrs.push(enc.encode(name + '\0' + type + '\0'), u32le(data.length), data);
  const chlist = []; for (const c of ['B', 'G', 'R']) chlist.push(enc.encode(c + '\0'), i32le(1), new Uint8Array([0, 0, 0, 0]), i32le(1), i32le(1));
  chlist.push(new Uint8Array([0]));
  const zip = compression === 'zip';
  attr('channels', 'chlist', cat(chlist));
  attr('compression', 'compression', new Uint8Array([zip ? 3 : 0]));
  const box = cat([i32le(0), i32le(0), i32le(w - 1), i32le(h - 1)]);
  attr('dataWindow', 'box2i', box);
  attr('displayWindow', 'box2i', box);
  attr('lineOrder', 'lineOrder', new Uint8Array([0]));
  attr('pixelAspectRatio', 'float', f32le(1));
  attr('screenWindowCenter', 'v2f', cat([f32le(0), f32le(0)]));
  attr('screenWindowWidth', 'float', f32le(1));
  const header = cat([new Uint8Array([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]), ...attrs, new Uint8Array([0])]);
  const linesPer = zip ? 16 : 1, nChunks = Math.ceil(h / linesPer), chunks = [];
  for (let c = 0; c < nChunks; c++) {
    const y0 = c * linesPer, lines = Math.min(linesPer, h - y0), raw = new Uint8Array(lines * w * 6), dv = new DataView(raw.buffer);
    let o = 0;
    for (let y = y0; y < y0 + lines; y++) for (const ch of [2, 1, 0]) for (let x = 0; x < w; x++) { dv.setUint16(o, toHalf(rgb[(y * w + x) * 3 + ch]), true); o += 2; }
    let data = raw;
    if (zip) {
      const t = new Uint8Array(raw.length), half = (raw.length + 1) >> 1;
      for (let i = 0, a = 0, b = half; i < raw.length; i += 2) { t[a++] = raw[i]; if (i + 1 < raw.length) t[b++] = raw[i + 1]; }
      for (let i = t.length - 1; i > 0; i--) t[i] = (t[i] - t[i - 1] + 128) & 0xff;
      const z = await zlib(t);
      if (z.length < raw.length) data = z;
    }
    chunks.push(cat([i32le(y0), i32le(data.length), data]));
  }
  const table = new Uint8Array(nChunks * 8), tv = new DataView(table.buffer);
  let off = header.length + table.length;
  chunks.forEach((ch, i) => { tv.setBigUint64(i * 8, BigInt(off), true); off += ch.length; });
  return new Blob([header, table, ...chunks], { type: 'image/x-exr' });
}

// Radiance RGBE (flat, uncompressed scanlines — valid per the format and read by Blender).
export function encodeHDR({ w, h, rgb }) {
  const head = new TextEncoder().encode(`#?RADIANCE\n# LightField linear\nFORMAT=32-bit_rle_rgbe\nEXPOSURE=1.0\n\n-Y ${h} +X ${w}\n`);
  const px = new Uint8Array(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const r = Math.max(0, rgb[p * 3]), g = Math.max(0, rgb[p * 3 + 1]), b = Math.max(0, rgb[p * 3 + 2]), m = Math.max(r, g, b);
    if (m < 1e-32) continue;
    const e = Math.ceil(Math.log2(m) + 1e-9), s = 256 / 2 ** e;
    const ee = Math.max(-128, Math.min(127, e));
    px[p * 4] = Math.min(255, r * s); px[p * 4 + 1] = Math.min(255, g * s); px[p * 4 + 2] = Math.min(255, b * s); px[p * 4 + 3] = ee + 128;
  }
  return new Blob([head, px], { type: 'image/vnd.radiance' });
}

const u32le = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
const i32le = v => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return b; };
const f32le = v => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return b; };
function cat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
