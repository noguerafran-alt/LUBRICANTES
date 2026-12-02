// LOOP 4D — aviones vivos con modelo y pintura reales (A4D). Solo dibuja: no hace red salvo bajar las
// liveries (PNG propios) de `rutaLiveries`. Opción apagada por defecto: el host decide si lo crea.
//
//   const av = crearAviones(grupo, camara, { construirAvion, FAMILIA_DE, LIVERY_ALIAS, CLASE, FAMILIAS, COLORES_AEROLINEA });
//   av.setAviones(lista, t);   // lista de /api/aviones, t = epoch (s) de la respuesta
//   av.actualizar(dt);         // cada cuadro
//   raycaster.intersectObject(av.elegible)[0].instanceId -> av.elegible.userData.avion(id) = item de la lista
//   av.dispose();
//
// Los modelos de avion3d.js usan MeshStandardMaterial: la escena necesita luces (ambiente + direccional).
// Ejes del modelo: nariz hacia -x, cola +x, arriba +y, lado izquierdo (el de la pintura) hacia +z.
import * as THREE from 'three';

// Misma proyección que loop4d.js (copiada para no depender del motor ni de sus controles en las pruebas).
const LAT0 = -38, LON0 = -64, KX = Math.cos(LAT0 * Math.PI / 180);
export const xz = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0)];
const KM = 1 / 111, M2U = KM / 1000;   // 1 unidad = 1° de latitud (~111 km)
export const EXAG = 20;                 // exageración vertical por defecto (la misma que las capas del motor)
const KT = 0.514444;                    // nudos -> m/s
const MAX_EXTRAPOLAR_S = 90;            // sin sondeo nuevo, deja de seguir de largo después de esto

// Rotación Y del modelo (nariz -x) para un rumbo 0 = norte (-z), horario. Con θ = -rumbo - 90°
// la nariz (-1,0,0) cae en (sin r, 0, -cos r). Lo verifica prueba-aviones.html.
export const rotYModelo = rumbo => -rumbo * Math.PI / 180 - Math.PI / 2;

// Posición proyectada: muestra (x,z) + velocidad (u/s) * edad, con tope. Pura, para el autochequeo.
export const proyectar = (m, edad) => { const e = Math.min(Math.max(edad, 0), MAX_EXTRAPOLAR_S); return [m.x + m.vx * e, m.z + m.vz * e]; };

// Pintura como A4D (templates/vuelo.html elegirLivery): misma familia + IATA, alias, misma clase
// (otra familia de la misma aerolínea); si nada, null = genérica. `indice` = liveries/indice.json
// ({familia: [IATA...]}) o null (entonces se prueba cada PNG). Devuelve la lista ordenada de intentos.
export function intentosLivery(fam, iata, { indice, CLASE, LIVERY_ALIAS }) {
  if (!iata) return [];
  const codigos = [iata, LIVERY_ALIAS[iata]].filter(Boolean);
  const otras = Object.keys(CLASE).filter(f => f !== fam && CLASE[f] === CLASE[fam]);
  return [...codigos.map(c => [fam, c]), ...otras.flatMap(f => codigos.map(c => [f, c]))]
    .filter(([f, c]) => !indice || (indice[f] || []).includes(c));
}

const cargarImg = src => new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });

export function crearAviones(grupo, camara, {
  rutaLiveries = 'vendor/aviones/liveries', construirAvion, FAMILIA_DE, LIVERY_ALIAS, CLASE, FAMILIAS, COLORES_AEROLINEA,
  colorLejos = '#74ACDF', maxModelos = 40, distModelo = 4, k = 0.1, tope = 0.4,
} = {}) {
  let exag = EXAG, reloj = 0, lista = [], vivo = true;
  const estados = new Map();      // clave -> estado del avión (posición suavizada, modelo asignado)
  const plantillas = new Map();   // clave de pintura -> {grupo|null, promesa}
  const libres = new Map();       // clave de pintura -> modelos clonados sin usar
  let indice = null;
  const promIndice = fetch(rutaLiveries + '/indice.json').then(r => r.ok ? r.json() : null).catch(() => null).then(i => { indice = i; });

  // ---- conos (lejos) + proxy de picking (todos). El proxy no se dibuja: solo recibe el raycast.
  const geoCono = new THREE.ConeGeometry(0.09, 0.36, 4).rotateX(-Math.PI / 2);   // punta al norte (-z)
  const matCono = new THREE.MeshBasicMaterial({ color: colorLejos, side: THREE.DoubleSide });
  const matPick = new THREE.MeshBasicMaterial();
  let conos = null, elegible = null, cap = 0;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), esc = new THREE.Vector3(), EJE_Y = new THREE.Vector3(0, 1, 0);
  function asegurar(n) {
    if (n <= cap) return;
    for (const m of [conos, elegible]) if (m) { grupo.remove(m); m.dispose(); }
    cap = Math.ceil(n * 1.5) + 64;
    conos = new THREE.InstancedMesh(geoCono, matCono, cap);
    elegible = new THREE.InstancedMesh(geoCono, matPick, cap);
    elegible.visible = false;   // no se dibuja, pero Raycaster no mira `visible`
    for (const m of [conos, elegible]) { m.frustumCulled = false; m.renderOrder = 3; grupo.add(m); }
    elegible.userData.avion = id => lista[id] || null;
  }

  asegurar(1);

  // ---- plantillas por familia + pintura: se construye una vez y se clona (geometría y materiales compartidos)
  function envolver(g, F) { const c = new THREE.Group(); g.position.x = -F.L / 2; c.add(g); c.userData = {}; return c; }
  function clavePintura(fam, iata, alt) { return `${fam}|${alt ? alt.join('/') : 'gen:' + (iata || '-')}`; }
  async function plantilla(fam, e) {
    await promIndice;
    // el primer intento (como A4D) cuyo PNG cargue; sin índice puede fallar uno y seguir con el próximo
    let img = null, usada = null;
    for (const [f, c] of intentosLivery(fam, e.iata, { indice, CLASE, LIVERY_ALIAS })) {
      img = await cargarImg(`${rutaLiveries}/${f}/${c}.png`);
      if (img) { usada = [f, c]; break; }
    }
    const clave = clavePintura(fam, e.iata, usada);
    if (plantillas.has(clave)) return plantillas.get(clave);
    const colores = COLORES_AEROLINEA[e.iata] || COLORES_AEROLINEA[LIVERY_ALIAS[e.iata]];
    const F = FAMILIAS[fam], g = envolver(construirAvion(fam, img, img ? null : { nombre: e.aerolinea, iata: e.iata, colores }), F);
    // las hélices se reencuentran en el clon por su posición en el recorrido (userData no se clona bien)
    const orden = []; g.traverse(o => orden.push(o));
    const helices = (g.children[0].userData.helices || []).map(h => orden.indexOf(h));
    g.children[0].userData = {};
    const p = { grupo: g, F, fam, helices, clave };
    plantillas.set(clave, p);
    return p;
  }
  const resueltas = new Map(), pendientes = new Set();   // familia|IATA -> promesa de plantilla
  function pedirPlantilla(e) {
    const fam = FAMILIA_DE[e.tipo];
    if (e.pintura || pendientes.has(e.key) || !fam) return;
    const rk = fam + '|' + e.iata;
    if (!resueltas.has(rk)) resueltas.set(rk, plantilla(fam, e));
    pendientes.add(e.key);
    resueltas.get(rk).then(p => { if (vivo) e.pintura = p; }).catch(() => { e.sinModelo = true; }).finally(() => pendientes.delete(e.key));
  }
  function clonar(p) {
    const pool = libres.get(p.clave);
    if (pool?.length) return pool.pop();
    const c = p.grupo.clone(), orden = []; c.traverse(o => orden.push(o));
    c.userData = { helices: p.helices.map(i => orden[i]), clave: p.clave };
    return c;
  }
  function soltar(e) {
    if (!e.modelo) return;
    grupo.remove(e.modelo);
    const pool = libres.get(e.modelo.userData.clave) || []; pool.push(e.modelo); libres.set(e.modelo.userData.clave, pool);
    e.modelo = null;
  }

  // ---- datos
  function setAviones(nueva, t) {
    lista = nueva || [];
    const ahora = Date.now() / 1000, vistas = new Set();
    lista.forEach((a, i) => {
      const key = a.hex || a.matricula || a.vuelo || 'i' + i; vistas.add(key);
      const [x, z] = xz(a.lon, a.lat);
      const v = (a.vel_kt || 0) * KT / 1000 * KM, r = ((a.rumbo ?? 0) * Math.PI) / 180;
      const edad0 = Math.max(0, (t ?? ahora) - (a.visto_epoch ?? t ?? ahora));
      const y = a.en_tierra ? 0 : Math.max(0, (a.alt_ft || 0) * 0.3048 / 1000 * KM);   // sin exagerar: se aplica al dibujar
      let e = estados.get(key);
      const muestra = { x, z, vx: v * Math.sin(r), vz: -v * Math.cos(r), edad0, t0: reloj };
      if (!e) { e = { key, errX: 0, errZ: 0, errY: 0, rumbo: a.rumbo ?? 0, y }; estados.set(key, e); }
      else {   // sin saltos: el error entre lo que se dibuja y lo nuevo decae solo
        const [px, pz] = proyectar(e.m, e.m.edad0 + reloj - e.m.t0), [nx, nz] = proyectar(muestra, edad0);
        e.errX = px + e.errX - nx; e.errZ = pz + e.errZ - nz; e.errY = e.y + e.errY - y;
      }
      Object.assign(e, { m: muestra, y, tipo: a.tipo, iata: a.iata, aerolinea: a.aerolinea, rumboObj: a.rumbo ?? e.rumbo });
      e.idx = i;
    });
    for (const [key, e] of estados) if (!vistas.has(key)) { soltar(e); estados.delete(key); }
    asegurar(lista.length);
  }

  // ---- cuadro
  const cerca = [];
  function actualizar(dt) {
    if (!vivo || !conos) return;
    reloj += dt;
    const decae = Math.exp(-dt * 2), gira = 1 - Math.exp(-dt * 4), cam = camara.position;
    cerca.length = 0;
    for (const e of estados.values()) {
      const [x0, z0] = proyectar(e.m, e.m.edad0 + reloj - e.m.t0);
      e.errX *= decae; e.errZ *= decae; e.errY *= decae;
      e.px = x0 + e.errX; e.pz = z0 + e.errZ; e.py = Math.max(0, e.y + e.errY) * exag;
      let d = e.rumboObj - e.rumbo; d = ((d + 540) % 360) - 180; e.rumbo += d * gira;
      e.dist = Math.hypot(cam.x - e.px, cam.y - e.py, cam.z - e.pz);
      if (e.dist < distModelo && FAMILIA_DE[e.tipo] && !e.sinModelo) cerca.push(e);
    }
    cerca.sort((a, b) => a.dist - b.dist);
    const conModelo = new Set();
    for (const e of cerca.slice(0, maxModelos)) {
      pedirPlantilla(e);
      if (e.pintura) conModelo.add(e);
    }
    for (const e of estados.values()) {
      q.setFromAxisAngle(EJE_Y, -e.rumbo * Math.PI / 180);
      const i = e.idx;
      if (conModelo.has(e)) {
        const L = e.pintura.F.L, tam = Math.min(Math.max(e.dist * k, L * M2U), tope), s = tam / L;
        if (!e.modelo) { e.modelo = clonar(e.pintura); grupo.add(e.modelo); }
        e.modelo.position.set(e.px, e.py, e.pz);
        e.modelo.quaternion.setFromAxisAngle(EJE_Y, rotYModelo(e.rumbo));
        e.modelo.scale.setScalar(s);
        for (const h of e.modelo.userData.helices) h.rotation.x += dt * 40;
        conos.setMatrixAt(i, m4.makeScale(0, 0, 0));
        // proxy de picking del tamaño del modelo en pantalla
        elegible.setMatrixAt(i, m4.compose(pos.set(e.px, e.py, e.pz), q, esc.setScalar(tam / 0.36)));
      } else {
        if (e.modelo) soltar(e);
        pos.set(e.px, Math.max(0.03, e.py), e.pz);   // el cono nunca se hunde en el mapa
        conos.setMatrixAt(i, m4.compose(pos, q, esc.setScalar(1)));
        elegible.setMatrixAt(i, m4);
      }
    }
    conos.count = elegible.count = lista.length;
    conos.instanceMatrix.needsUpdate = elegible.instanceMatrix.needsUpdate = true;
  }

  function dispose() {
    vivo = false;
    for (const e of estados.values()) soltar(e);
    for (const pool of libres.values()) for (const m of pool) grupo.remove(m);
    for (const m of [conos, elegible]) if (m) { grupo.remove(m); m.dispose(); }
    geoCono.dispose(); matCono.dispose(); matPick.dispose();
    const vistos = new Set();
    for (const p of plantillas.values()) p.grupo.traverse(o => {
      o.geometry?.dispose();
      for (const mt of [].concat(o.material || [])) {
        if (vistos.has(mt)) continue; vistos.add(mt);
        for (const tx of [mt.map]) tx?.dispose();
        mt.dispose();
      }
    });
    plantillas.clear(); resueltas.clear(); libres.clear(); estados.clear(); lista = [];
  }

  const api = {
    setAviones, actualizar, dispose,
    get elegible() { return elegible; },   // se rehace si crece la lista: pedirlo en cada raycast
    setExag: v => { exag = v; },
    // diagnóstico para pruebas
    _estados: estados, _plantillas: plantillas,
  };
  return api;
}
