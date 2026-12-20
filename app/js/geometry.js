// Pure math: orientation, camera model, capture plan, coverage. No DOM.
// World frame (W3C DeviceOrientation): x = east, y = north, z = up.
// yaw: clockwise from north seen from above (turning right is positive). pitch: up is positive.
// Equirect: u = 0.5 + yaw/360, v = 0.5 - pitch/180 (left→right = turning right, like Blender).

export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const wrap360 = a => ((a % 360) + 360) % 360;
export const wrap180 = a => ((a + 540) % 360) - 180;

export function dirFromYawPitch(yaw, pitch) {
  const y = yaw * D2R, p = pitch * D2R;
  return [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)];
}
export function yawPitchFromDir(d) {
  return { yaw: wrap360(Math.atan2(d[0], d[1]) * R2D), pitch: Math.asin(Math.max(-1, Math.min(1, d[2]))) * R2D };
}

// Rotation matrix (device → world) from W3C alpha/beta/gamma: R = Rz(a)·Rx(b)·Ry(g).
export function basisFromEuler(alpha, beta, gamma) {
  const a = (alpha || 0) * D2R, b = (beta || 0) * D2R, g = (gamma || 0) * D2R;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  // Columns of R = images of device x, y, z axes.
  const X = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const Y = [-sa * cb, ca * cb, sb];
  const Z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  // Rear camera looks along device −z; image right = device +x, image up = device +y (portrait).
  return { r: X, u: Y, f: [-Z[0], -Z[1], -Z[2]] };
}

// Rotate a basis about world z (recentering / yaw offset), degrees clockwise.
export function rotateBasisYaw(b, deg) {
  const t = -deg * D2R, c = Math.cos(t), s = Math.sin(t);
  const rz = v => [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
  return { r: rz(b.r), u: rz(b.u), f: rz(b.f) };
}

// Small rotation of a camera basis in its own frame (yaw right, pitch up, roll clockwise), degrees.
export function perturbBasis(b, dyaw, dpitch, droll) {
  let { r, u, f } = b;
  const rot = (v, axis, ang) => { // Rodrigues
    const c = Math.cos(ang), s = Math.sin(ang), k = axis, d = dot(k, v), x = cross(k, v);
    return [v[0] * c + x[0] * s + k[0] * d * (1 - c), v[1] * c + x[1] * s + k[1] * d * (1 - c), v[2] * c + x[2] * s + k[2] * d * (1 - c)];
  };
  if (dyaw) { const a = -dyaw * D2R; r = rot(r, u, a); f = rot(f, u, a); }
  if (dpitch) { const a = dpitch * D2R; u = rot(u, r, a); f = rot(f, r, a); }
  if (droll) { const a = -droll * D2R; r = rot(r, f, a); u = rot(u, f, a); }
  return { r: norm(r), u: norm(u), f: norm(f) };
}

export function describeBasis(b) {
  const { yaw, pitch } = yawPitchFromDir(b.f);
  // roll: angle of image-right vs horizontal (0 when level)
  const roll = Math.abs(pitch) > 85 ? 0 : Math.asin(Math.max(-1, Math.min(1, b.r[2]))) * R2D;
  return { yaw, pitch, roll };
}

// Pinhole camera with optional radial k1 (normalized coords). tanH/tanV = tan(fov/2).
export function camFromFov(hfov, vfov, k1 = 0) {
  return { tanH: Math.tan(hfov * D2R / 2), tanV: Math.tan(vfov * D2R / 2), k1 };
}

// World direction → normalized image coords (−1..1, x right, y up) or null if behind.
export function project(b, cam, d) {
  const z = dot(d, b.f);
  if (z <= 1e-6) return null;
  let x = dot(d, b.r) / z / cam.tanH, y = dot(d, b.u) / z / cam.tanV;
  if (cam.k1) { const s = 1 + cam.k1 * (x * x + y * y); x *= s; y *= s; }
  return [x, y];
}

// Image coords → world direction (ignores k1 inverse beyond one Newton step; k1 is small).
export function unproject(b, cam, x, y) {
  if (cam.k1) { const s = 1 + cam.k1 * (x * x + y * y); x /= s; y /= s; }
  const a = x * cam.tanH, c = y * cam.tanV;
  return norm([b.f[0] + a * b.r[0] + c * b.u[0], b.f[1] + a * b.r[1] + c * b.u[1], b.f[2] + a * b.r[2] + c * b.u[2]]);
}

// Level camera basis looking at yaw/pitch (roll 0). At the poles image-up points to yaw.
export function basisLookAt(yaw, pitch) {
  const f = dirFromYawPitch(yaw, pitch);
  const r = norm([Math.cos(yaw * D2R), -Math.sin(yaw * D2R), 0]);
  return { r, u: norm(cross(r, f)), f };
}

// Is direction d inside the frame shrunk by margin (fraction of half-size)?
function inFrame(b, cam, d, margin) {
  const p = project(b, cam, d);
  return !!p && Math.abs(p[0]) <= 1 - margin && Math.abs(p[1]) <= 1 - margin;
}

// Fibonacci sphere samples (area-uniform).
export function sphereSamples(n) {
  const out = [], ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), t = ga * i;
    out.push([r * Math.cos(t), r * Math.sin(t), z]);
  }
  return out;
}

// Fraction of the sphere covered by the given camera bases (margin = shrink each frame).
export function coverage(bases, cam, samples = sphereSamples(4000), margin = 0) {
  if (!bases.length) return 0;
  let hit = 0;
  for (const d of samples) if (bases.some(b => inFrame(b, cam, d, margin))) hit++;
  return hit / samples.length;
}

// Capture plan from the real FOV: rings of constant pitch + zenith and nadir.
// overlap = fraction of each frame shared with neighbours. Verified numerically:
// every ring gets more shots until the band it is responsible for is covered by
// frames shrunk by overlap/2 (so neighbours really share that much).
export function planPoints(hfov, vfov, overlap = 0.25) {
  const cam = camFromFov(hfov, vfov), margin = overlap / 2;
  const capR = Math.min(hfov, vfov) / 2;
  const step = vfov * (1 - overlap);
  const capEdge = 90 - capR * (1 - overlap); // lowest latitude the zenith shot covers with overlap
  const pos = [0];
  while (pos.at(-1) + vfov / 2 * (1 - overlap) < capEdge && pos.at(-1) < 90 - capR)
    pos.push(Math.min(pos.at(-1) + step, 90 - capR));
  const rings = [0, ...pos.slice(1).flatMap(p => [+p.toFixed(2), -p.toFixed(2)])];
  const points = [];
  for (const p of rings) {
    const e = Math.max(0, Math.abs(p) - vfov / 2);
    let n = Math.max(3, Math.ceil(360 * Math.cos(e * D2R) / (hfov * (1 - overlap))));
    // band this ring must cover: halfway to the neighbouring rings (or the pole cap)
    const i = pos.findIndex(q => Math.abs(q - Math.abs(p)) < 0.01);
    const lo = i > 0 ? (pos[i - 1] + pos[i]) / 2 : 0;
    const hi = i < pos.length - 1 ? (pos[i + 1] + pos[i]) / 2 : capEdge;
    const test = [];
    for (let la = lo; la <= hi + 1e-9; la += Math.max(0.5, (hi - lo) / 8))
      for (let lo2 = 0; lo2 < 360; lo2 += 0.5) test.push(dirFromYawPitch(lo2, Math.sign(p || 1) * la));
    for (; n < 64; n++) {
      const bases = Array.from({ length: n }, (_, j) => basisLookAt(j * 360 / n, p));
      if (test.every(d => bases.some(b => inFrame(b, cam, d, margin)))) break;
    }
    for (let j = 0; j < n; j++) points.push({ yaw: +(j * 360 / n).toFixed(2), pitch: p });
  }
  points.push({ yaw: 0, pitch: 90 }, { yaw: 0, pitch: -90 });
  return points.map((pt, i) => ({ id: i, label: 'Ponto ' + String(i + 1).padStart(2, '0'), ...pt }));
}

// FOV from frame size when only the long side FOV is known.
export function fovFromLongSide(longFov, w, h) {
  const t = Math.tan(longFov * D2R / 2), ratio = Math.min(w, h) / Math.max(w, h);
  const short = 2 * Math.atan(t * ratio) * R2D;
  return w >= h ? { hfov: longFov, vfov: short } : { hfov: short, vfov: longFov };
}
