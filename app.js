// =====================================================================
//  Asistencia de Obra – PWA
//  Compañeros: muestran su QR. Encargado: escanea ENTRADA y SALIDA.
//  Horas = salida − entrada. % = horas / horas del que más tiene × 100.
// =====================================================================
import { createStore } from './store.js?v=202612080658';

// ---- Datos que salen en el reporte impreso (puedes cambiarlos) -------
const INFO = {
  titulo: 'Control de horas de participación – Práctica de obra',
  curso: 'Construcción 1',
  docente: 'Ing. Herbert Naurim Ortega',
  institucion: 'Universidad Nacional Intercultural de la Selva Central Juan Santos Atahualpa',
};
const PARTIDAS = [
  'Habilitación de acero',
  'Excavación, encofrado y colado de cimiento corrido y zapatas',
  'Desencofrado, encofrado y colado de sobrecimiento',
  'Construcción de muro',
  'Encofrado y vaciado de columnas',
  'Otra',
];
// Partida elegida; si la guardada ya no existe en la lista, se usa la primera.
const partidaSel = () => { const p = localStorage.getItem('asis_partida'); return PARTIDAS.includes(p) ? p : PARTIDAS[0]; };
const QR_PREFIX = 'OBRA1:';

// ---- Utilidades ------------------------------------------------------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const fmtHora = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const fmtFecha = ms => { const d = new Date(ms); return `${DIAS[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
const fmtDur = h => { const t = Math.max(0, Math.round(h * 60)); const H = Math.floor(t / 60), M = t % 60; return H ? `${H} h ${pad(M)} min` : `${M} min`; };
const horasEntre = (a, b) => (b - a) / 3.6e6;
const r4 = x => Math.round(x * 1e4) / 1e4;
const toLocalInput = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocalInput = v => (v ? new Date(v).getTime() : null);
const decimal = (x, n = 2) => x.toFixed(n).replace('.', ',');

const ERRORES = {
  'auth/invalid-credential': 'Correo o contraseña incorrectos.',
  'auth/wrong-password': 'Correo o contraseña incorrectos.',
  'auth/user-not-found': 'No existe una cuenta con ese correo.',
  'auth/email-already-in-use': 'Ya existe una cuenta con ese correo. Ingresa con él.',
  'auth/weak-password': 'La contraseña debe tener al menos 6 caracteres.',
  'auth/invalid-email': 'El correo no es válido.',
  'auth/missing-password': 'Escribe tu contraseña.',
  'auth/network-request-failed': 'Sin conexión a internet.',
  'auth/too-many-requests': 'Demasiados intentos. Espera unos minutos.',
  'permission-denied': 'No tienes permiso para esta acción.',
};
const msgError = e => ERRORES[e?.code] || e?.message || String(e);

function toast(msg, tipo = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show ' + tipo;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = ''), 3500);
}
const fallo = e => { console.error(e); toast(msgError(e), 'err'); };

// ---- Estado ----------------------------------------------------------
const app = $('#app');
const dlg = $('#dlg');
let store;
const S = {
  user: null, perfil: null, config: {}, mine: [], users: [], records: [],
  tab: 'escanear', filtro: '', registrando: false, userSub: null, subs: [],
};
const clearSubs = () => { S.subs.forEach(u => { try { u(); } catch { } }); S.subs = []; };

function resumen() {
  const alumnos = S.users.filter(u => u.rol !== 'admin');
  const tot = Object.fromEntries(alumnos.map(u => [u.id, 0]));
  const dias = Object.fromEntries(alumnos.map(u => [u.id, new Set()]));
  for (const r of S.records) {
    if (r.salida && r.horas != null && r.uid in tot) { tot[r.uid] += r.horas; dias[r.uid].add(new Date(r.entrada).toDateString()); }
  }
  const max = Math.max(0, ...Object.values(tot));
  return alumnos
    .map(u => ({ u, horas: tot[u.id], pct: max ? (tot[u.id] / max) * 100 : 0, dias: dias[u.id].size }))
    .sort((a, b) => b.horas - a.horas || a.u.nombre.localeCompare(b.u.nombre));
}

// ---- Arranque --------------------------------------------------------
async function boot() {
  try { store = await createStore(); }
  catch (e) { app.innerHTML = `<div class="splash"><p class="err-text">No se pudo iniciar la app.<br>${esc(msgError(e))}</p></div>`; return; }
  if (store.mode === 'demo') document.body.classList.add('is-demo');

  app.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (b && ACT[b.dataset.act]) { e.preventDefault(); ACT[b.dataset.act](b, e); }
  });
  app.addEventListener('change', e => {
    const b = e.target.closest('[data-change]');
    if (b && CHG[b.dataset.change]) CHG[b.dataset.change](b, e);
  });

  store.onAuth(user => {
    clearSubs(); if (S.userSub) { S.userSub(); S.userSub = null; }
    stopCam();
    S.user = user; S.perfil = null; S.users = []; S.records = []; S.mine = []; S.config = {};
    if (!user) return renderAuth();
    app.innerHTML = `<div class="splash"><img src="icons/icon-192.png" alt=""><p>Cargando perfil…</p></div>`;
    S.userSub = store.watchUser(user.uid, p => {
      const rolAntes = S.perfil?.rol;
      S.perfil = p;
      if (!p) { if (!S.registrando) renderCompletarPerfil(); return; }
      if (rolAntes !== p.rol) iniciarRol(); else rerender();
    }, fallo);
  });

  registrarSW();
  prepararInstalacion();
  setInterval(tick, 20000);
}

function iniciarRol() {
  clearSubs();
  if (S.perfil.rol === 'admin') {
    S.subs.push(store.watchConfig(c => { S.config = c; }, fallo));
    S.subs.push(store.watchUsers(l => { S.users = l; S.usersOk = true; datosAdmin(); }, fallo));
    S.subs.push(store.watchRecords(l => { S.records = l; S.recordsOk = true; datosAdmin(); }, fallo));
    renderAdmin();
  } else {
    S.subs.push(store.watchMyRecords(S.user.uid, l => { S.mine = l; renderAlumno(); }, fallo));
    S.subs.push(store.watchConfig(c => { S.config = c; renderAlumno(); }, fallo));
    renderAlumno();
  }
}
function rerender() {
  if (!S.perfil) return;
  if (S.perfil.rol === 'admin') actualizarTab(); else renderAlumno();
}

function tick() {
  document.querySelectorAll('[data-desde]').forEach(el => {
    el.textContent = fmtDur(horasEntre(+el.dataset.desde, Date.now()));
  });
}

// ---- Encabezado ------------------------------------------------------
function header(sub) {
  return `
  <header class="top">
    <div class="brand"><img src="icons/icon-192.png" alt=""><div><b>Asistencia de Obra</b><span>${esc(sub)}</span></div></div>
    <div class="top-actions">
      <button class="chip install-btn" data-act="instalar">Instalar</button>
      <button class="chip" data-act="salir">Salir</button>
    </div>
  </header>
  ${store.mode === 'demo' ? `<div class="demo-bar">MODO DEMO · los datos solo existen en este navegador · <a href="#" data-act="reset-demo">reiniciar demo</a></div>` : ''}`;
}

// =====================================================================
//  INGRESO / REGISTRO
// =====================================================================
function renderAuth(tab = 'login') {
  const demo = store.mode === 'demo';
  app.innerHTML = `
  <main class="wrap auth">
    <div class="hero">
      <img src="icons/icon-512.png" alt="">
      <h1>Asistencia de Obra</h1>
      <p>${esc(INFO.curso)} · registro de horas con QR</p>
    </div>
    ${demo ? `<div class="card demo-card">
      <b>Modo demo</b>
      <p class="small">Todavía no está conectada a Firebase. Prueba la app con cuentas de ejemplo:</p>
      <div class="row">
        <button class="btn" data-act="demo-login" data-email="encargado@demo.com">Entrar como encargado</button>
        <button class="btn alt" data-act="demo-login" data-email="ana@demo.com">Entrar como compañera</button>
      </div>
    </div>` : ''}
    <div class="seg">
      <button class="${tab === 'login' ? 'on' : ''}" data-act="auth-tab" data-t="login">Ingresar</button>
      <button class="${tab === 'reg' ? 'on' : ''}" data-act="auth-tab" data-t="reg">Crear cuenta</button>
    </div>
    ${tab === 'login' ? `
    <form id="f-auth" class="card form" autocomplete="on">
      <label>Correo<input name="email" type="email" autocomplete="email" required></label>
      <label>Contraseña<input name="pass" type="password" autocomplete="current-password" required></label>
      <button class="btn big" type="submit">Ingresar</button>
      <a href="#" class="small center" data-act="olvide">¿Olvidaste tu contraseña?</a>
    </form>` : `
    <form id="f-auth" class="card form" autocomplete="on">
      <label>Apellidos y nombres<input name="nombre" required placeholder="Ej.: Quispe Soto, María" autocomplete="name"></label>
      <label>Código de estudiante<input name="codigo" required inputmode="numeric" placeholder="Ej.: 2024240301"></label>
      <label>Correo<input name="email" type="email" autocomplete="email" required></label>
      <label>Contraseña (mín. 6 caracteres)<input name="pass" type="password" minlength="6" autocomplete="new-password" required></label>
      <button class="btn big" type="submit">Crear mi cuenta</button>
      <p class="small muted center">Usa tu nombre real: así aparecerás en el reporte de horas.</p>
    </form>`}
    ${pistaInstalar()}
  </main>`;

  $('#f-auth').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      if (tab === 'login') await store.login(f.email.value.trim(), f.pass.value);
      else {
        S.registrando = true;
        await store.register(f.email.value.trim(), f.pass.value, f.nombre.value.trim(), f.codigo.value.trim());
        S.registrando = false;
        if (!S.perfil && S.user) renderCompletarPerfil();
      }
    } catch (err) { S.registrando = false; btn.disabled = false; fallo(err); }
  });
}

function renderCompletarPerfil() {
  app.innerHTML = `${header('Completa tu perfil')}
  <main class="wrap">
    <form id="f-perfil" class="card form">
      <h2>Completa tus datos</h2>
      <label>Apellidos y nombres<input name="nombre" required></label>
      <label>Código de estudiante<input name="codigo" required inputmode="numeric"></label>
      <button class="btn big">Guardar</button>
    </form>
  </main>`;
  $('#f-perfil').addEventListener('submit', e => {
    e.preventDefault();
    store.saveProfile(S.user.uid, e.target.nombre.value.trim(), e.target.codigo.value.trim()).catch(fallo);
  });
}

// =====================================================================
//  VISTA DEL COMPAÑERO
// =====================================================================
function renderAlumno() {
  const p = S.perfil; if (!p) return;
  if (!$('#alumno')) {
    app.innerHTML = `${header('Código ' + p.codigo)}
    <main id="alumno" class="wrap">
      <section class="card id-card">
        <div class="nombre">${esc(p.nombre)}</div>
        <div class="muted">Código ${esc(p.codigo)}</div>
        <div id="qr" class="qr"></div>
        <p class="small muted center">Muestra este QR al encargado al <b>entrar</b> y al <b>salir</b> de la obra.</p>
      </section>
      <section id="estado"></section>
      <section id="mis-stats"></section>
      <section class="card"><h3>Mi historial</h3><div id="hist"></div></section>
      ${pistaInstalar()}
    </main>`;
    pintarQR($('#qr'), QR_PREFIX + S.user.uid);
  }
  const abierto = S.mine.find(r => !r.salida);
  $('#estado').innerHTML = abierto
    ? `<div class="estado on"><span class="dot"></span><div>
         <b>EN OBRA</b><div>Entraste a las ${fmtHora(abierto.entrada)} · ${esc(abierto.partida)}</div>
         <div class="big-num" data-desde="${abierto.entrada}">${fmtDur(horasEntre(abierto.entrada, Date.now()))}</div></div></div>`
    : `<div class="estado off"><span class="dot"></span><div><b>FUERA DE OBRA</b><div>Haz escanear tu QR cuando llegues.</div></div></div>`;

  const total = S.mine.reduce((s, r) => s + (r.salida && r.horas ? r.horas : 0), 0);
  const max = Math.max(S.config.maxHoras || 0, total);
  const pct = max ? (total / max) * 100 : 0;
  $('#mis-stats').innerHTML = `
    <div class="stats2">
      <div class="stat"><span>Horas acumuladas</span><b>${fmtDur(total)}</b></div>
      <div class="stat"><span>Participación</span><b>${pct.toFixed(1)} %</b></div>
    </div>
    <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    <p class="small muted">El 100 % corresponde al compañero con más horas (${fmtDur(max)}).</p>`;

  const lista = [...S.mine].sort((a, b) => b.entrada - a.entrada);
  $('#hist').innerHTML = lista.length ? lista.map(r => `
    <div class="item">
      <div><b>${fmtFecha(r.entrada)}</b><div class="small muted">${esc(r.partida)}</div></div>
      <div class="right"><div>${fmtHora(r.entrada)} – ${r.salida ? fmtHora(r.salida) : '…'}</div>
      <div class="small ${r.salida ? '' : 'ok-text'}">${r.salida ? fmtDur(r.horas) : 'en curso'}</div></div>
    </div>`).join('') : `<p class="muted small">Aún no tienes registros.</p>`;
}

function pintarQR(el, texto) {
  el.innerHTML = '';
  if (!window.QRCode) { el.innerHTML = `<p class="err-text small">No cargó el generador de QR. Conéctate a internet y vuelve a abrir la app.</p>`; return; }
  new window.QRCode(el, { text: texto, width: 240, height: 240, correctLevel: window.QRCode.CorrectLevel.M });
}

// =====================================================================
//  VISTA DEL ENCARGADO
// =====================================================================
function renderAdmin() {
  app.innerHTML = `${header('Encargado · ' + S.perfil.nombre)}
  <main id="admin-main" class="wrap with-tabbar"></main>
  <nav class="tabbar">
    ${[['escanear', '📷', 'Escanear'], ['enobra', '👷', 'En obra'], ['resumen', '📊', 'Resumen'], ['registros', '📋', 'Registros']]
      .map(([t, i, l]) => `<button data-act="tab" data-t="${t}" class="${S.tab === t ? 'on' : ''}"><i>${i}</i><span>${l}</span></button>`).join('')}
  </nav>`;
  renderTab();
}

function datosAdmin() {
  if (S.usersOk && S.recordsOk) {
    const res = resumen();
    const max = res.length ? res[0].horas : 0;
    if (Math.abs((S.config.maxHoras || 0) - max) > 1e-6) store.setConfig({ maxHoras: r4(max) }).catch(() => { });
  }
  actualizarTab();
}

function renderTab() {
  const m = $('#admin-main'); if (!m) return;
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.t === S.tab));
  if (S.tab === 'escanear') {
    const sel = partidaSel();
    m.innerHTML = `
      <section class="card">
        <label>Partida que se está ejecutando
          <select data-change="partida" id="sel-partida">${PARTIDAS.map(p => `<option ${p === sel ? 'selected' : ''}>${p}</option>`).join('')}</select>
        </label>
        <input id="txt-partida" data-change="partida-otra" placeholder="Escribe la partida" value="${esc(localStorage.getItem('asis_partida_otra') || '')}" ${sel === 'Otra' ? '' : 'hidden'}>
        <p class="small muted">Se guarda en la entrada de cada compañero.</p>
      </section>
      <section class="card scan-card">
        <div class="visor" id="visor" hidden>
          <div id="reader"></div>
          <div class="marco"><i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i><span class="laser"></span></div>
          <p class="visor-hint">Centra el QR dentro del cuadro</p>
        </div>
        <button class="btn big" id="btn-cam" data-act="cam">📷 Iniciar cámara</button>
        <p class="small muted center">1.er escaneo del día = <b class="ok-text">ENTRADA</b> · 2.º escaneo = <b class="out-text">SALIDA</b></p>
      </section>
      <div id="scan-result"></div>
      <section class="card"><h3>Últimos movimientos</h3><div id="ultimos"></div></section>`;
    actualizarUltimos();
    return;
  }
  if (S.tab === 'enobra') return renderEnObra(m);
  if (S.tab === 'resumen') return renderResumen(m);
  if (S.tab === 'registros') return renderRegistros(m);
}
function actualizarTab() {
  if (S.perfil?.rol !== 'admin') return;
  if (S.tab === 'escanear') actualizarUltimos(); else renderTab();
}

// ---- Escanear --------------------------------------------------------
function partidaActual() {
  const sel = partidaSel();
  return sel === 'Otra' ? (localStorage.getItem('asis_partida_otra') || '').trim() : sel;
}

function actualizarUltimos() {
  const el = $('#ultimos'); if (!el) return;
  const ev = [];
  for (const r of S.records) {
    ev.push({ t: r.entrada, tipo: 'entrada', r });
    if (r.salida) ev.push({ t: r.salida, tipo: 'salida', r });
  }
  ev.sort((a, b) => b.t - a.t);
  el.innerHTML = ev.slice(0, 15).map(e => `
    <div class="item">
      <div><span class="tag ${e.tipo}">${e.tipo === 'entrada' ? 'ENTRADA' : 'SALIDA'}</span> <b>${esc(nombreDe(e.r.uid, e.r.nombre))}</b>
        <div class="small muted">${fmtFecha(e.t)} · ${esc(e.r.partida)}</div></div>
      <div class="right"><b>${fmtHora(e.t)}</b>${e.tipo === 'salida' ? `<div class="small">${fmtDur(e.r.horas)}</div>` : ''}</div>
    </div>`).join('') || `<p class="muted small">Todavía no hay movimientos.</p>`;
}
const nombreDe = (uid, def) => S.users.find(u => u.id === uid)?.nombre || def || '—';

/** Marca entrada o salida del compañero según su estado. Devuelve el resultado para mostrarlo. */
function marcar(u, { preguntar = false } = {}) {
  const now = Date.now();
  const abierto = u.abierto && S.records.find(r => r.id === u.abierto && !r.salida);
  if (abierto) {
    const h = horasEntre(abierto.entrada, now);
    if (now - abierto.entrada < 3 * 60000 && !confirm(`${u.nombre} marcó ENTRADA hace menos de 3 minutos.\n¿Registrar su SALIDA de todas formas?`)) return null;
    if (preguntar && !confirm(`¿Registrar la SALIDA de ${u.nombre} ahora (${fmtHora(now)})?\nTrabajó ${fmtDur(h)}.`)) return null;
    store.closeRecord(u.id, abierto.id, now, r4(h)).catch(fallo);
    return { tipo: 'salida', u, t: now, h, partida: abierto.partida };
  }
  const partida = partidaActual();
  if (!partida) { toast('Escribe el nombre de la partida antes de marcar.', 'err'); return null; }
  if (preguntar && !confirm(`¿Registrar la ENTRADA de ${u.nombre} ahora (${fmtHora(now)})?\nPartida: ${partida}`)) return null;
  store.openRecord(u, partida, now).catch(fallo);
  return { tipo: 'entrada', u, t: now, partida };
}

let scanner = null, escaneando = false, ocupado = false;
const vistos = {};

async function iniciarCam() {
  if (!window.Html5Qrcode) return toast('No cargó el lector de QR. Revisa tu conexión a internet.', 'err');
  const btn = $('#btn-cam'); if (btn) btn.disabled = true;
  const visor = $('#visor');
  if (visor) visor.hidden = false; // el visor debe verse ANTES de iniciar, si no el video queda con ancho 0
  try {
    scanner = new window.Html5Qrcode('reader', { verbose: false });
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 12, aspectRatio: 1 },
      alLeer, () => { });
    escaneando = true;
    visor?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    scanner = null;
    if (visor) visor.hidden = true;
    toast('No se pudo abrir la cámara. Da permiso de cámara a la app. ' + (e?.message || e), 'err');
  }
  if (btn) btn.disabled = false;
  botonCam();
}
async function stopCam() {
  if (scanner && escaneando) { try { await scanner.stop(); scanner.clear(); } catch { } }
  scanner = null; escaneando = false; botonCam();
  const visor = $('#visor'); if (visor) visor.hidden = true;
}
function botonCam() {
  const b = $('#btn-cam'); if (!b) return;
  b.textContent = escaneando ? '■ Detener cámara' : '📷 Iniciar cámara';
  b.classList.toggle('alt', escaneando);
}

function alLeer(texto) {
  if (ocupado) return;
  const now = Date.now();
  if (vistos[texto] && now - vistos[texto] < 10000) return; // evita doble lectura del mismo QR
  vistos[texto] = now;
  if (!texto.startsWith(QR_PREFIX)) return mostrarResultado({ tipo: 'error', msg: 'Este QR no pertenece a la app.' });
  const uid = texto.slice(QR_PREFIX.length);
  const u = S.users.find(x => x.id === uid);
  if (!u) return mostrarResultado({ tipo: 'error', msg: 'Compañero no encontrado. ¿Ya creó su cuenta? Revisa tu conexión.' });
  if (u.rol === 'admin') return mostrarResultado({ tipo: 'error', msg: 'Ese es el QR del encargado.' });
  ocupado = true;
  try { const r = marcar(u); if (r) mostrarResultado(r); }
  finally { ocupado = false; vistos[texto] = Date.now(); }
}

function mostrarResultado(r) {
  const el = $('#scan-result');
  sonido(r.tipo); if (navigator.vibrate) navigator.vibrate(r.tipo === 'error' ? [80, 60, 80] : 150);
  const html = r.tipo === 'error'
    ? `<div class="resultado error"><b>✖ ${esc(r.msg)}</b></div>`
    : r.tipo === 'entrada'
      ? `<div class="resultado entrada"><span>ENTRADA ✔</span><b>${esc(r.u.nombre)}</b><div>${fmtHora(r.t)} · ${esc(r.partida)}</div></div>`
      : `<div class="resultado salida"><span>SALIDA ✔</span><b>${esc(r.u.nombre)}</b><div>${fmtHora(r.t)} · trabajó <b>${fmtDur(r.h)}</b></div></div>`;
  if (el) { el.innerHTML = html; clearTimeout(mostrarResultado._t); mostrarResultado._t = setTimeout(() => { if ($('#scan-result')) $('#scan-result').innerHTML = ''; }, 5000); }
  else toast(r.msg || `${r.tipo.toUpperCase()} · ${r.u.nombre}`);
}

let audioCtx;
function sonido(tipo) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const notas = tipo === 'entrada' ? [880] : tipo === 'salida' ? [660, 990] : [220, 180];
    notas.forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      const t0 = audioCtx.currentTime + i * 0.16;
      g.gain.setValueAtTime(0.25, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
      o.start(t0); o.stop(t0 + 0.16);
    });
  } catch { }
}

// ---- En obra ---------------------------------------------------------
function renderEnObra(m) {
  const alumnos = S.users.filter(u => u.rol !== 'admin').sort((a, b) => a.nombre.localeCompare(b.nombre));
  const abiertos = new Map(S.records.filter(r => !r.salida).map(r => [r.id, r]));
  const dentro = alumnos.filter(u => u.abierto && abiertos.has(u.abierto));
  const fuera = alumnos.filter(u => !(u.abierto && abiertos.has(u.abierto)));
  m.innerHTML = `
    <section class="card">
      <div class="card-head"><h3>En obra ahora <span class="pill ok">${dentro.length}</span></h3>
        ${dentro.length ? `<button class="chip" data-act="salida-todos">Salida a todos</button>` : ''}</div>
      ${dentro.map(u => { const r = abiertos.get(u.abierto); return `
        <div class="item">
          <div><b>${esc(u.nombre)}</b><div class="small muted">Desde ${fmtHora(r.entrada)} · ${esc(r.partida)}</div>
            <div class="small ok-text" data-desde="${r.entrada}">${fmtDur(horasEntre(r.entrada, Date.now()))}</div></div>
          <button class="chip out" data-act="manual" data-uid="${u.id}">Marcar salida</button>
        </div>`; }).join('') || `<p class="muted small">Nadie en obra.</p>`}
    </section>
    <section class="card">
      <h3>Fuera de obra <span class="pill">${fuera.length}</span></h3>
      ${fuera.map(u => `
        <div class="item">
          <div><b>${esc(u.nombre)}</b><div class="small muted">Código ${esc(u.codigo)}${u.manual ? ' · sin celular' : ''}</div></div>
          <button class="chip ok" data-act="manual" data-uid="${u.id}">Marcar entrada</button>
        </div>`).join('') || `<p class="muted small">—</p>`}
    </section>
    <section class="card">
      <button class="btn alt" data-act="add-user">+ Agregar compañero sin celular</button>
      <p class="small muted">Para quien no puede instalar la app: lo marcas a mano desde esta lista.
      La entrada manual usa la partida elegida en «Escanear» (ahora: <b>${esc(partidaActual() || '—')}</b>).</p>
    </section>`;
}

// ---- Resumen ---------------------------------------------------------
function renderResumen(m) {
  const res = resumen();
  const total = res.reduce((s, x) => s + x.horas, 0);
  const max = res.length ? res[0].horas : 0;
  m.innerHTML = `
    <div class="stats3">
      <div class="stat"><span>Compañeros</span><b>${res.length}</b></div>
      <div class="stat"><span>Horas totales</span><b>${decimal(total, 1)}</b></div>
      <div class="stat"><span>Máximo (100 %)</span><b>${decimal(max, 1)} h</b></div>
    </div>
    <section class="card">
      <h3>Participación</h3>
      <p class="small muted">% = horas del compañero ÷ horas del que más trabajó × 100. Toca un nombre para ver su detalle.</p>
      ${res.map((x, i) => `
        <div class="rank" data-act="ver-registros" data-uid="${x.u.id}">
          <div class="pos">${i + 1}</div>
          <div class="grow"><div class="rank-top"><b>${esc(x.u.nombre)}</b><b>${x.pct.toFixed(1)} %</b></div>
            <div class="bar sm"><i style="width:${x.pct.toFixed(1)}%"></i></div>
            <div class="small muted">${fmtDur(x.horas)} · ${x.dias} día(s) · Cód. ${esc(x.u.codigo)}</div></div>
        </div>`).join('') || `<p class="muted small">Aún no hay compañeros registrados.</p>`}
    </section>
    <section class="card actions">
      <h3>Exportar</h3>
      <button class="btn" data-act="csv-resumen">⬇ Resumen (Excel)</button>
      <button class="btn alt" data-act="csv-detalle">⬇ Detalle de entradas y salidas (Excel)</button>
      <button class="btn alt" data-act="imprimir">🖨 Imprimir / guardar PDF</button>
    </section>`;
}

// ---- Registros -------------------------------------------------------
function renderRegistros(m) {
  const alumnos = S.users.filter(u => u.rol !== 'admin').sort((a, b) => a.nombre.localeCompare(b.nombre));
  const lista = S.records.filter(r => !S.filtro || r.uid === S.filtro).sort((a, b) => b.entrada - a.entrada);
  let dia = '';
  m.innerHTML = `
    <section class="card">
      <button class="btn" data-act="jornada-pasada">+ Registrar jornada pasada</button>
      <p class="small muted">Para cargar horas de días anteriores (antes de usar la app) a varios compañeros a la vez.</p>
    </section>
    <section class="card">
      <label>Compañero
        <select data-change="filtro"><option value="">Todos</option>
          ${alumnos.map(u => `<option value="${u.id}" ${S.filtro === u.id ? 'selected' : ''}>${esc(u.nombre)}</option>`).join('')}
        </select></label>
      ${S.filtro ? `<p class="small">Total: <b>${fmtDur(lista.reduce((s, r) => s + (r.horas || 0), 0))}</b> en ${lista.length} registro(s)</p>` : ''}
    </section>
    <section class="card">
      ${lista.map(r => {
        const d = fmtFecha(r.entrada); const cab = d !== dia ? `<div class="dia">${d}</div>` : ''; dia = d;
        return `${cab}<div class="item">
          <div><b>${esc(nombreDe(r.uid, r.nombre))}</b><div class="small muted">${esc(r.partida)}</div>
            <div class="small">${fmtHora(r.entrada)} – ${r.salida ? fmtHora(r.salida) : '<span class="ok-text">en obra</span>'}${r.salida ? ' · <b>' + fmtDur(r.horas) + '</b>' : ''}</div></div>
          <div class="col-btns"><button class="chip" data-act="editar" data-id="${r.id}">Editar</button>
            <button class="chip danger" data-act="borrar" data-id="${r.id}">Borrar</button></div>
        </div>`;
      }).join('') || `<p class="muted small">Sin registros.</p>`}
    </section>`;
}

function editarRegistro(id) {
  const r = S.records.find(x => x.id === id); if (!r) return;
  dlg.innerHTML = `
  <form method="dialog" class="form">
    <h3>Editar registro</h3>
    <p class="muted">${esc(nombreDe(r.uid, r.nombre))}</p>
    <label>Partida<input name="partida" value="${esc(r.partida)}" required></label>
    <label>Entrada<input name="entrada" type="datetime-local" value="${toLocalInput(r.entrada)}" required></label>
    <label>Salida<input name="salida" type="datetime-local" value="${r.salida ? toLocalInput(r.salida) : ''}"></label>
    <p class="small muted">Deja la salida vacía si el compañero sigue en obra.</p>
    <div class="row"><button class="btn alt" value="cancel" formnovalidate>Cancelar</button><button class="btn" value="ok">Guardar</button></div>
  </form>`;
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const f = dlg.querySelector('form');
    const entrada = fromLocalInput(f.entrada.value), salida = fromLocalInput(f.salida.value);
    if (!entrada) return toast('Falta la hora de entrada.', 'err');
    if (salida && salida <= entrada) return toast('La salida debe ser después de la entrada.', 'err');
    const u = S.users.find(x => x.id === r.uid);
    let patch = null;
    if (salida && u?.abierto === r.id) patch = { abierto: null };
    if (!salida && r.salida) {
      if (u?.abierto && u.abierto !== r.id && S.records.some(x => x.id === u.abierto && !x.salida)) return toast('Ese compañero ya tiene otra entrada abierta.', 'err');
      patch = { abierto: r.id };
    }
    store.updateRecord(r.id, { partida: f.partida.value.trim(), entrada, salida: salida || null, horas: salida ? r4(horasEntre(entrada, salida)) : null }, r.uid, patch)
      .then(() => toast('Registro actualizado')).catch(fallo);
  };
  dlg.showModal();
}

/** Carga una jornada ya trabajada (fecha + hora de entrada y salida) a varios compañeros a la vez. */
function jornadaPasada() {
  const alumnos = S.users.filter(u => u.rol !== 'admin').sort((a, b) => a.nombre.localeCompare(b.nombre));
  if (!alumnos.length) return toast('Aún no hay compañeros registrados. Pídeles que creen su cuenta primero.', 'err');
  const d = new Date(); d.setDate(d.getDate() - 1);
  const ayer = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  dlg.innerHTML = `
  <form method="dialog" class="form">
    <h3>Registrar jornada pasada</h3>
    <label>Partida
      <select name="partida">${PARTIDAS.map(p => `<option>${p}</option>`).join('')}</select></label>
    <input name="otra" placeholder="Escribe la partida" hidden>
    <label>Fecha<input name="fecha" type="date" value="${ayer}" required></label>
    <div class="row">
      <label>Entrada<input name="hIni" type="time" value="08:00" required></label>
      <label>Salida<input name="hFin" type="time" value="12:00" required></label>
    </div>
    <p class="small" id="jp-horas"></p>
    <div class="card-head"><b class="small">Compañeros (${alumnos.length})</b>
      <span><a href="#" id="jp-todos" class="small">Todos</a> · <a href="#" id="jp-ninguno" class="small">Ninguno</a></span></div>
    <div class="checks">${alumnos.map(u => `<label class="check"><input type="checkbox" name="uid" value="${u.id}" checked> ${esc(u.nombre)}</label>`).join('')}</div>
    <p class="small muted">Si alguien llegó tarde o se fue antes, luego corriges su registro con «Editar».</p>
    <div class="row"><button class="btn alt" value="cancel" formnovalidate>Cancelar</button><button class="btn" value="ok">Guardar</button></div>
  </form>`;
  const f = dlg.querySelector('form');
  const calc = () => {
    if (!f.fecha.value || !f.hIni.value || !f.hFin.value) return null;
    const ini = new Date(`${f.fecha.value}T${f.hIni.value}`).getTime();
    let fin = new Date(`${f.fecha.value}T${f.hFin.value}`).getTime();
    if (fin <= ini) fin += 24 * 3.6e6; // terminó pasada la medianoche
    return { ini, fin, h: horasEntre(ini, fin) };
  };
  const pintar = () => {
    const c = calc(); const n = f.querySelectorAll('[name=uid]:checked').length;
    $('#jp-horas', dlg).innerHTML = c ? `Duración: <b>${fmtDur(c.h)}</b> por compañero · ${n} seleccionado(s)` +
      (new Date(c.fin).getDate() !== new Date(c.ini).getDate() ? ' · <b>termina al día siguiente</b>' : '') : '';
  };
  f.addEventListener('input', pintar);
  f.partida.addEventListener('change', () => { f.otra.hidden = f.partida.value !== 'Otra'; });
  $('#jp-todos', dlg).onclick = e => { e.preventDefault(); f.querySelectorAll('[name=uid]').forEach(c => (c.checked = true)); pintar(); };
  $('#jp-ninguno', dlg).onclick = e => { e.preventDefault(); f.querySelectorAll('[name=uid]').forEach(c => (c.checked = false)); pintar(); };
  pintar();
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const c = calc();
    const partida = f.partida.value === 'Otra' ? f.otra.value.trim() : f.partida.value;
    const uids = [...f.querySelectorAll('[name=uid]:checked')].map(x => x.value);
    if (!c || !partida) return toast('Completa la partida, la fecha y las horas.', 'err');
    if (!uids.length) return toast('No seleccionaste a ningún compañero.', 'err');
    if (c.fin > Date.now()) return toast('La salida no puede estar en el futuro.', 'err');
    const lista = uids.map(uid => ({ uid, nombre: S.users.find(u => u.id === uid)?.nombre || '', partida,
      entrada: c.ini, salida: c.fin, horas: r4(c.h), manual: true }));
    store.addRecords(lista).then(() => toast(`Jornada registrada a ${uids.length} compañero(s) · ${fmtDur(c.h)} c/u`, 'ok')).catch(fallo);
  };
  dlg.showModal();
}

function agregarCompanero() {
  dlg.innerHTML = `
  <form method="dialog" class="form">
    <h3>Agregar compañero sin celular</h3>
    <label>Apellidos y nombres<input name="nombre" required></label>
    <label>Código de estudiante<input name="codigo" required inputmode="numeric"></label>
    <div class="row"><button class="btn alt" value="cancel" formnovalidate>Cancelar</button><button class="btn" value="ok">Agregar</button></div>
  </form>`;
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const f = dlg.querySelector('form');
    store.addUser({ nombre: f.nombre.value.trim(), codigo: f.codigo.value.trim() }).then(() => toast('Compañero agregado')).catch(fallo);
  };
  dlg.showModal();
}

// ---- Exportar --------------------------------------------------------
function descargarCSV(nombre, filas) {
  const csv = '﻿' + filas.map(f => f.map(c => {
    const s = String(c ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const hoyArchivo = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function csvResumen() {
  const filas = [['N°', 'Apellidos y nombres', 'Código', 'Días asistidos', 'Horas (decimal)', 'Horas (h:min)', 'Participación (%)']];
  resumen().forEach((x, i) => filas.push([i + 1, x.u.nombre, x.u.codigo, x.dias, decimal(x.horas), fmtDur(x.horas), decimal(x.pct, 1)]));
  descargarCSV(`resumen-horas-obra-${hoyArchivo()}.csv`, filas);
}
function csvDetalle() {
  const filas = [['Fecha', 'Apellidos y nombres', 'Código', 'Partida', 'Entrada', 'Salida', 'Horas (decimal)', 'Horas (h:min)']];
  [...S.records].sort((a, b) => a.entrada - b.entrada).forEach(r => {
    const u = S.users.find(x => x.id === r.uid);
    filas.push([fmtFecha(r.entrada), u?.nombre || r.nombre, u?.codigo || '', r.partida, fmtHora(r.entrada),
      r.salida ? fmtHora(r.salida) : 'sin salida', r.salida ? decimal(r.horas) : '', r.salida ? fmtDur(r.horas) : '']);
  });
  descargarCSV(`detalle-entradas-salidas-${hoyArchivo()}.csv`, filas);
}
function imprimir() {
  const res = resumen();
  const max = res.length ? res[0].horas : 0;
  $('#print-area').innerHTML = `
    <h1>${esc(INFO.titulo)}</h1>
    <p>${esc(INFO.institucion)}<br>Curso: ${esc(INFO.curso)} · Docente: ${esc(INFO.docente)}<br>
    Encargado: ${esc(S.perfil.nombre)} · Fecha del reporte: ${fmtFecha(Date.now())} ${fmtHora(Date.now())}</p>
    <table><thead><tr><th>N°</th><th>Apellidos y nombres</th><th>Código</th><th>Días</th><th>Horas</th><th>Participación</th></tr></thead>
    <tbody>${res.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.u.nombre)}</td><td>${esc(x.u.codigo)}</td><td>${x.dias}</td><td>${fmtDur(x.horas)}</td><td>${x.pct.toFixed(1)} %</td></tr>`).join('')}</tbody></table>
    <p class="nota">Participación (%) = horas del estudiante ÷ ${decimal(max)} h (máximo del grupo) × 100. Horas = salida − entrada registradas con QR.</p>
    <div class="firmas"><div>Encargado de obra</div><div>Docente del curso</div></div>`;
  window.print();
}

// ---- Acciones --------------------------------------------------------
const ACT = {
  'auth-tab': b => renderAuth(b.dataset.t),
  'demo-login': b => store.login(b.dataset.email, '123456').catch(fallo),
  'reset-demo': () => { if (confirm('¿Borrar los datos de la demo y empezar de nuevo?')) store.resetDemo(); },
  olvide: () => {
    const email = prompt('Escribe tu correo y te enviaremos un enlace para cambiar la contraseña:');
    if (email) store.resetPassword(email.trim()).then(() => toast('Revisa tu correo (también la carpeta de spam).')).catch(fallo);
  },
  salir: () => { if (confirm('¿Cerrar sesión?')) { stopCam(); store.logout(); } },
  instalar: () => instalar(),
  tab: b => { if (S.tab === b.dataset.t) return; if (S.tab === 'escanear') stopCam(); S.tab = b.dataset.t; renderTab(); window.scrollTo(0, 0); },
  cam: () => (escaneando ? stopCam() : iniciarCam()),
  manual: b => { const u = S.users.find(x => x.id === b.dataset.uid); if (u) { const r = marcar(u, { preguntar: true }); if (r) toast(`${r.tipo === 'entrada' ? 'Entrada' : 'Salida'} registrada · ${u.nombre}`, 'ok'); } },
  'salida-todos': () => {
    const now = Date.now();
    const abiertos = S.records.filter(r => !r.salida);
    if (!abiertos.length || !confirm(`¿Marcar la SALIDA de ${abiertos.length} compañero(s) a las ${fmtHora(now)}?`)) return;
    abiertos.forEach(r => store.closeRecord(r.uid, r.id, now, r4(horasEntre(r.entrada, now))).catch(fallo));
    toast('Salida registrada a todos', 'ok');
  },
  'add-user': () => agregarCompanero(),
  'jornada-pasada': () => jornadaPasada(),
  'ver-registros': b => { S.filtro = b.dataset.uid; S.tab = 'registros'; renderTab(); window.scrollTo(0, 0); },
  editar: b => editarRegistro(b.dataset.id),
  borrar: b => {
    const r = S.records.find(x => x.id === b.dataset.id); if (!r) return;
    if (!confirm(`¿Borrar el registro de ${nombreDe(r.uid, r.nombre)} del ${fmtFecha(r.entrada)} (${fmtHora(r.entrada)})?\nNo se puede deshacer.`)) return;
    const u = S.users.find(x => x.id === r.uid);
    store.deleteRecord(r.id, r.uid, u?.abierto === r.id).then(() => toast('Registro borrado')).catch(fallo);
  },
  'csv-resumen': csvResumen,
  'csv-detalle': csvDetalle,
  imprimir,
};
const CHG = {
  partida: el => { localStorage.setItem('asis_partida', el.value); $('#txt-partida').hidden = el.value !== 'Otra'; if (el.value === 'Otra') $('#txt-partida').focus(); },
  'partida-otra': el => localStorage.setItem('asis_partida_otra', el.value),
  filtro: el => { S.filtro = el.value; renderTab(); },
};

// ---- PWA: instalación y service worker -------------------------------
let promptInstalar = null;
const esStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const esIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function prepararInstalacion() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); promptInstalar = e; document.body.classList.add('can-install'); });
  window.addEventListener('appinstalled', () => { promptInstalar = null; document.body.classList.remove('can-install'); toast('App instalada', 'ok'); });
}
async function instalar() {
  if (!promptInstalar) return;
  promptInstalar.prompt();
  await promptInstalar.userChoice; promptInstalar = null; document.body.classList.remove('can-install');
}
function pistaInstalar() {
  if (esStandalone()) return '';
  if (esIOS()) return `<div class="card hint"><b>📲 Instálala en tu iPhone</b><p class="small">En <b>Safari</b> toca <b>Compartir</b> (□↑) y luego <b>«Agregar a pantalla de inicio»</b>.</p></div>`;
  return `<div class="card hint install-hint"><b>📲 Instala la app</b><p class="small">Toca el botón para tenerla en tu pantalla de inicio.</p><button class="btn" data-act="instalar">Instalar app</button></div>`;
}
function registrarSW() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e));
}

boot();
