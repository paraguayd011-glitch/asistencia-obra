// =====================================================================
//  Capa de datos. Dos versiones con la misma interfaz:
//   - firebase: datos compartidos en la nube (Firestore + Auth), funciona
//     también sin señal en obra (guarda en el celular y sincroniza luego).
//   - demo: todo en localStorage, para probar la app sin configurar nada.
// =====================================================================
import { firebaseConfig } from './firebase-config.js?v=202612080658';

export async function createStore() {
  const forzarDemo = new URLSearchParams(location.search).has('demo');
  const sinConfig = !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('PEGAR');
  return forzarDemo || sinConfig ? demoStore() : firebaseStore();
}

// ---------------------------------------------------------------------
//  FIREBASE
// ---------------------------------------------------------------------
async function firebaseStore() {
  const V = '10.12.2';
  const base = `https://www.gstatic.com/firebasejs/${V}`;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-auth.js`), import(`${base}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  let db;
  try {
    db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  } catch { db = F.getFirestore(app); }

  const lista = qs => qs.docs.map(d => ({ id: d.id, ...d.data() }));
  const usuario = id => F.doc(db, 'usuarios', id);
  const registro = id => F.doc(db, 'registros', id);
  const perfilNuevo = (nombre, codigo) => ({ nombre, codigo, rol: 'alumno', creado: Date.now() });

  return {
    mode: 'firebase',
    onAuth: cb => A.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, email: u.email } : null)),
    async register(email, pass, nombre, codigo) {
      const c = await A.createUserWithEmailAndPassword(auth, email, pass);
      await F.setDoc(usuario(c.user.uid), perfilNuevo(nombre, codigo));
    },
    saveProfile: (uid, nombre, codigo) => F.setDoc(usuario(uid), perfilNuevo(nombre, codigo)),
    login: (email, pass) => A.signInWithEmailAndPassword(auth, email, pass),
    logout: () => A.signOut(auth),
    resetPassword: email => A.sendPasswordResetEmail(auth, email),

    watchUser: (uid, cb, err) => F.onSnapshot(usuario(uid), s => {
      if (!s.exists() && s.metadata.fromCache) return; // esperar respuesta del servidor
      cb(s.exists() ? { id: s.id, ...s.data() } : null);
    }, err),
    watchMyRecords: (uid, cb, err) => F.onSnapshot(F.query(F.collection(db, 'registros'), F.where('uid', '==', uid)), s => cb(lista(s)), err),
    watchConfig: (cb, err) => F.onSnapshot(F.doc(db, 'config', 'general'), s => cb(s.exists() ? s.data() : {}), err),
    watchUsers: (cb, err) => F.onSnapshot(F.collection(db, 'usuarios'), s => cb(lista(s)), err),
    watchRecords: (cb, err) => F.onSnapshot(F.collection(db, 'registros'), s => cb(lista(s)), err),

    addUser: d => F.setDoc(F.doc(F.collection(db, 'usuarios')), { ...perfilNuevo(d.nombre, d.codigo), manual: true }),
    openRecord(u, partida, t) {
      const ref = F.doc(F.collection(db, 'registros'));
      const b = F.writeBatch(db);
      b.set(ref, { uid: u.id, nombre: u.nombre, partida, entrada: t, salida: null, horas: null });
      b.update(usuario(u.id), { abierto: ref.id });
      return b.commit();
    },
    addRecords(lista) {
      const b = F.writeBatch(db);
      lista.forEach(r => b.set(F.doc(F.collection(db, 'registros')), r));
      return b.commit();
    },
    closeRecord(uid, id, t, horas) {
      const b = F.writeBatch(db);
      b.update(registro(id), { salida: t, horas });
      b.update(usuario(uid), { abierto: null });
      return b.commit();
    },
    updateRecord(id, data, uid, patch) {
      const b = F.writeBatch(db);
      b.update(registro(id), data);
      if (patch) b.update(usuario(uid), patch);
      return b.commit();
    },
    deleteRecord(id, uid, limpiarAbierto) {
      const b = F.writeBatch(db);
      b.delete(registro(id));
      if (limpiarAbierto) b.update(usuario(uid), { abierto: null });
      return b.commit();
    },
    setConfig: d => F.setDoc(F.doc(db, 'config', 'general'), d, { merge: true }),
  };
}

// ---------------------------------------------------------------------
//  DEMO (localStorage). Cuentas: encargado@demo.com / ana@demo.com, clave 123456
// ---------------------------------------------------------------------
function demoStore() {
  const KEY = 'asis_demo_v1';
  let db = JSON.parse(localStorage.getItem(KEY) || 'null') || semilla();
  localStorage.setItem(KEY, JSON.stringify(db));
  const watchers = new Set();
  const avisar = () => watchers.forEach(w => w());
  const guardar = () => { localStorage.setItem(KEY, JSON.stringify(db)); queueMicrotask(avisar); return Promise.resolve(); };
  const watch = fn => { watchers.add(fn); queueMicrotask(fn); return () => watchers.delete(fn); };
  // sincroniza entre pestañas (encargado en una, compañero en otra)
  window.addEventListener('storage', e => { if (e.key === KEY && e.newValue) { db = JSON.parse(e.newValue); avisar(); } });

  const nuevoId = () => Math.random().toString(36).slice(2, 12);
  const lista = c => Object.entries(db[c]).map(([id, d]) => ({ id, ...d }));
  let authCb = null;
  let actual = sessionStorage.getItem(KEY + '_uid');
  const setActual = uid => {
    actual = uid;
    uid ? sessionStorage.setItem(KEY + '_uid', uid) : sessionStorage.removeItem(KEY + '_uid');
    authCb && authCb(uid ? { uid } : null);
  };
  const error = code => Object.assign(new Error(code), { code });

  return {
    mode: 'demo',
    onAuth(cb) { authCb = cb; queueMicrotask(() => cb(actual && db.usuarios[actual] ? { uid: actual } : null)); },
    async register(email, pass, nombre, codigo) {
      if (db.cuentas[email]) throw error('auth/email-already-in-use');
      if (pass.length < 6) throw error('auth/weak-password');
      const uid = nuevoId();
      db.cuentas[email] = { pass, uid };
      db.usuarios[uid] = { nombre, codigo, rol: 'alumno', creado: Date.now() };
      await guardar(); setActual(uid);
    },
    saveProfile(uid, nombre, codigo) { db.usuarios[uid] = { nombre, codigo, rol: 'alumno', creado: Date.now() }; return guardar(); },
    async login(email, pass) {
      const c = db.cuentas[email];
      if (!c || c.pass !== pass) throw error('auth/invalid-credential');
      setActual(c.uid);
    },
    async logout() { setActual(null); },
    async resetPassword() { },

    watchUser: (uid, cb) => watch(() => cb(db.usuarios[uid] ? { id: uid, ...db.usuarios[uid] } : null)),
    watchMyRecords: (uid, cb) => watch(() => cb(lista('registros').filter(r => r.uid === uid))),
    watchConfig: cb => watch(() => cb({ ...db.config })),
    watchUsers: cb => watch(() => cb(lista('usuarios'))),
    watchRecords: cb => watch(() => cb(lista('registros'))),

    addUser(d) { db.usuarios[nuevoId()] = { ...d, rol: 'alumno', manual: true, creado: Date.now() }; return guardar(); },
    openRecord(u, partida, t) {
      const id = nuevoId();
      db.registros[id] = { uid: u.id, nombre: u.nombre, partida, entrada: t, salida: null, horas: null };
      db.usuarios[u.id].abierto = id; return guardar();
    },
    addRecords(lista) { lista.forEach(r => { db.registros[nuevoId()] = r; }); return guardar(); },
    closeRecord(uid, id, t, horas) {
      Object.assign(db.registros[id], { salida: t, horas });
      if (db.usuarios[uid]) db.usuarios[uid].abierto = null; return guardar();
    },
    updateRecord(id, data, uid, patch) {
      Object.assign(db.registros[id], data);
      if (patch && db.usuarios[uid]) Object.assign(db.usuarios[uid], patch); return guardar();
    },
    deleteRecord(id, uid, limpiar) {
      delete db.registros[id];
      if (limpiar && db.usuarios[uid]) db.usuarios[uid].abierto = null; return guardar();
    },
    setConfig(d) { Object.assign(db.config, d); return guardar(); },
    resetDemo() { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY + '_uid'); location.reload(); },
  };
}

function semilla() {
  const nombres = ['Torres Rojas, Ana', 'Huamán Cárdenas, Luis', 'Quispe Soto, María', 'Rivera Pari, Jorge', 'Mendoza Ccori, Carla', 'Salazar Inga, Pedro'];
  const db = { cuentas: {}, usuarios: {}, registros: {}, config: {} };
  db.cuentas['encargado@demo.com'] = { pass: '123456', uid: 'admin' };
  db.usuarios.admin = { nombre: 'Encargado (demo)', codigo: '0000', rol: 'admin', creado: Date.now() };
  nombres.forEach((n, i) => {
    const uid = 'a' + (i + 1);
    db.usuarios[uid] = { nombre: n, codigo: String(2024240310 + i), rol: 'alumno', creado: Date.now(), abierto: null };
  });
  db.cuentas['ana@demo.com'] = { pass: '123456', uid: 'a1' };
  // 3 días previos de trabajo (datos de ejemplo)
  let s = 7; const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const partidas = ['Excavación', 'Encofrado', 'Vaciado de concreto'];
  for (let d = 3; d >= 1; d--) {
    const base = new Date(); base.setDate(base.getDate() - d); base.setHours(8, 0, 0, 0);
    nombres.forEach((n, i) => {
      if (rnd() < 0.15) return; // faltó ese día
      const entrada = base.getTime() + Math.round(rnd() * 50) * 60000;
      const salida = base.getTime() + 4 * 3.6e6 + Math.round((rnd() - 0.6) * 60) * 60000;
      db.registros[`r${d}_${i}`] = { uid: 'a' + (i + 1), nombre: n, partida: partidas[3 - d], entrada, salida, horas: Math.round((salida - entrada) / 3.6e6 * 1e4) / 1e4 };
    });
  }
  return db;
}
