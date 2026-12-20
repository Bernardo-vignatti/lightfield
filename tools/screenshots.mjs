// Generates the README images with headless Microsoft Edge (Chrome DevTools Protocol, no dependencies).
// Needs the dev server running (`npm run dev`). Usage: npm run screenshots
// Everything shown is the DEMO mode (CC0 sample panorama): no personal data, no real captures.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL_APP = process.env.APP_URL || 'http://localhost:5173/index.html';
const OUT = resolve('docs/images'), PORT = 9333, profile = mkdtempSync(join(tmpdir(), 'lf-shot-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
let ws;
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); target = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null); }
  if (!target) throw new Error('Edge não respondeu no DevTools.');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const cdp = (method, params = {}) => new Promise((ok, bad) => { const i = ++id; pending.set(i, m => m.error ? bad(new Error(method + ': ' + m.error.message)) : ok(m.result)); ws.send(JSON.stringify({ id: i, method, params })); });
  const js = async expr => { const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'JS error'); return r.result.value; };
  const shot = async name => { const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, name), Buffer.from(data, 'base64')); console.log('  ' + name); };
  const phone = () => cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

  await cdp('Page.enable'); await cdp('Runtime.enable');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await phone();
  await cdp('Page.navigate', { url: URL_APP }); await sleep(2500);

  // 1. capture screen: demo session, a few directions done, next target slightly off-centre
  await js(`const { S, newSession, store, openSession } = window.__lf;
    const s = newSession('demo'); s.name = 'Parque · Sessão 01'; await store.saveSession(s); await openSession(s);
    document.querySelector('[data-page=camera]').click(); document.getElementById('start-camera').click();
    await new Promise(r => setTimeout(r, 1500));
    for (let k = 0; k < 13; k++) { const p = S.session.plan.points.find(q => q.id === S.targetId); S.demoPose = { yaw: p.yaw, pitch: p.pitch };
      const id = S.targetId; let w = 0; while (S.targetId === id && w++ < 60) await new Promise(r => setTimeout(r, 100)); }
    await new Promise(r => setTimeout(r, 700)); S.auto = false;
    const p = S.session.plan.points.find(q => q.id === S.targetId); S.demoPose = { yaw: p.yaw - 9, pitch: p.pitch - 4 };
    document.getElementById('toast').hidden = true; await new Promise(r => setTimeout(r, 600));`);
  await shot('screen-capture.png');

  // 2. coverage
  await js(`document.querySelector('[data-page=coverage]').click(); document.getElementById('toast').hidden = true; await new Promise(r => setTimeout(r, 400));`);
  await shot('screen-coverage.png');

  // 3. result: finish, process, 360° viewer
  await js(`const { S } = window.__lf; S.auto = true; document.querySelector('[data-page=camera]').click();
    let g = 0; while (S.targetId != null && g++ < 80) { const p = S.session.plan.points.find(q => q.id === S.targetId); S.demoPose = { yaw: p.yaw, pitch: p.pitch };
      const id = S.targetId; let w = 0; while (S.targetId === id && w++ < 60) await new Promise(r => setTimeout(r, 100)); }
    await new Promise(r => setTimeout(r, 800));
    document.querySelector('[data-page=result]').click(); document.getElementById('process').click();
    let w = 0; while (!S.result && w++ < 300) await new Promise(r => setTimeout(r, 200));
    S.viewPose = { yaw: 25, pitch: 8 }; document.querySelector('[data-view=sphere]').click();
    document.getElementById('toast').hidden = true; await new Promise(r => setTimeout(r, 500));`);
  await shot('screen-result.png');
  await js(`document.querySelector('main').scrollTo(0, 520); await new Promise(r => setTimeout(r, 300));`);
  await shot('screen-report.png');

  // 4. settings
  await js(`document.getElementById('btn-settings').click(); await new Promise(r => setTimeout(r, 500));`);
  await shot('screen-settings.png');

  // 5. flat equirectangular result (wide)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 600, deviceScaleFactor: 1, mobile: false });
  await js(`document.querySelector('[data-page=result]').click(); document.querySelector('[data-view=flat]').click();
    const c = document.getElementById('pano-canvas'); document.body.replaceChildren(c);
    Object.assign(c.style, { width: '100vw', height: '100vh', display: 'block' }); document.body.style.cssText = 'margin:0;padding:0;background:#000';
    await new Promise(r => setTimeout(r, 300));`);
  await shot('panorama-demo.png');

  // 6. hero: three phones side by side
  const hero = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;width:1600px;height:860px;background:radial-gradient(1200px 700px at 70% 30%,#1d3b35,#0e1114 70%);font-family:system-ui,-apple-system,sans-serif;color:#edf1f4;display:flex;align-items:center;gap:48px;padding:0 64px;box-sizing:border-box;overflow:hidden}
    .t{flex:0 0 440px}.t h1{font-size:64px;letter-spacing:-2px;margin:0}.t h1 span{color:#5de0bd}.t p{font-size:22px;line-height:1.45;color:#b6c2ca;margin:18px 0 26px}
    .chips{display:flex;flex-wrap:wrap;gap:10px}.chips b{font-weight:600;font-size:15px;padding:8px 12px;border-radius:9px;background:#223c36;color:#5de0bd}
    .phones{display:flex;gap:24px;align-items:center}.ph{width:272px;border-radius:44px;padding:10px;background:#05080a;box-shadow:0 30px 80px #0009,0 0 0 2px #2b343a}
    .ph img{width:100%;display:block;border-radius:35px}.ph:nth-child(2){transform:translateY(-26px)}
  </style><div class="t"><h1>Light<span>Field</span></h1><p>Captura HDRI 360° no iPhone com bracketing real e exportação EXR para o Blender. Tudo no navegador, grátis e offline.</p>
  <div class="chips"><b>PWA · Safari</b><b>OpenEXR / .hdr</b><b>Blender</b><b>Sem servidor</b></div></div>
  <div class="phones"><div class="ph"><img src="screen-capture.png"></div><div class="ph"><img src="screen-result.png"></div><div class="ph"><img src="screen-coverage.png"></div></div>`;
  writeFileSync(join(OUT, '_hero.html'), hero);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 860, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: 'file:///' + join(OUT, '_hero.html').replaceAll('\\', '/') }); await sleep(1200);
  await shot('hero.png');
  rmSync(join(OUT, '_hero.html'));
} finally {
  ws?.close(); edge.kill(); await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold the profile */ }
}
