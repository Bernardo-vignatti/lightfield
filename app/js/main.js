// LightField UI controller.
import { planPoints, camFromFov, fovFromLongSide, dirFromYawPitch, basisLookAt, project, describeBasis, coverage, sphereSamples, dot, wrap180, D2R, R2D } from './geometry.js';
import { toneMap } from './hdr.js';
import { Camera } from './camera.js';
import { sensors } from './sensors.js';
import { DemoCamera, renderView } from './demo.js';
import * as store from './store.js';
import { writeZip, readZip } from './zip.js';
import { readExif, exposureLog2 } from './exif.js';

export const VERSION = '0.2.0';
const $ = id => document.getElementById(id);
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const fmtEV = v => v == null ? 'N/D' : (v < 0 ? '−' : v > 0 ? '+' : '') + Math.abs(+v.toFixed(2)) + ' EV';
const seq = (n, step) => Array.from({ length: n }, (_, i) => +((i - (n - 1) / 2) * step).toFixed(2));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// method 'photo' = ImageCapture.takePhoto (EXIF with real exposure); falls back to video frames when absent.
const DEFAULTS = { n: 3, step: 2, overlap: 0.25, tol: 3, hold: 700, still: 6, method: 'photo', res: 'max43', device: '', zoom: 1, longFov: 70 };
const loadDefaults = () => ({ ...DEFAULTS, ...JSON.parse(localStorage.getItem('lf-defaults') || '{}') });

const S = {
  session: null, page: 'sessions', camera: new Camera($('video')), demo: new DemoCamera($('demo-canvas')), live: false, auto: true, capturing: false,
  targetId: null, chosenId: null, prevId: null, holdStart: 0, demoPose: { yaw: 0, pitch: 0 }, result: null, previewEV: 0, view: 'sphere',
  viewPose: { yaw: 0, pitch: 0 }, calib: null, thumbs: [], wake: null,
};

// ---------- utilities ----------
function toast(msg, ms = 3200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms); }
const icons = () => window.lucide?.createIcons();
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slug = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_').replace(/_+/g, '_').slice(0, 40);
const bytes = b => b == null ? 'N/D' : b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB';

async function deliver(blob, name) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (IOS && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- session model ----------
function newSession(mode) {
  const d = loadDefaults(), now = new Date();
  const fov = mode === 'demo' ? { hfov: 50, vfov: 2 * Math.atan(Math.tan(25 * D2R) * 4 / 3) * R2D } : fovFromLongSide(d.longFov, 3, 4);
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2),
    name: (mode === 'demo' ? 'Demonstração' : 'Captura') + ' · ' + now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    mode, app: 'LightField ' + VERSION, createdAt: now.toISOString(), updatedAt: Date.now(),
    settings: { n: mode === 'demo' ? 1 : d.n, step: d.step, overlap: d.overlap, tol: d.tol, hold: d.hold, still: d.still, method: d.method, res: d.res, device: d.device, zoom: d.zoom },
    camera: { ...roundFov(fov), k1: 0, source: mode === 'demo' ? 'demonstração' : 'estimativa (calibre para precisão)', frameW: null, frameH: null },
    plan: { overlap: d.overlap, points: planPoints(fov.hfov, fov.vfov, d.overlap) },
    device: null, captures: {}, skipped: [], log: [],
  };
}
const roundFov = f => ({ hfov: +f.hfov.toFixed(2), vfov: +f.vfov.toFixed(2) });
const camOf = s => camFromFov(s.camera.hfov, s.camera.vfov, s.camera.k1 || 0);
const captured = () => Object.keys(S.session?.captures ?? {}).length;
const point = id => S.session.plan.points.find(p => p.id === id);
const save = () => store.saveSession(S.session).catch(e => toast('Falha ao salvar: ' + e.message));

function replan() {
  const s = S.session;
  s.plan = { overlap: s.settings.overlap, points: planPoints(s.camera.hfov, s.camera.vfov, s.settings.overlap) };
  S.targetId = nextPending(-1);
}
function nextPending(afterId) {
  const pts = S.session.plan.points, start = pts.findIndex(p => p.id === afterId);
  for (let k = 1; k <= pts.length; k++) {
    const p = pts[(start + k + pts.length) % pts.length];
    if (!S.session.captures[p.id] && !S.session.skipped.includes(p.id)) return p.id;
  }
  return pts.find(p => !S.session.captures[p.id])?.id ?? null;
}

async function openSession(s) {
  await stopLive();
  S.session = s; S.result = null; S.prevId = null; S.thumbs = [];
  S.targetId = nextPending(-1); S.chosenId = S.targetId ?? 0;
  if (s.mode === 'demo' && !S.demo.src) await S.demo.load('assets/demo-panorama.jpg');
  renderSessionBar(); renderBrackets(); renderParams();
  show(captured() === s.plan.points.length ? 'result' : 'camera');
  if (captured()) toast('Sessão retomada. Ao iniciar, aponte para um ponto já capturado e use “Reancorar” em Cobertura.', 5000);
}

// ---------- navigation ----------
function show(page) {
  if (S.capturing) return;
  if (page !== 'sessions' && page !== 'settings' && !S.session) { toast('Crie ou abra uma sessão primeiro.'); page = 'sessions'; }
  S.page = page;
  for (const p of ['sessions', 'camera', 'coverage', 'result', 'settings']) $('page-' + p).hidden = p !== page;
  document.querySelectorAll('.nav-btn').forEach(b => { const on = b.dataset.page === page; b.classList.toggle('selected', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
  if (page === 'sessions') renderSessions();
  if (page === 'coverage') { S.chosenId = S.targetId ?? S.chosenId; renderCoverage(); }
  if (page === 'result') renderResult();
  if (page === 'settings') renderSettings();
  if (page === 'camera') renderCameraPage();
  document.querySelector('main').scrollTo?.(0, 0);
  icons();
}

function renderSessionBar() {
  const s = S.session, on = !!s;
  $('session-bar').hidden = $('track').hidden = !on;
  if (!on) return;
  const n = captured(), total = s.plan.points.length;
  $('session-name').textContent = s.name;
  const m = $('session-mode');
  m.className = 'mode' + (s.mode === 'demo' ? ' demo' : '');
  m.innerHTML = '<span></span> ' + (s.mode === 'demo' ? 'Modo demonstração · dados simulados' : 'Captura real');
  $('count').textContent = n + '/' + total;
  $('progress').style.width = (n / total * 100) + '%';
  $('track').setAttribute('aria-valuemax', total); $('track').setAttribute('aria-valuenow', n);
}

// ---------- sessions page ----------
async function renderSessions() {
  const list = await store.listSessions(), el = $('session-list');
  el.replaceChildren();
  if (!list.length) el.innerHTML = '<div class="empty">Nenhuma sessão ainda. Comece com a demonstração para conhecer o fluxo.</div>';
  for (const s of list) {
    const n = Object.keys(s.captures).length, photos = Object.values(s.captures).reduce((a, c) => a + c.frames.length, 0);
    const card = document.createElement('div'); card.className = 'card';
    card.innerHTML = `<div class="card-head"><div><strong>${esc(s.name)}</strong><small>${s.mode === 'demo' ? 'Demonstração (simulada)' : 'Real'} · ${n}/${s.plan.points.length} direções · ${photos} fotos · ${new Date(s.updatedAt).toLocaleString('pt-BR')}</small></div></div>
      <div class="card-actions"><button data-a="open"><i data-lucide="folder-open"></i> Abrir</button><button data-a="zip"><i data-lucide="file-archive"></i> Exportar ZIP</button><button data-a="rename"><i data-lucide="pencil"></i> Renomear</button><button data-a="del" class="danger"><i data-lucide="trash-2"></i> Apagar</button></div>`;
    card.addEventListener('click', async e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (a === 'open') openSession(await store.getSession(s.id));
      if (a === 'zip') exportZip(await store.getSession(s.id));
      if (a === 'rename') { const name = prompt('Nome da sessão', s.name); if (name?.trim()) { const full = await store.getSession(s.id); full.name = name.trim(); await store.saveSession(full); if (S.session?.id === s.id) { S.session.name = full.name; renderSessionBar(); } renderSessions(); } }
      if (a === 'del' && confirm(`Apagar “${s.name}” e as ${photos} fotos deste aparelho? Não dá para desfazer. Exporte o ZIP antes se quiser guardar.`)) {
        await store.deleteSession(s.id); if (S.session?.id === s.id) { await stopLive(); S.session = null; renderSessionBar(); } renderSessions();
      }
    });
    el.append(card);
  }
  const info = await store.storageInfo();
  $('storage-info').textContent = `Uso: ${bytes(info.usage)} de ${bytes(info.quota)} disponíveis · persistente: ${info.persisted == null ? 'não informado' : info.persisted ? 'sim' : 'não'}`;
  icons();
}

// ---------- live camera / sensors ----------
async function startLive() {
  const s = S.session; if (!s) return;
  $('start-camera').disabled = true;
  try {
    const sensorP = sensors.request(); // same gesture as getUserMedia (iOS)
    let info = null;
    if (s.mode === 'real') info = await S.camera.start({ deviceId: s.settings.device, resolution: s.settings.res, zoom: s.settings.zoom ?? 1 });
    const hasSensors = await sensorP;
    if (s.mode === 'real') {
      s.device = { ...info, sensors: { orientation: hasSensors, permission: sensors.permission }, userAgent: navigator.userAgent };
      const vw = info.width, vh = info.height;
      $('viewfinder').style.aspectRatio = `${vw} / ${vh}`;
      if (!captured() && !s.camera.calibrated) {
        // real focal length from a test photo's EXIF when possible; otherwise a typical value (refined later from the images)
        $('start-note').textContent = 'Lendo a distância focal da câmera…';
        const probe = s.settings.method === 'photo' ? await S.camera.probeFov() : null;
        const zoom = s.settings.zoom ?? 1, long = 2 * Math.atan(Math.tan(loadDefaults().longFov * D2R / 2) / zoom) * R2D;
        Object.assign(s.camera, probe ? { hfov: probe.hfov, vfov: probe.vfov, source: `EXIF: ${probe.f35} mm equivalente${probe.lens ? ' · ' + probe.lens : ''}` } : { ...roundFov(fovFromLongSide(long, vw, vh)), source: 'estimativa (refinada pelas imagens ao processar)' }, { frameW: vw, frameH: vh });
        replan(); renderSessionBar();
      }
      s.camera.frameW = vw; s.camera.frameH = vh;
      if (!hasSensors) toast('Giroscópio indisponível: a captura real precisa dele para posicionar cada foto.', 5000);
    } else {
      $('viewfinder').style.aspectRatio = '3 / 4';
    }
    if (hasSensors && !captured()) sensors.setHeading(0); // the direction you face now becomes azimuth 0
    S.live = true; S.wake = await navigator.wakeLock?.request('screen').catch(() => null);
    await save();
    $('start-overlay').hidden = true;
    renderCameraPage(); requestAnimationFrame(tick);
  } catch (e) {
    toast('Não foi possível iniciar: ' + (e.name === 'NotAllowedError' ? 'permissão negada (no iPhone: Ajustes › Safari › Câmera e Movimento).' : e.message), 6000);
  } finally { $('start-camera').disabled = false; }
}
async function stopLive() {
  S.live = false; S.camera.stop(); S.wake?.release?.().catch(() => {}); S.wake = null;
  if (S.session?.mode === 'real') S.camera.unlock?.();
  $('start-overlay').hidden = false;
}

function currentBasis() {
  if (sensors.available && sensors.basis) return sensors.basis;
  return basisLookAt(S.demoPose.yaw, S.demoPose.pitch);
}
const canCaptureReal = () => S.session.mode === 'demo' || (sensors.available && S.camera.track);

let lastDemoKey = '';
function tick() {
  if (!S.live || S.page !== 'camera') return;
  const s = S.session, b = currentBasis(), cam = camOf(s), d = describeBasis(b);
  if (s.mode === 'demo') {
    const key = b.f.concat(b.r).map(v => v.toFixed(4)).join();
    if (key !== lastDemoKey) { lastDemoKey = key; S.demo.render(b, cam, 360, 480); }
  }
  $('angles').textContent = `${Math.round((d.yaw + 360) % 360)}° · ${d.pitch >= 0 ? '+' : ''}${Math.round(d.pitch)}°`;
  const level = Math.abs(d.roll) < 1.5;
  $('horizon').style.transform = `rotate(${-d.roll}deg)`; $('horizon').classList.toggle('level', level);
  $('portrait-overlay').hidden = !(s.mode === 'real' && sensors.available && !sensors.portrait);

  if (S.calib) { requestAnimationFrame(tick); return; }
  const p = S.targetId != null ? point(S.targetId) : null, tgt = $('target');
  if (!p) { tgt.hidden = true; $('guidance').textContent = 'Todas as direções capturadas'; $('alignment').innerHTML = '<span class="signal"></span> Concluído'; requestAnimationFrame(tick); return; }
  tgt.hidden = false;
  const t = dirFromYawPitch(p.yaw, p.pitch), err = Math.acos(Math.max(-1, Math.min(1, dot(t, b.f)))) * R2D;
  const pr = project(b, cam, t);
  let x, y, off = false;
  if (pr && Math.abs(pr[0]) < 1 && Math.abs(pr[1]) < 1) { x = pr[0]; y = pr[1]; }
  else { off = true; const tx = dot(t, b.r), ty = dot(t, b.u), m = Math.max(Math.abs(tx), Math.abs(ty)) || 1; x = tx / m * 0.85; y = ty / m * 0.85; }
  tgt.style.left = (50 + x * 50) + '%'; tgt.style.top = (50 - y * 50) + '%';
  tgt.classList.toggle('offscreen', off);
  const aligned = err < s.settings.tol, still = sensors.available ? sensors.rate < s.settings.still : !drag;
  tgt.classList.toggle('not-aligned', !aligned);
  $('target-label').textContent = p.label + (S.session.captures[p.id] ? ' (recaptura)' : '');
  const al = $('alignment'); al.classList.toggle('ok', aligned && still);
  al.innerHTML = '<span class="signal"></span> ' + (aligned ? (still ? 'Alinhado e estável' : 'Segure firme') : `Desvio ${err.toFixed(1)}°`);
  const tx = dot(t, b.r), ty = dot(t, b.u);
  $('guidance').textContent = aligned ? (S.auto ? 'Captura automática' : 'Toque no obturador') : Math.abs(tx) > Math.abs(ty) ? (tx > 0 ? 'Gire à direita →' : '← Gire à esquerda') : (ty > 0 ? 'Incline para cima ↑' : 'Incline para baixo ↓');
  const ok = aligned && still && canCaptureReal();
  if (ok) S.holdStart ||= performance.now(); else S.holdStart = 0;
  const frac = S.holdStart ? Math.min(1, (performance.now() - S.holdStart) / s.settings.hold) : 0;
  $('hold-arc').style.strokeDashoffset = 100.5 * (1 - frac);
  $('shutter').disabled = S.capturing || !canCaptureReal();
  if (frac >= 1 && S.auto && !S.capturing) capture();
  requestAnimationFrame(tick);
}

// ---------- capture ----------
function plannedEVs() {
  const s = S.session; if (s.mode === 'demo') return [0];
  const x = S.camera.track ? S.camera.exposureControl() : null;
  if (x && x.kind === 'none') return [0];
  let evs = seq(s.settings.n, s.settings.step);
  if (x) { const [lo, hi] = S.camera.evRange(); evs = [...new Set(evs.map(v => Math.min(hi, Math.max(lo, v))))]; }
  return evs;
}

async function capture() {
  const s = S.session, p = point(S.targetId);
  if (S.capturing || !p || !canCaptureReal()) return;
  S.capturing = true; S.holdStart = 0; $('shutter').disabled = true; $('btn-settings').disabled = true;
  const status = $('status');
  try {
    sensors.resetPeak();
    const b0 = currentBasis(), cam = camOf(s), evs = plannedEVs();
    if (s.mode === 'real' && !s.device.lock) { status.textContent = 'Bloqueando foco, balanço de branco e ISO…'; s.device.lock = await S.camera.lock(); }
    renderBrackets(evs, true);
    let frames;
    if (s.mode === 'demo') {
      flash(); frames = [{ ...(await S.demo.grab(b0, cam, 360, 480)), requestedEV: 0, simulated: true }]; // demo pano is 1024 px: larger frames would only upscale
    } else {
      frames = await S.camera.bracket(evs, {
        method: s.settings.method,
        onStep: st => {
          status.textContent = st.phase === 'apply' ? `Exposição ${fmtEV(st.ev)} (${st.index + 1}/${st.total}): aguardando estabilizar…` : `Capturada ${st.index}/${st.total}`;
          if (st.phase === 'done') { flash(); markBracket(st.frame); }
        },
      });
    }
    const b1 = currentBasis(), moved = Math.acos(Math.min(1, dot(b0.f, b1.f))) * R2D, shake = sensors.available ? +(sensors.peak || 0).toFixed(1) : null;
    const old = s.captures[p.id], stamp = Date.now(), metas = [];
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k], key = `${s.id}/${p.id}_${stamp}_${k}.jpg`;
      await store.putBlob(key, f.blob);
      const { blob, ...meta } = f; metas.push({ ...meta, key, bytes: blob.size, mime: blob.type });
    }
    const quality = moved > 1.5 || (shake != null && shake > 25) ? 'revisar' : 'ok';
    s.captures[p.id] = { pointId: p.id, label: p.label, ts: new Date().toISOString(), basis: b0, orientation: rounded(describeBasis(b0)), movedDeg: +moved.toFixed(2), shakeDegPerSec: shake, quality, sensors: sensors.available ? 'DeviceOrientation' : 'arrasto (demo)', frames: metas };
    if (old) for (const f of old.frames) store.deleteBlob(f.key).catch(() => {});
    s.skipped = s.skipped.filter(id => id !== p.id);
    await save();
    showThumbs(frames);
    S.prevId = p.id; S.targetId = nextPending(p.id);
    renderSessionBar();
    status.textContent = quality === 'revisar' ? `${p.label}: o aparelho moveu ${moved.toFixed(1)}° durante o bracket. Considere repetir.` : S.targetId == null ? 'Todas as direções capturadas. Abra Resultado para processar.' : `${p.label} registrado (${frames.length} foto${frames.length > 1 ? 's' : ''}). Alinhe a próxima direção.`;
    if (S.targetId == null) toast('Cobertura completa! Vá em Resultado para processar.');
    await sleep(500);
  } catch (e) {
    status.textContent = 'Falha na captura: ' + e.message;
  } finally { S.capturing = false; $('btn-settings').disabled = false; renderBrackets(); }
}
const rounded = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +v.toFixed(2)]));
function flash() { $('flash').classList.add('on'); setTimeout(() => $('flash').classList.remove('on'), 70); }

function renderBrackets(evs = plannedEVs(), clear = false) {
  const el = $('brackets');
  if (clear) { S.thumbs.forEach(URL.revokeObjectURL); S.thumbs = []; }
  if (S.thumbs.length && !clear) return;
  el.style.setProperty('--n', evs.length); el.replaceChildren();
  for (const ev of evs) {
    const d = document.createElement('div'); d.className = 'bracket'; d.dataset.ev = ev;
    d.innerHTML = `<div class="thumb"></div><small>${fmtEV(ev)} pedido</small><small>—</small>`; el.append(d);
  }
  const s = S.session; if (!s) return;
  const x = s.mode === 'real' && S.camera.track ? S.camera.exposureControl() : null;
  $('bracket-title').textContent = s.mode === 'demo' ? 'Sem bracketing (demonstração)' : x?.kind === 'none' ? 'Bracketing indisponível' : 'Bracketing HDR real';
  $('bracket-desc').textContent = s.mode === 'demo' ? '1 exposição simulada · resultado LDR' : !x ? `${evs.length} exposições · verificado ao iniciar a câmera` : x.kind === 'none' ? 'O navegador não expõe controle de exposição: 1 foto LDR por direção' : `${evs.length} exposições · via ${x.kind === 'time' ? 'tempo de exposição (obturador)' : 'compensação de exposição'}`;
}
function markBracket(f) {
  const el = [...$('brackets').children].find(d => +d.dataset.ev === +f.targetEV || +d.dataset.ev === +f.requestedEV);
  if (!el) return;
  const url = URL.createObjectURL(f.blob); S.thumbs.push(url);
  el.classList.add('taken'); el.querySelector('.thumb').style.backgroundImage = `url(${url})`;
  el.querySelector('small + small').textContent = 'medido ' + fmtEV(f.quickMeasuredEV);
}
function showThumbs(frames) { if (S.session.mode === 'demo') frames.forEach(f => markBracket({ ...f, targetEV: 0, quickMeasuredEV: null })); }

function renderParams() {
  const s = S.session, live = s?.mode === 'real' && S.camera.track, st = live ? S.camera.settings() : {};
  const cell = (label, v) => `<div><small>${label}</small><strong class="${v == null ? 'na' : ''}">${esc(v ?? (s?.mode === 'demo' ? 'simulado' : 'N/D'))}</strong></div>`;
  const t = st.exposureTime > 0 ? (st.exposureTime / 1e4 >= 1 ? (st.exposureTime / 1e4).toFixed(1) + ' s' : '1/' + Math.round(1e4 / st.exposureTime) + ' s') : null;
  $('params').innerHTML = cell('ISO', st.iso ? Math.round(st.iso) : null) + cell('Obturador', t) + cell('WB', st.colorTemperature ? Math.round(st.colorTemperature) + ' K' : st.whiteBalanceMode ?? null) + cell('Foco', st.focusMode ?? null);
  const c = live ? S.camera.caps : {}, x = live ? S.camera.exposureControl() : null, chips = [];
  const chip = (ok, text) => chips.push(`<span class="chip ${ok === true ? 'ok' : ok === false ? 'no' : ''}">${ok === true ? '✓' : ok === false ? '✕' : '?'} ${esc(text)}</span>`);
  if (s?.mode === 'demo') chip(null, 'Dados simulados — panorama de exemplo, sem câmera real');
  else if (!live) chip(null, 'Recursos verificados ao iniciar a câmera');
  else {
    chip(x.kind === 'time', 'Tempo de exposição' + (c.exposureTime ? ` (${c.exposureTime.min}–${c.exposureTime.max})` : ''));
    chip(!!c.exposureCompensation, 'Compensação EV' + (c.exposureCompensation ? ` (${c.exposureCompensation.min}…${c.exposureCompensation.max})` : ''));
    chip(!!c.iso, 'ISO'); chip(!!c.whiteBalanceMode?.includes?.('manual'), 'WB manual'); chip(!!c.focusMode?.length, 'Foco');
    chip(!!S.camera.imageCapture?.takePhoto, 'takePhoto'); chip(sensors.available, 'Giroscópio');
    chip(true, `${$('video').videoWidth}×${$('video').videoHeight}`);
  }
  $('cap-chips').innerHTML = chips.join('');
  $('tag-res').textContent = live ? `${$('video').videoWidth}×${$('video').videoHeight}` : s?.mode === 'demo' ? '360×480' : '—';
}

function renderCameraPage() {
  const s = S.session; if (!s) return;
  const demo = s.mode === 'demo';
  $('video').hidden = demo; $('demo-canvas').hidden = !demo;
  $('tag-mode').className = 'camera-tag' + (demo ? ' demo' : '');
  $('tag-mode').innerHTML = `<i data-lucide="${demo ? 'flask-conical' : 'scan-line'}"></i> ${demo ? 'DEMO' : 'REAL'}`;
  $('start-overlay').hidden = S.live;
  $('start-note').textContent = demo ? 'Demonstração: no iPhone usa o giroscópio; no PC, arraste a imagem para girar.' : 'O iPhone pedirá permissão para câmera e movimento. Nada é enviado.';
  $('btn-auto').setAttribute('aria-pressed', S.auto);
  $('btn-repeat').disabled = S.prevId == null;
  if (!$('status').textContent || $('status').textContent === '—') $('status').textContent = captured() ? 'Continue de onde parou.' : 'Fique no centro da cena. A direção que você encarar ao iniciar vira o azimute 0°.';
  renderParams(); renderBrackets(); icons();
  if (S.live) requestAnimationFrame(tick);
}

// drag (demo / desktop without gyroscope)
let drag = null;
$('viewfinder').addEventListener('pointerdown', e => { if (sensors.available || !S.live) return; drag = { x: e.clientX, y: e.clientY, ...S.demoPose }; e.currentTarget.setPointerCapture(e.pointerId); });
$('viewfinder').addEventListener('pointermove', e => {
  if (!drag) return;
  const k = S.session.camera.hfov / $('viewfinder').clientWidth;
  S.demoPose.yaw = (drag.yaw - (e.clientX - drag.x) * k + 360) % 360;
  S.demoPose.pitch = Math.max(-90, Math.min(90, drag.pitch + (e.clientY - drag.y) * k));
});
for (const ev of ['pointerup', 'pointercancel']) $('viewfinder').addEventListener(ev, () => { drag = null; });

// ---------- calibration (horizontal FOV from the gyroscope) ----------
function calibStep() {
  const c = S.calib, b = currentBasis(), yaw = describeBasis(b).yaw;
  if (c.step === 1) { c.yaw1 = yaw; c.step = 2; $('status').textContent = 'Agora gire para a DIREITA, sem inclinar, até o mesmo objeto tocar a linha da DIREITA. Toque no obturador.'; return; }
  const delta = wrap180(yaw - c.yaw1);
  document.querySelectorAll('.calib-line').forEach(l => l.remove());
  S.calib = null;
  if (delta < 10 || delta > 150) { toast(`Medição inválida (${delta.toFixed(1)}°). Tente de novo.`); return; }
  // lines sit at ±80% of the half-width: delta = 2·atan(0.8·tanH)
  const tanH = Math.tan(delta / 2 * D2R) / 0.8, s = S.session, vw = s.camera.frameW || 3, vh = s.camera.frameH || 4;
  s.camera.hfov = +(2 * Math.atan(tanH) * R2D).toFixed(2); s.camera.vfov = +(2 * Math.atan(tanH * vh / vw) * R2D).toFixed(2);
  s.camera.calibrated = true; s.camera.source = `calibrado pelo giroscópio (${delta.toFixed(1)}° entre as linhas)`;
  if (!captured()) replan();
  save(); renderSessionBar();
  $('status').textContent = `Campo de visão: ${s.camera.hfov}° × ${s.camera.vfov}°${captured() ? ' (plano mantido: já há capturas)' : ` · novo plano com ${s.plan.points.length} direções`}.`;
}
function startCalibration() {
  if (!S.session || S.session.mode !== 'real') return toast('A calibração usa a câmera real.');
  show('camera');
  if (!S.live || !sensors.available) return toast('Inicie a câmera com o giroscópio ativo e toque em Calibrar novamente.');
  S.calib = { step: 1 }; $('target').hidden = true;
  for (const side of ['10%', '90%']) { const l = document.createElement('div'); l.className = 'calib-line'; l.style.cssText = `position:absolute;top:0;bottom:0;left:${side};border-left:2px solid #f6d288;pointer-events:none`; $('viewfinder').append(l); }
  $('status').textContent = 'Calibração: segure o iPhone nivelado e alinhe um objeto DISTANTE com a linha da ESQUERDA. Toque no obturador.';
}

// ---------- coverage ----------
function renderCoverage() {
  const s = S.session, cam = camOf(s), caps = Object.values(s.captures), bases = caps.map(c => c.basis);
  const cov = coverage(bases, cam, sphereSamples(2500));
  $('coverage-percent').textContent = Math.floor(cov * 100) + '%';
  $('photos').textContent = caps.reduce((a, c) => a + c.frames.length, 0);
  $('directions').textContent = caps.length + '/' + s.plan.points.length;
  // footprint map
  const cv = $('coverage-canvas'), ctx = cv.getContext('2d'), W = 180, H = 90, img = ctx.createImageData(W, H);
  const accent = (getComputedStyle($('coverage-percent')).color.match(/\d+/g) || [0, 125, 105]).slice(0, 3).map(Number);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const d = dirFromYawPitch((i + 0.5) / W * 360 - 180, 90 - (j + 0.5) / H * 180);
    let n = 0; for (const b of bases) { const p = project(b, cam, d); if (p && Math.abs(p[0]) <= 1 && Math.abs(p[1]) <= 1) n++; }
    const o = (j * W + i) * 4; img.data.set(n ? [...accent, n > 1 ? 110 : 60] : [0, 0, 0, 0], o);
  }
  const off = document.createElement('canvas'); off.width = W; off.height = H; off.getContext('2d').putImageData(img, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height); ctx.imageSmoothingEnabled = true; ctx.drawImage(off, 0, 0, cv.width, cv.height);
  ctx.strokeStyle = '#8884'; ctx.lineWidth = 1;
  for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo(k * cv.width / 4, 0); ctx.lineTo(k * cv.width / 4, cv.height); ctx.stroke(); }
  for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo(0, k * cv.height / 4); ctx.lineTo(cv.width, k * cv.height / 4); ctx.stroke(); }
  const dots = $('map-dots'); dots.replaceChildren();
  for (const p of s.plan.points) {
    const c = s.captures[p.id], btn = document.createElement('button');
    btn.className = 'map-dot' + (c ? (c.quality === 'revisar' ? ' warn' : ' done') : p.id === S.targetId ? ' next' : '') + (p.id === S.chosenId ? ' chosen' : '');
    btn.style.left = ((wrap180(p.yaw) + 180) / 360 * 100) + '%'; btn.style.top = ((90 - p.pitch) / 180 * 100) + '%';
    btn.setAttribute('aria-label', p.label + (c ? ', capturado' : ', pendente'));
    btn.onclick = () => { S.chosenId = p.id; renderCoverage(); };
    dots.append(btn);
  }
  const p = point(S.chosenId) ?? s.plan.points[0], c = s.captures[p.id];
  $('sel-name').textContent = p.label;
  $('sel-detail').textContent = `Azimute ${p.yaw}° · Elevação ${p.pitch}°` + (c ? ` · ${c.frames.length} foto(s) · movimento ${c.movedDeg}°` : '');
  $('sel-state').textContent = c ? (c.quality === 'revisar' ? 'Revisar' : 'Capturado') : s.skipped.includes(p.id) ? 'Pulado' : 'Pendente';
  $('go-point').innerHTML = `<i data-lucide="camera"></i> ${c ? 'Recapturar' : 'Capturar'} ponto`;
  $('anchor-point').disabled = !c || !S.live || !sensors.available;
  icons();
}

// ---------- processing ----------
let worker = null, workerOk = null;
async function getRunner() {
  if (workerOk === null) {
    try {
      worker = new Worker('js/worker.js', { type: 'module' });
      workerOk = await new Promise(res => { const t = setTimeout(() => res(false), 4000); worker.onmessage = e => { clearTimeout(t); res(!!e.data.ok); }; worker.onerror = () => { clearTimeout(t); res(false); }; worker.postMessage({ type: 'probe' }); });
    } catch { workerOk = false; }
    if (!workerOk) { worker?.terminate(); worker = null; }
  }
  if (worker) return {
    run: (msg, onProgress, transfer) => new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => { if (data.type === 'progress') onProgress?.(data); else if (data.type === 'error') reject(new Error(data.message)); else resolve(data); };
      worker.onerror = e => reject(new Error(e.message || 'Erro no worker'));
      worker.postMessage(msg, transfer);
    }),
  };
  // Fallback: same pipeline on the main thread (UI pauses between directions).
  const [{ processSession, processEquirectSet }, { encodeEXR, encodeHDR }] = await Promise.all([import('./pipeline.js'), import('./writers.js')]);
  const decode = async (blob, maxW) => { const bmp = await createImageBitmap(blob), k = maxW && bmp.width > maxW ? maxW / bmp.width : 1, c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0, c.width, c.height); const d = x.getImageData(0, 0, c.width, c.height); return { w: d.width, h: d.height, data: d.data }; };
  let last = null;
  return {
    run: async (msg, onProgress) => {
      if (msg.type === 'encode') return { blob: msg.format === 'hdr' ? encodeHDR(last.pano) : await encodeEXR(last.pano) };
      last = await (msg.type === 'process' ? processSession : processEquirectSet)({ ...msg, decode, onProgress });
      return { report: last.report, preview: last.preview };
    },
  };
}

function resolutionOptions() {
  const s = S.session, first = Object.values(s?.captures ?? {})[0]?.frames[0];
  const fw = first?.w ?? s?.camera.frameW ?? 1080, ppd = fw / (s?.camera.hfov ?? 50), justified = ppd * 360;
  return [2048, 4096, 8192].map(W => ({ W, ok: W === 2048 || W <= justified * 1.15, mem: W === 8192 && IOS }));
}
function renderResult() {
  const sel = $('resolution'), opts = resolutionOptions(), prev = +sel.value || 4096;
  sel.innerHTML = opts.map(o => `<option value="${o.W}" ${!o.ok || o.mem ? 'disabled' : ''}>${o.W} × ${o.W / 2} (${o.W / 1024}K)${!o.ok ? ' — além da resolução capturada' : o.mem ? ' — use o PC (memória do iPhone)' : ''}</option>`).join('');
  const best = opts.filter(o => o.ok && !o.mem).map(o => o.W);
  sel.value = best.includes(prev) ? prev : best.at(-1);
  $('process').disabled = !S.session || !captured();
  $('export-zip').hidden = !S.session;
  $('result-view').hidden = !S.result;
  const v = $('verdict'), r = S.result?.report;
  const tag = { hdr: ['HDR real', ''], 'hdr-parcial': ['HDR parcial', 'ldr'], ldr: ['LDR linearizado', 'ldr'], demo: ['Demonstração', 'demo'] }[r?.verdict] ?? ['Não processado', 'ldr'];
  v.textContent = tag[0]; v.className = 'sample-label ' + tag[1];
  if (r) { drawPreview(); renderReport(r); }
}

async function processNow() {
  const s = S.session, W = +$('resolution').value;
  await stopLive();
  $('process').disabled = true; $('proc-progress').hidden = false; $('result-view').hidden = true;
  const bar = $('proc-bar'), step = $('proc-step');
  try {
    const blobs = {};
    for (const c of Object.values(s.captures)) for (const f of c.frames) { blobs[f.key] = await store.getBlob(f.key); if (!blobs[f.key]) throw new Error('Foto ausente no armazenamento: ' + f.key); }
    const runner = await getRunner();
    step.textContent = workerOk ? 'Processando em segundo plano…' : 'Processando (modo compatível: a tela pode travar alguns segundos)…';
    const t0 = performance.now();
    const res = await runner.run({ type: 'process', session: s, blobs, W }, p => { bar.style.width = (p.value * 100) + '%'; step.textContent = p.step; });
    res.report.processingSeconds = +((performance.now() - t0) / 1000).toFixed(1);
    res.report.processor = (workerOk ? 'Web Worker' : 'thread principal') + ' · ' + navigator.userAgent;
    S.result = { ...res, name: s.name, W };
    s.lastReport = res.report; save();
    renderResult();
  } catch (e) { toast('Falha no processamento: ' + e.message, 7000); }
  finally { $('process').disabled = false; $('proc-progress').hidden = true; bar.style.width = '0'; }
}

let toned = null;
function drawPreview() {
  const { preview } = S.result, cv = $('pano-canvas');
  toned = new ImageData(toneMap(preview, S.previewEV), preview.w, preview.h);
  if (S.view === 'flat') { cv.width = preview.w; cv.height = preview.h; cv.getContext('2d').putImageData(toned, 0, 0); }
  else drawSphere();
  $('pano-badge').textContent = S.view === 'flat' ? `2:1 · ${S.result.report.width}×${S.result.report.height}` : 'Arraste para olhar · 360°';
}
function drawSphere() {
  const cv = $('pano-canvas'), w = 640, h = 320, b = basisLookAt(S.viewPose.yaw, S.viewPose.pitch);
  renderView(toned, b, camFromFov(100, 2 * Math.atan(Math.tan(50 * D2R) / 2) * R2D), w, h, cv);
}
let vdrag = null;
$('pano-wrap').addEventListener('pointerdown', e => { if (S.view !== 'sphere' || !toned) return; vdrag = { x: e.clientX, y: e.clientY, ...S.viewPose }; e.currentTarget.setPointerCapture(e.pointerId); });
$('pano-wrap').addEventListener('pointermove', e => {
  if (!vdrag) return; const k = 100 / $('pano-wrap').clientWidth;
  S.viewPose.yaw = vdrag.yaw - (e.clientX - vdrag.x) * k; S.viewPose.pitch = Math.max(-89, Math.min(89, vdrag.pitch + (e.clientY - vdrag.y) * k));
  drawSphere();
});
for (const ev of ['pointerup', 'pointercancel']) $('pano-wrap').addEventListener(ev, () => { vdrag = null; });

function renderReport(r) {
  const help = {
    hdr: `Bracket real verificado pela medição dos pixels em ${r.bracketValid ?? '—'} de ${r.directionsCaptured ?? '—'} direções. Pronto para iluminar no Blender.`,
    'hdr-parcial': `Só ${r.bracketValid} de ${r.directionsCaptured} direções tiveram variação real de exposição. As demais são LDR: áreas muito claras podem estar estouradas.`,
    ldr: 'A exposição não variou de fato (ou houve 1 foto por direção). Isto NÃO é um HDRI verdadeiro: sol e lâmpadas ficam estourados e a iluminação fica mais fraca que a real.',
    demo: 'Dados SIMULADOS a partir do panorama de exemplo (LDR). Serve para conhecer o fluxo; não use como iluminação de produção.',
  }[r.verdict];
  $('result-help').querySelector('p').textContent = help;
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  const dirs = r.directions ?? [];
  $('report').innerHTML =
    kv('Classificação', { hdr: 'HDR real', 'hdr-parcial': 'HDR parcial', ldr: 'LDR linearizado', demo: 'Demonstração (simulado)' }[r.verdict]) +
    kv('Resolução', `${r.width} × ${r.height}`) +
    kv('Faixa dinâmica (0,1%–99,9%)', `${r.dynamicRange?.stops ?? '—'} stops`) +
    (r.directionsCaptured != null ? kv('Direções', `${r.directionsCaptured}/${r.directionsPlanned}`) : '') +
    kv('Área sem dados (preenchida)', ((r.missingFraction ?? 0) * 100).toFixed(2) + '%') +
    (r.maxYawCorrectionDeg != null ? kv('Maior correção de deriva', r.maxYawCorrectionDeg.toFixed(2) + '°') : '') +
    (r.gainRangeEV != null ? kv('Variação de exposição entre direções', r.gainRangeEV + ' EV (compensada)') : '') +
    (r.processingSeconds ? kv('Tempo de processamento', r.processingSeconds + ' s') : '') +
    kv('Radiometria', r.radiometry) +
    `<details><summary>Detalhes por direção / exposição</summary><pre>${esc(JSON.stringify(dirs.length ? dirs : r.exposures, null, 1))}</pre></details>`;
}

async function exportResult(kind) {
  const r = S.result; if (!r) return;
  const tag = { hdr: 'HDR', 'hdr-parcial': 'HDR-parcial', ldr: 'LDR', demo: 'DEMO' }[r.report.verdict];
  const base = `LightField_${slug(r.name)}_${r.report.width}x${r.report.height}_${tag}`;
  try {
    if (kind === 'exr' || kind === 'hdr') {
      toast('Codificando ' + kind.toUpperCase() + '…', 20000);
      const runner = await getRunner(), res = await runner.run({ type: 'encode', format: kind });
      toast('Arquivo pronto.'); return deliver(res.blob, `${base}.${kind}`);
    }
    if (kind === 'jpg') {
      const c = document.createElement('canvas'); c.width = r.preview.w; c.height = r.preview.h; c.getContext('2d').putImageData(new ImageData(toneMap(r.preview, S.previewEV), r.preview.w, r.preview.h), 0, 0);
      return deliver(await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92)), `${base}_previa_tonemapped.jpg`);
    }
    if (kind === 'report') return deliver(new Blob([JSON.stringify({ app: 'LightField ' + VERSION, session: S.session ? stripSession(S.session) : null, report: r.report }, null, 2)], { type: 'application/json' }), `${base}_relatorio.json`);
  } catch (e) { toast('Falha ao exportar: ' + e.message, 6000); }
}
const stripSession = s => ({ ...s, captures: Object.fromEntries(Object.entries(s.captures).map(([k, c]) => [k, { ...c, frames: c.frames.map(({ blob, ...f }) => f) }])) });

// ---------- session ZIP (originals + metadata) ----------
async function exportZip(s = S.session) {
  if (!s) return;
  try {
    toast('Montando ZIP…', 20000);
    const entries = [{ name: 'session.json', data: JSON.stringify(stripSession(s), null, 2) }, { name: 'LEIA-ME.txt', data: README_ZIP(s) }];
    if (s.lastReport) entries.push({ name: 'relatorio.json', data: JSON.stringify(s.lastReport, null, 2) });
    for (const c of Object.values(s.captures)) for (const f of c.frames) {
      const blob = await store.getBlob(f.key); if (blob) entries.push({ name: 'frames/' + f.key.split('/')[1], data: blob });
    }
    const zip = await writeZip(entries);
    toast('ZIP pronto: ' + bytes(zip.size));
    await deliver(zip, `LightField_sessao_${slug(s.name)}.zip`);
  } catch (e) { toast('Falha no ZIP: ' + e.message, 6000); }
}
const README_ZIP = s => `LightField ${VERSION} — sessão "${s.name}" (${s.mode === 'demo' ? 'DEMONSTRAÇÃO, dados simulados' : 'captura real'})

frames/       fotos originais exatamente como capturadas (JPEG), sem alteração
session.json  metadados efetivamente coletados: orientação (DeviceOrientation), exposição pedida,
              informada pelo navegador (getSettings) e medida nos pixels, câmera, plano de pontos
relatorio.json  relatório do último processamento (se houver)

Nenhum EXIF foi inventado. Campos ausentes significam que o navegador não os forneceu.
Para processar em alta resolução no PC: abra o LightField no Edge ou Chrome do Windows,
toque em "Importar ZIP" e depois em Resultado › Processar (até 8K).
`;

async function importZip(file) {
  try {
    toast('Lendo ZIP…', 20000);
    const files = await readZip(await file.arrayBuffer()), meta = files.get('session.json');
    if (!meta) throw new Error('session.json não encontrado — não é um ZIP do LightField.');
    const s = JSON.parse(new TextDecoder().decode(meta));
    if (!Array.isArray(s.plan?.points) || typeof s.captures !== 'object' || !s.camera || typeof s.name !== 'string') throw new Error('session.json incompleto.');
    for (const c of Object.values(s.captures)) if (!Array.isArray(c.frames) || !c.basis || c.frames.some(f => typeof f.key !== 'string' || !/^[^/]+\/[\w.-]+$/.test(f.key))) throw new Error('session.json com dados inválidos.');
    if (await store.getSession(s.id)) { s.id = (crypto.randomUUID?.() ?? Date.now().toString(36)); s.name += ' (importada)'; }
    for (const c of Object.values(s.captures)) for (const f of c.frames) {
      const name = f.key.split('/')[1], data = files.get('frames/' + name);
      if (!data) throw new Error('Foto ausente no ZIP: ' + name);
      f.key = `${s.id}/${name}`;
      await store.putBlob(f.key, new Blob([data], { type: /^image\/(jpeg|png)$/.test(f.mime) ? f.mime : 'image/jpeg' }));
    }
    s.skipped ??= [];
    await store.saveSession(s);
    toast('Sessão importada.');
    openSession(s);
  } catch (e) { toast('Falha na importação: ' + e.message, 7000); }
}

// Bracketed equirectangular panoramas from another device (e.g. a 360° camera).
async function import360(files) {
  if (files.length < 2) return toast('Selecione 2 ou mais panoramas 2:1 com exposições diferentes.');
  try {
    await stopLive();
    const blobs = [...files], exifEV = [];
    for (const f of blobs) exifEV.push(exposureLog2(readExif(await f.slice(0, 256 * 1024).arrayBuffer())));
    S.session = null; renderSessionBar(); show('result');
    $('proc-progress').hidden = false;
    const runner = await getRunner();
    const res = await runner.run({ type: 'equirect', blobs, exifEV, W: 8192 }, p => { $('proc-bar').style.width = (p.value * 100) + '%'; $('proc-step').textContent = p.step; });
    S.result = { ...res, name: 'Fusao360_' + blobs.length + 'exp', W: res.report.width };
    res.report.sources = blobs.map((f, i) => ({ file: f.name, exifEV: exifEV[i] }));
    $('proc-progress').hidden = true;
    renderResult();
    toast(res.report.verdict === 'hdr' ? 'Fusão HDR concluída.' : 'As imagens não mostraram variação real de exposição: resultado LDR.', 5000);
  } catch (e) { $('proc-progress').hidden = true; toast('Falha na fusão: ' + e.message, 7000); }
}

// ---------- settings ----------
async function renderSettings() {
  const s = S.session, cfg = s?.settings ?? loadDefaults();
  const devs = await Camera.listDevices();
  $('cfg-device').innerHTML = '<option value="">Traseira (padrão)</option>' + devs.map(d => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
  $('cfg-device').value = cfg.device || '';
  $('cfg-res').value = cfg.res; $('cfg-method').value = cfg.method; $('cfg-zoom').value = cfg.zoom ?? 1;
  const zc = S.camera.caps?.zoom; $('cfg-zoom').querySelector('[value="0.5"]').disabled = !!S.camera.track && !(zc && zc.min <= 0.5); $('cfg-n').value = cfg.n; $('cfg-step').value = cfg.step;
  $('cfg-overlap').value = cfg.overlap; $('cfg-tol').value = cfg.tol; $('cfg-hold').value = cfg.hold; $('cfg-still').value = cfg.still;
  $('cfg-hfov').value = s?.camera.hfov ?? ''; $('cfg-vfov').value = s?.camera.vfov ?? ''; $('cfg-k1').value = s?.camera.k1 ?? 0;
  for (const id of ['cfg-hfov', 'cfg-vfov', 'cfg-k1', 'calibrate']) $(id).disabled = !s;
  $('cfg-method').querySelector('[value=photo]').disabled = !!S.camera.track && !S.camera.imageCapture?.takePhoto;
  $('settings-note').textContent = !s ? 'Sem sessão aberta: as escolhas viram o padrão das próximas sessões.' : s.mode === 'demo' ? 'Demonstração: sempre 1 exposição simulada.' : `FOV atual: ${s.camera.source}.`;
  updateSeq();
}
function updateSeq() {
  const n = +$('cfg-n').value, step = +$('cfg-step').value, evs = seq(n, step);
  $('cfg-seq').textContent = evs.map(fmtEV).join(' · ');
  const live = S.camera.track, x = live ? S.camera.exposureControl() : null;
  $('cfg-limit').textContent = !live ? 'A faixa real é verificada quando a câmera inicia; valores fora dela são limitados.'
    : x.kind === 'none' ? 'Este navegador não expõe controle de exposição: será capturada 1 exposição (LDR).'
      : `Faixa anunciada: ${fmtEV(S.camera.evRange()[0])} a ${fmtEV(S.camera.evRange()[1])}.`;
  const s = S.session;
  if (s) { const h = +$('cfg-hfov').value || s.camera.hfov, v = +$('cfg-vfov').value || s.camera.vfov; $('cfg-plan').textContent = `${planPoints(h, v, +$('cfg-overlap').value).length} direções · ${n} foto(s) cada`; }
  else $('cfg-plan').textContent = 'Calculado a partir do campo de visão da sessão.';
}
async function applySettings() {
  const cfg = { n: +$('cfg-n').value, step: +$('cfg-step').value, overlap: +$('cfg-overlap').value, tol: +$('cfg-tol').value, hold: +$('cfg-hold').value, still: +$('cfg-still').value, method: $('cfg-method').value, res: $('cfg-res').value, device: $('cfg-device').value, zoom: +$('cfg-zoom').value };
  localStorage.setItem('lf-defaults', JSON.stringify({ ...loadDefaults(), ...cfg }));
  const s = S.session;
  if (s) {
    const camChanged = cfg.device !== s.settings.device || cfg.res !== s.settings.res || cfg.zoom !== s.settings.zoom;
    Object.assign(s.settings, cfg, s.mode === 'demo' ? { n: 1 } : {});
    const h = +$('cfg-hfov').value, v = +$('cfg-vfov').value, k1 = +$('cfg-k1').value;
    if (h >= 20 && h <= 140 && v >= 20 && v <= 140 && (h !== s.camera.hfov || v !== s.camera.vfov)) { Object.assign(s.camera, { hfov: h, vfov: v, calibrated: true, source: 'informado manualmente' }); }
    if (Math.abs(k1) <= 0.3) s.camera.k1 = k1;
    if (!captured()) replan(); else if (cfg.overlap !== s.plan.overlap) toast('Sobreposição mantida: a sessão já tem capturas.');
    await save(); renderSessionBar();
    if (camChanged && S.live) { await stopLive(); toast('Câmera alterada: toque em Iniciar de novo.'); }
  }
  toast('Configurações aplicadas.');
  show(s ? 'camera' : 'sessions');
}

// ---------- wiring ----------
document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.page)));
$('btn-settings').onclick = () => show('settings');
$('edit-bracket').onclick = () => show('settings');
$('new-real').onclick = async () => { const s = newSession('real'); await store.saveSession(s); openSession(s); };
$('new-demo').onclick = async () => { const s = newSession('demo'); await store.saveSession(s); openSession(s); };
$('import-zip').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importZip(f); };
$('import-360').onchange = e => { const f = [...e.target.files]; e.target.value = ''; import360(f); };
$('persist').onclick = async () => { const ok = await store.requestPersist(); toast(ok ? 'Armazenamento persistente concedido.' : 'O navegador não concedeu. No iPhone, instalar na Tela de Início ajuda.'); renderSessions(); };
$('start-camera').onclick = startLive;
$('shutter').onclick = () => S.calib ? calibStep() : capture();
$('btn-auto').onclick = () => { S.auto = !S.auto; $('btn-auto').setAttribute('aria-pressed', S.auto); toast(S.auto ? 'Captura automática ligada.' : 'Captura automática pausada: use o obturador.'); };
$('btn-recenter').onclick = () => {
  if (!sensors.available) { S.demoPose = { yaw: point(S.targetId)?.yaw ?? 0, pitch: point(S.targetId)?.pitch ?? 0 }; return; }
  if (captured()) return toast('Com capturas feitas, use “Reancorar” em Cobertura apontando para um ponto já capturado.', 5000);
  sensors.setHeading(0); toast('Direção atual definida como azimute 0°.');
};
$('btn-repeat').onclick = () => { if (S.prevId != null) { S.targetId = S.prevId; $('status').textContent = `Repetindo ${point(S.prevId).label}: alinhe e capture.`; } };
$('btn-skip').onclick = () => { const id = S.targetId; if (id == null) return; S.session.skipped.push(id); S.targetId = nextPending(id); save(); $('status').textContent = `${point(id).label} pulado (fica como lacuna).`; };
$('go-point').onclick = () => { S.targetId = S.chosenId; show('camera'); $('status').textContent = `Alinhe ${point(S.chosenId).label}.`; };
$('anchor-point').onclick = () => { const c = S.session.captures[S.chosenId]; if (!c) return; sensors.setHeading(c.orientation.yaw); toast(`Reancorado em ${c.label}: o azimute atual agora é ${c.orientation.yaw.toFixed(1)}°.`); };
$('process').onclick = processNow;
$('preview-ev').oninput = e => { S.previewEV = +e.target.value; $('preview-ev-value').textContent = fmtEV(S.previewEV); if (S.result) drawPreview(); };
document.querySelectorAll('.seg-btn').forEach(b => b.onclick = () => { S.view = b.dataset.view; document.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('selected', x === b)); drawPreview(); });
document.querySelectorAll('[data-export]').forEach(b => b.onclick = () => exportResult(b.dataset.export));
$('export-zip').onclick = () => exportZip();
$('save-settings').onclick = applySettings;
$('calibrate').onclick = startCalibration;
for (const id of ['cfg-n', 'cfg-step', 'cfg-overlap', 'cfg-hfov', 'cfg-vfov']) $(id).addEventListener('input', updateSeq);
document.addEventListener('visibilitychange', () => { if (document.hidden && S.live && S.session?.mode === 'real') { stopLive(); $('status').textContent = 'Câmera pausada ao sair do app. Toque em Iniciar para continuar.'; } });
$('version').textContent = VERSION;

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.addEventListener('load', icons);
show('sessions');
// test hook for the automated browser checks: local development only
if (['localhost', '127.0.0.1'].includes(location.hostname)) window.__lf = { S, sensors, capture, processNow, exportResult, openSession, newSession, store, getRunner, stripSession, README_ZIP };
