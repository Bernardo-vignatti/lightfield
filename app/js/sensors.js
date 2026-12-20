// DeviceOrientation / DeviceMotion → camera basis, rotation rate and shake. iOS requires a user gesture.
import { basisFromEuler, rotateBasisYaw, describeBasis } from './geometry.js';

export const sensors = {
  available: false, permission: 'unknown', basis: null, raw: null, rate: 0, yawOffset: 0, portrait: true, lastEvent: 0,

  // Must be called synchronously inside a click/tap handler (iOS rule).
  async request() {
    const asks = [];
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') asks.push(DeviceOrientationEvent.requestPermission());
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') asks.push(DeviceMotionEvent.requestPermission());
    const res = await Promise.allSettled(asks);
    this.permission = res.length ? (res.every(r => r.value === 'granted') ? 'granted' : 'denied') : 'not-required';
    if (this.permission === 'denied') return false;
    if (!this._bound) {
      this._bound = true;
      addEventListener('deviceorientation', e => this._orient(e));
      addEventListener('devicemotion', e => this._motion(e));
    }
    // Wait up to 1.5 s for a real event: desktop browsers expose the API but never fire it.
    const t0 = Date.now();
    while (Date.now() - t0 < 1500 && !this.available) await new Promise(r => setTimeout(r, 100));
    return this.available;
  },

  _orient(e) {
    if (e.alpha == null || e.beta == null) return;
    this.available = true; this.lastEvent = performance.now();
    this.raw = { alpha: e.alpha, beta: e.beta, gamma: e.gamma, absolute: e.absolute, compass: e.webkitCompassHeading ?? null };
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    this.portrait = angle === 0; // shortcut: portrait only; landscape would need the image axes rotated.
    this.basis = rotateBasisYaw(basisFromEuler(e.alpha, e.beta, e.gamma), -this.yawOffset);
  },

  _motion(e) {
    const r = e.rotationRate; if (!r) return;
    const mag = Math.hypot(r.alpha || 0, r.beta || 0, r.gamma || 0); // deg/s
    this.rate = this.rate * 0.6 + mag * 0.4;
    this.peak = Math.max(this.peak || 0, mag);
  },

  // Make the current heading read as `yaw` (recentre at session start, or re-anchor on a captured point).
  setHeading(yaw) {
    if (!this.basis) return;
    const cur = describeBasis(this.basis).yaw;
    this.yawOffset = (this.yawOffset + cur - yaw + 360) % 360;
    this.basis = rotateBasisYaw(this.basis, yaw - cur);
  },
  resetPeak() { this.peak = 0; },
};
