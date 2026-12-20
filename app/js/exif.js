// Reads the few EXIF tags that matter for exposure. Returns only what the file really contains.
const TAGS = {
  0x010f: 'Make', 0x0110: 'Model', 0x0112: 'Orientation', 0x829a: 'ExposureTime', 0x829d: 'FNumber', 0x8827: 'ISO',
  0x9003: 'DateTimeOriginal', 0x9204: 'ExposureBiasValue', 0x920a: 'FocalLength', 0xa405: 'FocalLengthIn35mmFilm', 0xa432: 'LensSpecification', 0xa434: 'LensModel',
};

export function readExif(buf) {
  const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (dv.byteLength < 4 || dv.getUint16(0) !== 0xffd8) return null;
  let p = 2;
  while (p + 4 < dv.byteLength) {
    const marker = dv.getUint16(p), len = dv.getUint16(p + 2);
    if (marker === 0xffe1 && dv.getUint32(p + 4) === 0x45786966) return parseTiff(dv, p + 10);
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    p += 2 + len;
  }
  return null;
}

function parseTiff(dv, t) {
  const le = dv.getUint16(t) === 0x4949, u16 = o => dv.getUint16(t + o, le), u32 = o => dv.getUint32(t + o, le), out = {};
  const value = (type, count, off) => {
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 1, at = size * count > 4 ? u32(off) : off;
    const one = i => {
      const o = at + i * size;
      switch (type) {
        case 3: return u16(o); case 4: return u32(o); case 9: return dv.getInt32(t + o, le);
        case 5: return u32(o) / (u32(o + 4) || 1); case 10: return dv.getInt32(t + o, le) / (dv.getInt32(t + o + 4, le) || 1);
        default: return dv.getUint8(t + o);
      }
    };
    if (type === 2) { let s = ''; for (let i = 0; i < count - 1; i++) s += String.fromCharCode(dv.getUint8(t + at + i)); return s.trim(); }
    return count === 1 ? one(0) : Array.from({ length: Math.min(count, 8) }, (_, i) => one(i));
  };
  const ifd = (off, depth = 0) => {
    if (depth > 2 || off + 2 > dv.byteLength - t) return;
    const n = u16(off);
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12, tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      try {
        if (tag === 0x8769) ifd(u32(e + 8), depth + 1);
        else if (TAGS[tag]) out[TAGS[tag]] = value(type, count, e + 8);
      } catch { /* truncated tag: skip, never invent */ }
    }
  };
  ifd(u32(4));
  return out;
}

// Exposure value relative to ISO 100 (log2 of light gathered: t · ISO / N²). Null if tags are missing.
export function exposureLog2(exif) {
  if (!exif?.ExposureTime || !exif.FNumber) return null;
  return Math.log2(exif.ExposureTime * (exif.ISO || 100) / 100 / (exif.FNumber ** 2));
}
