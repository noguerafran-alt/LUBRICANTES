// LOOP 4D — motor 3D de Argentina reutilizable (Universo Downstream YPF).
// Solo dibuja: no hace ninguna llamada de red. El host le pasa los contornos y las capas; el motor
// avisa el click por onElegir. Se copia a cada repo con tools/vendorizar.py (no editar la copia).
//
//   import { montar, contornosDeARGEO } from './loop4d/loop4d.js';
//   const u = montar(host, { contornos, capas, onElegir: (item, capa) => ... });
//   u.actualizar(capas); u.modo('holo'); u.anio(2015); u.cerrar();
//
// capa = { id, nombre, color, tipo: 'punto'|'torre'|'pozo'|'avion', tam?, altoMax?, items: [item] }
// item = { lat, lon, titulo?, datos?, anio?, valor?, prof_m?, alt_ft?, rumbo? }
//   torre: alto ∝ valor (sin valor en ninguna = alto fijo; sin valor en una = disco chato, nunca inventado)
//   pozo/punto con anio: se ve desde ese año (la 4ª dimensión); pozo dibuja la caña bajo tierra con prof_m
//   capa.modelo = 'estacion'|'refineria'|'puerto'|'pozo'|'planta'|'aeroplanta' → modelo 3D al acercarse (opción modelos)
//   capa tipo 'linea' = { lineas: [[[lon,lat],…],…] } (ductos); tipo 'avion' con aviones3d = modelos con livery
// Opciones nuevas, TODAS APAGADAS por defecto (la copia de Cloudera corre sin red):
//   teselas: true|{fuente,relieve,…}  foto satelital (Esri) con relieve (AWS Terrain Tiles), o fuente 'ign' (Argenmap); si fallan,
//                                 avisa por onAviso y quedan los contornos. Con relieve, puntos y modelos se apoyan en el terreno.
//   etiquetas: true|{lineas(item, capa) → [string], tope=40, maxDist=0.3, corte=2.5}  carteles (título + 1.ª línea) al acercarse,
//     desamontonados en pantalla (sprites: se ven en holo y VR)
//   google: {clave: async () → string|null}  habilita u.google3d(lon, lat): Google Photorealistic 3D Tiles A PEDIDO (cada apertura
//                                 se cobra; nunca en show). Se carga con import() dinámico: sin esta opción no se baja nada de Google.
//   modelos: true                 modelos 3D procedurales por zoom (motor/modelos.js)
//   modelosExtra: {camion: {fabrica, real, k, radio, max}}  modelos del host (p.ej. la abastecedora .glb de A4D)
//   ciudad: true|{url}             calles por clase, edificios extruidos (z14) y nombres de ciudades/pueblos (teselas vectoriales de
//                                 OpenFreeMap, © OpenStreetMap contributors · © OpenMapTiles) sobre el relieve. import() dinámico de ./ciudad.js: sin la
//                                 opción no se baja nada (ni hace falta el archivo). Si falla, avisa por onAviso('ciudad'). No en holo.
//   oscuro: true                  mapa plano y negro (pedido del usuario 2026-12-02): fondo negro, sin piso ni grilla, contornos grises,
//                                 calles y edificios de `ciudad` en grises. Pensado con teselas: false (sin relieve).
//   aviones3d: {construirAvion, FAMILIA_DE, LIVERY_ALIAS, CLASE, FAMILIAS, COLORES_AEROLINEA, rutaLiveries}  (avion3d.js de A4D)
import * as THREE from 'three';
import { OrbitControls } from './OrbitControls.js';
import { VRButton } from './VRButton.js';
import { crearTeselas } from './teselas.js';
import { crearLOD } from './modelos.js';
import { crearAviones } from './aviones.js';
import { crearEtiquetas } from './etiquetas.js';

export const VERSION = '2c83c9e 2026-12-02';
const LAT0 = -38, LON0 = -64, KX = Math.cos(LAT0 * Math.PI / 180);
const KM = 1 / 111, EXAG_AIRE = 20, EXAG_SUELO = 60;
export const xz = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0)];

// window.AR_GEO de LUBRICANTES (Natural Earth): paths SVG en centésimas de grado, x = lon·cos40°, y = −lat.
export function contornosDeARGEO(geo) {
  const c40 = Math.cos(40 * Math.PI / 180), out = [];
  for (const p of Object.values(geo.provincias))
    for (const t of p.d.match(/[MLZ][^MLZ]*/g) || []) {
      if (t[0] === 'M') out.push([]);
      if (t[0] !== 'Z') { const [x, y] = t.slice(1).split(',').map(Number); out.at(-1).push([x / 100 / c40, -y / 100]); }
    }
  return out.filter(r => r.length > 1);
}

function matPunto(U, color, tam) {
  return new THREE.ShaderMaterial({
    uniforms: { uAnio: U.uAnio, uEscala: U.uEscala, uColor: { value: new THREE.Color(color) }, uTam: { value: tam } },
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      attribute float anio; uniform float uAnio, uEscala, uTam; varying float vB;
      void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); gl_Position = projectionMatrix*mv;
        float edad = uAnio - anio;
        if (anio > 0. && edad < 0.) { gl_Position = vec4(2.,2.,2.,1.); vB = 0.; return; }
        vB = anio > 0. ? 1. + 2.5*(1. - clamp(edad/1.5, 0., 1.)) : 1.;
        gl_PointSize = clamp(uTam*vB*uEscala*0.5/ -mv.z, 2., 48.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <logdepthbuf_pars_fragment>
      uniform vec3 uColor; varying float vB;
      void main(){
        #include <logdepthbuf_fragment>
        float r = length(gl_PointCoord-.5); if (r > .5) discard;
        gl_FragColor = vec4(uColor*min(vB,1.6), smoothstep(.5,.05,r)); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}
function matCana(U, color) {
  return new THREE.ShaderMaterial({
    uniforms: { uAnio: U.uAnio, uColor: { value: new THREE.Color(color) } },
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      attribute float anio; uniform float uAnio; varying float vV;
      void main(){ vV = (anio > 0. && uAnio < anio) ? 0. : 1.; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <logdepthbuf_pars_fragment>
      uniform vec3 uColor; varying float vV; void main(){
        #include <logdepthbuf_fragment>
        if (vV < .5) discard; gl_FragColor = vec4(uColor, .28); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

export function montar(host, { contornos = [], capas = [], onElegir = () => {}, fondo = '#02060c', vr = false, holoEspejo = true,
                                teselas = false, modelos = false, modelosExtra = {}, aviones3d = null, onAviso = () => {},
                                etiquetas = false, google = null, ciudad = false, oscuro = false } = {}) {
  if (oscuro) fondo = '#000';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Mapa 3D de Argentina');
  host.append(canvas);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true }); }
  catch (e) { canvas.remove(); throw new Error('este navegador no tiene WebGL'); }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.xr.enabled = !!vr;

  const U = { uAnio: { value: 9999 }, uEscala: { value: 400 } };
  const escena = new THREE.Scene();
  escena.background = new THREE.Color(fondo);
  const niebla = new THREE.Fog(fondo, 45, 95);
  escena.fog = niebla;
  const mundo = new THREE.Group();
  escena.add(mundo);
  const camara = new THREE.PerspectiveCamera(45, 1, 0.0005, 400);   // near chico + log depth: del país a nivel calle (~200 m)
  camara.position.set(1.5, 30, 24);
  const controles = new OrbitControls(camara, canvas);
  controles.target.set(1.5, 0, -3);
  controles.enableDamping = true;
  controles.maxPolarAngle = Math.PI * 0.62;
  controles.minDistance = 0.002; controles.maxDistance = 90;

  // base: piso translúcido (tapa a medias lo que está bajo tierra), grilla y contornos
  const base = new THREE.Group();
  const piso = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#03101a', transparent: true, opacity: 0.62, depthWrite: false }));
  piso.position.set(0, -0.006, -2); piso.renderOrder = 1;   // debajo de las teselas (-0.004)
  const grilla = new THREE.GridHelper(60, 60, '#0b2a3c', '#071a26');
  grilla.position.set(0, -0.005, -2); grilla.renderOrder = 2;
  grilla.material.transparent = true; grilla.material.opacity = 0.5;
  base.add(piso, grilla);
  const pts = [];
  for (const r of contornos) for (let i = 1; i < r.length; i++) {
    const [ax, az] = xz(...r[i - 1]), [bx, bz] = xz(...r[i]);
    pts.push(ax, 0, az, bx, 0, bz);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const lineas = new THREE.LineSegments(lg, new THREE.LineBasicMaterial(oscuro ? { color: '#59626e', transparent: true, opacity: 0.85 }
    : { color: '#2fb6d6', transparent: true, opacity: 0.55 }));
  lineas.renderOrder = 2;
  base.add(lineas);
  mundo.add(base);
  // luces: solo las usan los modelos 3D y los aviones (MeshStandard); lo demás es MeshBasic/Shader
  escena.add(new THREE.HemisphereLight('#eaf4ff', '#6b7b8c', 1.7));   // más clara: "está muy oscuro todo" (2026-12-02)
  const sol = new THREE.DirectionalLight('#fff4e0', 2.8); sol.position.set(5, 8, 6); escena.add(sol);
  const MODELOS = ['estacion', 'refineria', 'puerto', 'pozo', 'planta', 'aeroplanta', ...Object.keys(modelosExtra)];
  let tesFallo = false;
  const tes = teselas ? crearTeselas(mundo, camara, { ...(teselas === true ? {} : teselas), onAlturas: () => reapoyar(),
    onError: m => { tesFallo = true; piso.visible = grilla.visible = modoAct !== 'holo'; onAviso('teselas', m); } }) : null;
  if (tes) piso.visible = grilla.visible = false;   // piso y grilla oscurecían/cortaban las teselas (vuelven si fallan)
  // con relieve el piso es opaco: la cámara no baja del horizonte (0.62π servía para ver pozos bajo el piso translúcido)
  const conRelieve = !!tes && (teselas === true || (teselas.relieve !== false && teselas.fuente !== 'ign'));
  if (conRelieve || oscuro) controles.maxPolarAngle = Math.PI * 0.48;   // oscuro: sin piso, desde abajo se verían los modelos al revés
  if (oscuro) piso.visible = grilla.visible = false;   // todo negro: el fondo hace de piso
  const lonLat = (v) => [v.x / KX + LON0, LAT0 - v.z];
  const alt = (lon, lat) => (tes && !tesFallo && tes.alturaEn?.(lon, lat)) || 0;   // y del terreno (0 sin relieve)
  const lod = modelos ? crearLOD(mundo, camara, { tipos: Object.fromEntries(MODELOS.map(k => [k, modelosExtra[k] || {}])), alturaEn: alt }) : null;
  const eti = etiquetas ? crearEtiquetas(mundo, camara, { tope: etiquetas.tope ?? 40, alto: () => renderer.domElement.clientHeight }) : null;
  const lineasDe = etiquetas?.lineas || ((i) => Object.entries(i.datos || {}).filter(([, v]) => v !== '' && v != null && typeof v !== 'object')
    .slice(0, 3).map(([k, v]) => `${k}: ${v}`));
  // calles y ciudades: se baja ./ciudad.js solo con la opción (LUBRICANTES/Cloudera no la usan ni tienen el archivo)
  let ciu = null, cerrado = false;
  if (ciudad) import('./ciudad.js').then(({ crearCiudad }) => {
    if (cerrado) return;   // cerrar() llegó mientras se bajaba el módulo
    ciu = crearCiudad(mundo, camara, { ...(ciudad === true ? {} : ciudad), alturaEn: alt, alto: () => canvas.clientHeight, oscuro, onError: m => onAviso('ciudad', m) });
    ciu.setVisible(modoAct !== 'holo');
  }).catch(e => onAviso('ciudad', `no cargó ciudad.js: ${e.message}`));
  let g3d = null, g3dPide = 0;
  const av = aviones3d ? crearAviones(mundo, camara, aviones3d) : null;
  let capaAviones = null;
  function recalcModelos() {
    if (!lod) return;
    const por = {};
    for (const v of vivas) if (v.capa.modelo && v.capa.visible !== false) (por[v.capa.modelo] ||= []).push(...v.items);
    for (const k of MODELOS) lod.setItems(k, por[k] || []);
  }

  // ---------- capas ----------
  let vivas = [];          // [{capa, objs:[], pick}]
  const pickables = [];
  function limpiar(aviones = true) {
    for (const v of vivas) for (const o of v.objs) {
      mundo.remove(o); if (o.isInstancedMesh) o.dispose(); o.geometry.dispose(); o.material.dispose();
    }
    vivas = []; pickables.length = 0;
    if (aviones && av) { av.setAviones([], Date.now() / 1000); capaAviones = null; }   // una lista vacía también limpia
  }
  // llegaron alturas nuevas del relieve: se rearman las capas (no los aviones, que van por altitud) y los modelos sobre el terreno
  function reapoyar() { const cs = vivas.map(v => v.capa); limpiar(false); cs.forEach(c => construir(c, true)); recalcModelos(); }
  function construir(capa, reapoyo = false) {
    const it = (capa.items || []).filter(i => Number.isFinite(i.lat) && Number.isFinite(i.lon));
    const n = it.length, v = { capa, items: it, objs: [] };
    vivas.push(v);
    const color = capa.color || '#5ee7ff';
    // alturas al ras: puntos a ~20 m (0.0002) y líneas a ~10 m; a nivel calle 0.01 (1 km) se veía flotando
    if (capa.tipo === 'linea') {
      const lp = [];
      for (const l of capa.lineas || []) for (let k = 1; k < l.length; k++) {
        const [ax, az] = xz(...l[k - 1]), [bx, bz] = xz(...l[k]);
        lp.push(ax, alt(...l[k - 1]) + 0.0001, az, bx, alt(...l[k]) + 0.0001, bz);
      }
      if (lp.length) {
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
        const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
        l.renderOrder = 3; v.objs.push(l);
      }
      v.objs.forEach(o => { o.visible = capa.visible !== false; mundo.add(o); });
      return;
    }
    if (capa.tipo === 'avion' && av) { capaAviones = capa; if (!reapoyo) av.setAviones(capa.visible === false ? [] : it, capa.t || Date.now() / 1000); return; }
    if (!n) return;
    if (capa.tipo === 'torre') {
      const conValor = it.filter(i => Number.isFinite(i.valor));
      const max = Math.max(0, ...conValor.map(i => i.valor)) || 1, alto = capa.altoMax || 2.5;
      const geo = new THREE.CylinderGeometry(0.05, 0.08, 1, 6).translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide }), n);
      const tope = new Float32Array(n * 3), m4 = new THREE.Matrix4();
      it.forEach((i, k) => {
        const [x, z] = xz(i.lon, i.lat);
        const h = !conValor.length ? alto * 0.4 : Number.isFinite(i.valor) ? Math.max(0.04, Math.max(0, i.valor) / max * alto) : 0.015;
        const a = alt(i.lon, i.lat);
        im.setMatrixAt(k, m4.makeScale(1, h, 1).setPosition(x, a, z)); tope.set([x, a + h, z], k * 3);
      });
      im.computeBoundingSphere();
      im.renderOrder = 3; im.userData.v = v;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(tope, 3));
      g.setAttribute('anio', new THREE.BufferAttribute(new Float32Array(n), 1));
      const brillo = new THREE.Points(g, matPunto(U, color, capa.tam || 1.4)); brillo.renderOrder = 3;
      v.objs.push(im, brillo); pickables.push(im);
    } else if (capa.tipo === 'avion') {
      const geo = new THREE.ConeGeometry(0.09, 0.36, 4).rotateX(-Math.PI / 2);   // punta al norte (−z)
      const im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }), n);
      const cp = new Float32Array(n * 6), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), eje = new THREE.Vector3(0, 1, 0);
      it.forEach((i, k) => {
        const [x, z] = xz(i.lon, i.lat);
        const y = Math.max(0.03, (i.alt_ft || 0) * 0.3048 / 1000 * KM * EXAG_AIRE);
        q.setFromAxisAngle(eje, -(i.rumbo || 0) * Math.PI / 180);
        im.setMatrixAt(k, m4.compose(new THREE.Vector3(x, y, z), q, s));
        cp.set([x, alt(i.lon, i.lat), z, x, y, z], k * 6);
      });
      im.computeBoundingSphere();
      im.renderOrder = 3; im.userData.v = v;
      const lgeo = new THREE.BufferGeometry();
      lgeo.setAttribute('position', new THREE.BufferAttribute(cp, 3));
      const caidas = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.18 }));
      v.objs.push(im, caidas); pickables.push(im);
    } else {   // punto | pozo
      const pos = new Float32Array(n * 3), an = new Float32Array(n);
      it.forEach((i, k) => { const [x, z] = xz(i.lon, i.lat); pos.set([x, alt(i.lon, i.lat) + 0.0002, z], k * 3); an[k] = i.anio > 0 ? i.anio : 0; });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('anio', new THREE.BufferAttribute(an, 1));
      const p = new THREE.Points(g, matPunto(U, color, capa.tam || 0.8));
      p.renderOrder = 3; p.userData.v = v;
      v.objs.push(p); pickables.push(p);
      if (capa.tipo === 'pozo') {
        const lp = new Float32Array(n * 6), la = new Float32Array(n * 2);
        it.forEach((i, k) => {
          const [x, z] = xz(i.lon, i.lat), prof = (i.prof_m || 0) / 1000 * KM * EXAG_SUELO;
          const a = alt(i.lon, i.lat);
          lp.set([x, a, z, x, a - prof, z], k * 6); la[k * 2] = la[k * 2 + 1] = an[k];
        });
        const cg = new THREE.BufferGeometry();
        cg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
        cg.setAttribute('anio', new THREE.BufferAttribute(la, 1));
        const cana = new THREE.LineSegments(cg, matCana(U, color)); cana.renderOrder = 0;
        v.objs.push(cana);
      }
    }
    v.objs.forEach(o => { o.visible = capa.visible !== false; mundo.add(o); });
  }
  function actualizar(nuevas) { limpiar(); (nuevas || []).forEach(construir); recalcModelos(); }
  actualizar(capas);

  // ---------- selección ----------
  const rc = new THREE.Raycaster();
  function elegir(rayo) {
    rc.ray.copy(rayo);
    rc.params.Points.threshold = renderer.xr.isPresenting ? 0.012 : Math.max(1e-5, rayo.origin.distanceTo(controles.target) * 0.012);   // a nivel calle también
    if (av && capaAviones && capaAviones.visible !== false) {   // los aviones primero: están en el aire, delante del resto
      av.elegible.computeBoundingSphere();   // las matrices cambian cada cuadro: la esfera vieja hacía fallar el raycast
      const h = rc.intersectObject(av.elegible, false)[0];
      const a = h && av.elegible.userData.avion(h.instanceId);
      if (a) return { item: a, capa: capaAviones, punto: h.point };
    }
    const raizLod = lod && mundo.getObjectByName('lod-modelos');   // el modelo 3D también se toca (el punto solo es chico de cerca)
    if (raizLod?.visible) {
      for (const h of rc.intersectObject(raizLod, true)) {
        let vis = true; for (let p = h.object; p && p !== raizLod; p = p.parent) vis &&= p.visible;   // el raycast no mira .visible: los slots
        if (!vis) continue;                                                                            // del pool apagados siguen ahí
        let o = h.object; while (o && !o.userData.item) o = o.parent;
        const v = o && vivas.find(w => w.items.includes(o.userData.item));
        if (v) return { item: o.userData.item, capa: v.capa, punto: h.point };
      }
    }
    const hits = rc.intersectObjects(pickables.filter(o => o.visible), false).filter(h => {
      const i = h.object.userData.v.items[h.index ?? h.instanceId];
      return i && !(i.anio > 0 && i.anio > U.uAnio.value);
    });
    if (!hits.length) return null;
    hits.sort((a, b) => (a.distanceToRay ?? 0) - (b.distanceToRay ?? 0) || a.distance - b.distance);
    const h = hits[0], v = h.object.userData.v;
    return { item: v.items[h.index ?? h.instanceId], capa: v.capa, punto: h.point };
  }
  let abajo = null;
  const onDown = e => { abajo = [e.clientX, e.clientY]; };
  const onUp = e => {
    if (!abajo || Math.hypot(e.clientX - abajo[0], e.clientY - abajo[1]) > 5 || modoAct !== 'mapa') return;
    const r = canvas.getBoundingClientRect();
    rc.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camara);
    const sel = elegir(rc.ray.clone());
    onElegir(sel ? sel.item : null, sel ? sel.capa : null);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);

  // ---------- cámara ----------
  let vuelo = null;
  function volarA(items, minimo = 0.05) {
    const caja = new THREE.Box3();
    for (const i of items) if (Number.isFinite(i.lat)) { const [x, z] = xz(i.lon, i.lat); caja.expandByPoint(new THREE.Vector3(x, alt(i.lon, i.lat), z)); }
    if (caja.isEmpty()) return;
    const c = caja.getCenter(new THREE.Vector3()), t = Math.max(minimo, caja.getSize(new THREE.Vector3()).length());   // un solo punto: entra a ~5 km
    vuelo = { t: 0, de: [camara.position.clone(), controles.target.clone()], a: [c.clone().add(new THREE.Vector3(0, t * 0.9, t * 0.75)), c] };
  }

  // ---------- modos ----------
  let modoAct = 'mapa';
  const holoCam = new THREE.PerspectiveCamera(32, 1, 0.1, 400);
  function modo(m) {
    modoAct = m;
    escena.background.set(m === 'holo' ? '#000' : fondo);
    escena.fog = m === 'holo' ? null : niebla;
    grilla.visible = piso.visible = m !== 'holo' && (!tes || tesFallo) && !oscuro;
    ciu?.setVisible(m !== 'holo');
    if (m !== 'mapa') cerrarGoogle();   // Google 3D solo a pedido en modo mapa: nunca en show ni en el holograma
    if (m !== 'holo') mundo.rotation.y = 0;
    controles.autoRotate = m === 'show'; controles.autoRotateSpeed = 0.35;   // show: el host vuela de pata en pata
  }
  // Pirámide Pepper's ghost: abajo, derecha, arriba, izquierda; cada imagen con su "arriba" hacia afuera.
  // La reflexión a 45° invierte el vertical: holoEspejo=false si en tu acrílico se ve espejado.
  function renderHolo(W, H) {
    const s = Math.floor(Math.min(W, H) / 3), cx = W / 2, cy = H / 2;
    const vistas = [[cx - s / 2, cy - 1.5 * s, 0], [cx + s / 2, cy - s / 2, 1], [cx - s / 2, cy + s / 2, 2], [cx - 1.5 * s, cy - s / 2, 3]];
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, W, H); renderer.setScissor(0, 0, W, H);
    renderer.setClearColor(0x000000, 1); renderer.clear();
    const R = 34, t = new THREE.Vector3(0, 0, -2), flip = new THREE.Matrix4().makeScale(1, holoEspejo ? -1 : 1, 1);
    U.uEscala.value = s * renderer.getPixelRatio() * 2;
    for (const [x, y, k] of vistas) {
      const a = k * Math.PI / 2;
      holoCam.position.set(t.x + Math.sin(a) * R, 20, t.z + Math.cos(a) * R);
      holoCam.up.set(0, 1, 0); holoCam.lookAt(t);
      holoCam.rotateZ(-k * Math.PI / 2 + (holoEspejo ? 0 : Math.PI));
      holoCam.aspect = 1; holoCam.updateProjectionMatrix();
      holoCam.projectionMatrix.premultiply(flip);
      renderer.setViewport(x, y, s, s); renderer.setScissor(x, y, s, s);
      renderer.render(escena, holoCam);
    }
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);   // si no, al volver a Mapa la escena se dibuja en el cuadradito de la última vista
  }

  // ---------- VR (WebXR, Quest): maqueta sobre una mesa ----------
  let vrBoton = null;
  const controladores = [];
  let etiqueta = null;
  if (vr) {
    vrBoton = VRButton.createButton(renderer);
    const ES = { 'VR NOT SUPPORTED': 'VR no disponible', 'ENTER VR': 'Entrar en VR', 'EXIT VR': 'Salir de VR', 'VR NOT ALLOWED': 'VR bloqueado' };
    const tr = () => { const t = ES[vrBoton.textContent]; if (t) vrBoton.textContent = t; };
    new MutationObserver(tr).observe(vrBoton, { childList: true, characterData: true, subtree: true }); tr();
    for (const k of [0, 1]) {
      const ctl = renderer.xr.getController(k);
      ctl.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -3)]),
        new THREE.LineBasicMaterial({ color: '#5ee7ff' })));
      ctl.addEventListener('select', () => {
        rc.setFromXRController(ctl);
        const sel = elegir(rc.ray.clone());
        if (etiqueta) { mundo.remove(etiqueta); etiqueta.material.map.dispose(); etiqueta.material.dispose(); etiqueta = null; }
        onElegir(sel ? sel.item : null, sel ? sel.capa : null);
        if (!sel) return;
        etiqueta = cartel(String(sel.item.titulo || sel.capa.nombre || ''), sel.capa.nombre || '', sel.capa.color || '#5ee7ff');
        etiqueta.position.copy(mundo.worldToLocal(sel.punto.clone())).add(new THREE.Vector3(0, 1.4, 0));
        mundo.add(etiqueta);
      });
      escena.add(ctl); controladores.push(ctl);
    }
    renderer.xr.addEventListener('sessionstart', () => { mundo.scale.setScalar(0.025); mundo.position.set(0, 0.8, -0.75); });
    renderer.xr.addEventListener('sessionend', () => { mundo.scale.setScalar(1); mundo.position.set(0, 0, 0); });
  }
  function cartel(texto, sub, color) {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(2,10,18,.85)'; g.fillRect(0, 0, 1024, 256);
    g.strokeStyle = color; g.lineWidth = 4; g.strokeRect(2, 2, 1020, 252);
    g.fillStyle = '#e8fbff'; g.font = '600 64px sans-serif'; g.fillText(texto.slice(0, 26), 32, 100);
    g.fillStyle = color; g.font = '40px sans-serif'; g.fillText(sub.slice(0, 44), 32, 180);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false }));
    sp.scale.set(4, 1, 1); sp.renderOrder = 10;
    return sp;
  }

  // ---------- etiquetas: datos propios sobre lo que está cerca del centro de la vista ----------
  // Radio alrededor del blanco que crece con la distancia de la cámara (desde una ciudad se ven los aeródromos de alrededor);
  // a más de `corte` (vista país) nada. El motor de etiquetas proyecta, desamontona y corta en `tope`.
  function ponerEtiquetas() {
    const t = controles.target, dist = camara.position.distanceTo(t), out = [];
    if (modoAct === 'holo' || dist > (etiquetas?.corte ?? 2.5)) return eti.poner([]);   // vista país: sin carteles
    const lejos = Math.max(etiquetas?.maxDist ?? 0.3, dist * 1.5) ** 2;
    for (const v of vivas) {
      if (v.capa.visible === false || v.capa.tipo === 'avion' || v.capa.tipo === 'linea') continue;
      for (const i of v.items) {
        if (i.anio > 0 && i.anio > U.uAnio.value) continue;
        const [x, z] = xz(i.lon, i.lat), d2 = (x - t.x) ** 2 + (z - t.z) ** 2;
        if (d2 < lejos) out.push({ d2, x, y: alt(i.lon, i.lat) + 0.0002, z, titulo: String(i.titulo || v.capa.nombre || ''), lineas: lineasDe(i, v.capa).slice(0, 3) });
      }
    }
    out.sort((a, b) => a.d2 - b.d2);
    eti.poner(out.slice(0, 300));   // candidatas; el declutter elige
  }

  // ---------- Google Photorealistic 3D Tiles: a pedido, un sitio por vez ----------
  // Adentro de la vista de Google no va la base de otro proveedor (términos de Google Maps Platform): se esconden las teselas
  // y los modelos propios; quedan los puntos y las etiquetas (datos nuestros encima, que es lo que permite Google).
  function verBase(si) { tes?.setVisible?.(si); const r = mundo.getObjectByName('lod-modelos'); if (r) r.visible = si; }
  async function abrirGoogle(lon, lat) {
    if (!google?.clave || modoAct !== 'mapa') return false;
    cerrarGoogle();
    const pido = ++g3dPide;
    const clave = await google.clave().catch(() => null);
    if (!clave) { onAviso('google', 'sin clave de Google Maps en el servidor'); return false; }
    const { abrirGoogle3D } = await import('./google3d.js');
    if (pido !== g3dPide) return false;   // otro pedido o un cierre llegó mientras se bajaba el módulo
    g3d = abrirGoogle3D(mundo, camara, renderer, { clave, lat, lon, alturaSuelo: alt(lon, lat),
      onError: (c, m) => { onAviso('google', `Google 3D no cargó (${c}): ${m}`); cerrarGoogle(); },
      onAtribucion: t => onAviso('google-atribucion', t) });
    verBase(false);
    volarA([{ lon, lat }], 0.012);   // ~1,3 km: el sitio entero
    return true;
  }
  function cerrarGoogle() {
    g3dPide++;
    if (!g3d) return;
    g3d.cerrar(); g3d = null; verBase(true);
    onAviso('google-atribucion', '');
  }

  // ---------- ciclo ----------
  const medir = () => {
    const w = Math.max(host.clientWidth, 200), h = Math.max(host.clientHeight, 200);
    renderer.setSize(w, h, false); camara.aspect = w / h; camara.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(medir); ro.observe(host); medir();
  const reloj = new THREE.Clock();
  // WASD (y flechas) mueven por el mapa, como caminar: W adelante hacia donde mira la cámara; Shift = más rápido.
  // Se ignoran mientras se escribe en un campo. La velocidad escala con la distancia: igual de cómodo en el país que en la calle.
  const teclas = new Set();
  const MOV = { KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
  const escribiendo = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
  const teclaAbajo = (e) => { if (MOV[e.code] && !escribiendo(e) && !e.ctrlKey && !e.metaKey && !e.altKey) { teclas.add(e.code); if (e.code.startsWith('Arrow')) e.preventDefault(); } if (e.key === 'Shift') teclas.add('Shift'); };
  const teclaArriba = (e) => { teclas.delete(e.code); if (e.key === 'Shift') teclas.delete('Shift'); };
  const soltar = () => teclas.clear();
  addEventListener('keydown', teclaAbajo); addEventListener('keyup', teclaArriba); addEventListener('blur', soltar);
  const adelante = new THREE.Vector3(), costado = new THREE.Vector3(), paso = new THREE.Vector3();
  function moverConTeclas(dt) {
    let f = 0, c = 0;
    for (const k of teclas) if (MOV[k]) { c += MOV[k][0]; f += MOV[k][1]; }
    if (!f && !c) return;
    camara.getWorldDirection(adelante); adelante.y = 0;
    if (adelante.lengthSq() < 1e-8) adelante.set(0, 0, -1);   // mirando derecho abajo: adelante = norte
    adelante.normalize(); costado.crossVectors(adelante, camara.up).normalize();
    const v = camara.position.distanceTo(controles.target) * (teclas.has('Shift') ? 2.4 : 0.8) * dt;
    paso.copy(adelante).multiplyScalar(f).addScaledVector(costado, c).normalize().multiplyScalar(v);
    camara.position.add(paso); controles.target.add(paso);
  }
  renderer.setAnimationLoop(() => {
    const dt = Math.min(reloj.getDelta(), 0.1);
    if (vuelo) {
      vuelo.t = Math.min(1, vuelo.t + dt / 1.3);
      const k = 1 - Math.pow(1 - vuelo.t, 3);
      camara.position.lerpVectors(vuelo.de[0], vuelo.a[0], k);
      controles.target.lerpVectors(vuelo.de[1], vuelo.a[1], k);
      if (vuelo.t >= 1) vuelo = null;
    }
    if (!vuelo && modoAct === 'mapa' && !renderer.xr.isPresenting) moverConTeclas(dt);
    const dist = camara.position.distanceTo(controles.target);
    tes?.actualizar(camara, controles.target);
    lod?.actualizar(dt);
    g3d?.actualizar();
    if (modoAct !== 'holo') ciu?.actualizar(camara, controles.target);
    if (eti) { eti.t = (eti.t || 0) + dt; if (eti.t > 0.5) { eti.t = 0; ponerEtiquetas(); } eti.actualizar(); }
    if (av) { av.setExag(Math.min(20, Math.max(1, dist * 1.2))); av.actualizar(dt); }   // cerca del piso, la altura real
    if (modoAct === 'holo' && !renderer.xr.isPresenting) {
      mundo.rotation.y += dt * 0.12;
      renderHolo(canvas.clientWidth, canvas.clientHeight);
      return;
    }
    controles.update();
    // la cámara no atraviesa el relieve: el blanco se apoya en el terreno y la cámara queda por encima (con piso propio
    // más alto que el near 0.0005, si no el plano de corte rebana la ladera y parece que la atraviesa igual)
    if (conRelieve && !tesFallo && !vuelo && !renderer.xr.isPresenting) {
      const t = controles.target, d = camara.position.distanceTo(t);
      const dy = (alt(...lonLat(t)) - t.y) * 0.25;
      t.y += dy; camara.position.y += dy;
      const piso = alt(...lonLat(camara.position)) + Math.max(0.0015, d * 0.05);
      if (camara.position.y < piso) camara.position.y = piso;
    }
    U.uEscala.value = canvas.clientHeight * renderer.getPixelRatio() * (renderer.xr.isPresenting ? 0.5 : 1);
    renderer.render(escena, camara);
  });

  return {
    actualizar,
    visible(id, si) {
      for (const v of vivas) if (v.capa.id === id) { v.capa.visible = si; v.objs.forEach(o => { o.visible = si; }); }
      if (capaAviones?.id === id) { capaAviones.visible = si; av.setAviones(si ? capaAviones.items.filter(i => Number.isFinite(i.lat)) : [], Date.now() / 1000); }
      recalcModelos();
    },
    atribucion: [tes?.atribucion, ciudad && '© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap', 'Natural Earth'].filter(Boolean),
    google3d: abrirGoogle, cerrarGoogle, get googleAbierto() { return !!g3d; },
    anio(a) { U.uAnio.value = a; },
    modo,
    volarA,
    vrBoton,
    canvas,
    cerrar() {   // libera la GPU: el host lo llama al cambiar de pestaña o de vista
      renderer.setAnimationLoop(null);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerup', onUp);
      controles.dispose(); removeEventListener("keydown", teclaAbajo); removeEventListener("keyup", teclaArriba); removeEventListener("blur", soltar);
      limpiar();
      cerrado = true; ciu?.dispose();
      cerrarGoogle(); tes?.dispose(); lod?.dispose(); av?.dispose(); eti?.dispose();
      lg.dispose(); lineas.material.dispose(); piso.geometry.dispose(); piso.material.dispose();
      grilla.geometry.dispose(); grilla.material.dispose();
      if (etiqueta) { etiqueta.material.map.dispose(); etiqueta.material.dispose(); }
      controladores.forEach(c => c.children.forEach(o => { o.geometry.dispose(); o.material.dispose(); }));
      renderer.dispose(); renderer.forceContextLoss();
      canvas.remove(); vrBoton?.remove();
    },
  };
}
