// LOOP 4D — capa de teselas sobre el piso del motor. Por defecto 'estilizado': relieve de AWS Terrain Tiles (terrarium)
// pintado por altura (maqueta, sin foto: no pide nada a Esri), con sombreado de las luces del motor y agua animada.
// Opciones: 'satelital' (Esri World Imagery + relieve, como el mapa 3D de A4D) o raster del IGN (Argenmap oscuro) plano.
// Solo dibuja: la red son los <img> de las teselas. Si fallan, avisa por onError una sola vez y no reintenta.
//
//   const t = crearTeselas(escena, camara, { fuente: 'estilizado'|'satelital'|'ign', relieve: true, onError: m => ..., onAlturas: () => ... });
//   // en cada frame:  t.actualizar(camara, controles.target);   // al cerrar: t.dispose();
//   // t.atribucion (mostrarla en pantalla);  t.alturaEn(lon, lat) → y del motor (0 si no hay altura cargada)
//
// Cada tesela (Web Mercator) es una malla de 33×33 vértices: x lineal en lon, z por lat real vía xz(),
// UV lineal en y Mercator, y = altura terrarium × exagDeZ(z) / 111000, con polleras contra rendijas.
// Foto: material Basic (ya trae su luz). Estilizado: Lambert con vertex colors (paleta hipsométrica) + flatShading.
import * as THREE from 'three';

// Mismas constantes que loop4d.js (se repiten para no hacer un import circular).
const LAT0 = -38, LON0 = -64, KX = Math.cos(LAT0 * Math.PI / 180), RAD = Math.PI / 180;
const xz = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0)];

const URL_IGN = 'https://wms.ign.gob.ar/geoserver/gwc/service/tms/1.0.0/argenmap_oscuro@EPSG%3A3857@png/{z}/{x}/{y}.png';
const URL_SAT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const URL_ALT = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
// rótulos sobre la foto (rutas, ciudades, límites): capas de referencia de Esri, transparentes, se pintan encima en un canvas
const URL_ROT = ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'];
// cono sur: lo que cae afuera no se pide (consola limpia) ni se dibuja
const LIM = { lonO: -90, lonE: -45, latS: -62, latN: -12 };
const GRID = 32, Y_PISO = -0.004, TOPE_CACHE = 150, PRIMERAS_N = 4;   // GRID=32 → 33×33 vértices
const ZH_MAX = 12, M_POR_UNIDAD = 111000, POLLERA = 0.02;             // pollera = 2 % del alto de la tesela
// estilizado: la pollera va del color del borde (no se estira una foto), así que puede ser honda y tapar la costura
// entre el anillo fino y el de fondo, que con la exageración ×12 difieren mucho en la cordillera
const POLLERA_EST = 0.25;
const RAD_X = 3, RAD_Y = 2;           // 7×5 = 35 teselas ≤ 40 alrededor del target
// paleta hipsométrica sobria (m → color): llanura verde-grisácea, meseta ocre, cordillera gris-violácea, nieve > ~4500 m
const PALETA = [[0, '#7f9479'], [300, '#93a07a'], [800, '#b3a273'], [1600, '#a68a6c'], [2800, '#857a8c'], [4300, '#a39cb0'], [4800, '#eef0f4']]
  .map(([m, c]) => [m, new THREE.Color(c)]);
const C_AGUA = new THREE.Color('#3b6f9e'), C_SIN = PALETA[0][1];   // C_SIN: tesela sin alturas (falló): llanura, no mar
const FONDO_DZ = 3;                  // anillo de fondo 3 zooms más grueso (8× de lado): con la cámara inclinada la foto llega al horizonte

// ---- matemática pura (se prueba en tools/prueba-teselas.html) ----
export const mate = {
  // tesela XYZ (y desde el norte) que contiene lon/lat, en zoom z
  tileDe(lon, lat, z) {
    const n = 2 ** z, s = Math.sin(lat * RAD);
    return [Math.floor((lon + 180) / 360 * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
  },
  // latitud del borde norte de la fila y (fraccionaria) del zoom z
  latDeY: (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD,
  lonDeX: (x, z) => x / 2 ** z * 360 - 180,
  // zoom para que una tesela mida ~1/3.5 del alto visible (≈ 256 px por tesela a 900 px de alto)
  zParaVista(dist, fovDeg, lat, maxZ) {
    const altoVista = 2 * dist * Math.tan(fovDeg * RAD / 2);
    const z = Math.round(Math.log2(360 * Math.cos(lat * RAD) * 3.5 / altoVista));
    return Math.max(2, Math.min(maxZ, z));
  },
  // TMS invierte y
  yTMS: (yXYZ, z) => 2 ** z - 1 - yXYZ,
  // exageración vertical: país (z≤6) ×12 para ver los Andes; calle (z≥13) ×1.5; lineal en el medio
  exagDeZ: z => z <= 6 ? 12 : z >= 13 ? 1.5 : 12 + (1.5 - 12) * (z - 6) / 7,
  // estilizado: maqueta, no foto; con 12× los Andes quedaban como agujas (2026-12-02)
  exagEstDeZ: z => z <= 6 ? 4 : z >= 13 ? 1 : 4 + (1 - 4) * (z - 6) / 7,
  // terrarium: metros = R*256 + G + B/256 − 32768
  decodificarTerrarium: (r, g, b) => r * 256 + g + b / 256 - 32768,
  // altura bilineal en una grilla w×w (metros); fx,fy en 0..1 del ancho de la tesela
  // color hipsométrico para h metros (0 = agua); escribe en out
  colorDe(h, out = new THREE.Color()) {
    if (h <= 0) return out.copy(C_AGUA);
    let i = 1; while (i < PALETA.length - 1 && h > PALETA[i][0]) i++;
    const [m0, c0] = PALETA[i - 1], [m1, c1] = PALETA[i];
    return out.copy(c0).lerp(c1, Math.min(1, Math.max(0, (h - m0) / (m1 - m0))));
  },
  muestra(h, w, fx, fy) {
    const px = Math.min(w - 1, Math.max(0, fx * (w - 1))), py = Math.min(w - 1, Math.max(0, fy * (w - 1)));
    const x0 = Math.min(w - 2, Math.floor(px)), y0 = Math.min(w - 2, Math.floor(py)), tx = px - x0, ty = py - y0;
    const a = h[y0 * w + x0], b = h[y0 * w + x0 + 1], c = h[(y0 + 1) * w + x0], d = h[(y0 + 1) * w + x0 + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  },
};

// metros en el punto (u,v) 0..1 de la tesela d; sin alturas → null
const metrosDe = (d, u, v) => d.alt ? mate.muestra(d.alt.h, d.alt.w, (d.x + u) / d.s - d.ax, (d.y + v) / d.s - d.ay) : null;
// y del motor para el punto (u,v) 0..1 de la tesela d; sin alturas → 0
// d.ez: el zoom que fija la exageración (el anillo de fondo usa la del anillo fino, así los dos relieves coinciden)
const yDe = (d, u, v) => d.alt ? metrosDe(d, u, v) / M_POR_UNIDAD * (d.est ? mate.exagEstDeZ : mate.exagDeZ)(d.ez ?? d.z) : 0;

// pintar: estilizado → atributos color (paleta por altura) y agua (1 en altura 0, para el brillo del shader)
function geometria(d, pintar = false) {
  const { z, x, y } = d, N = GRID, lon0 = mate.lonDeX(x, z), lon1 = mate.lonDeX(x + 1, z), pos = [], uv = [], idx = [], col = [], agua = [];
  const c = new THREE.Color();
  for (let j = 0; j <= N; j++) {
    const lat = mate.latDeY(y + j / N, z);
    for (let i = 0; i <= N; i++) {
      const [px, pz] = xz(lon0 + (lon1 - lon0) * i / N, lat);
      pos.push(px, yDe(d, i / N, j / N), pz); uv.push(i / N, 1 - j / N);
      if (pintar) {
        const m = metrosDe(d, i / N, j / N);
        // el agua la pinta el shader (umbral sobre 'agua' interpolado: costa nítida, sin escalones de la grilla)
        if (m === null || m === 0) c.copy(C_SIN); else mate.colorDe(m, c);
        col.push(c.r, c.g, c.b); agua.push(m === 0 ? 1 : 0);
      }
    }
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, e = c + 1;   // a=NO b=NE c=SO e=SE
    idx.push(a, c, b, b, c, e);
  }
  if (d.alt && !d.sinPollera) {   // polleras: el borde baja, así no se ven rendijas entre teselas vecinas (material DoubleSide)
    // el anillo de fondo va sin polleras: es todo del mismo zoom (no hay rendijas) y en su borde exterior se veían como franjas estiradas
    const anillo = [], n0 = pos.length / 3;
    for (let i = 0; i <= N; i++) anillo.push(i);
    for (let j = 1; j <= N; j++) anillo.push(j * (N + 1) + N);
    for (let i = N - 1; i >= 0; i--) anillo.push(N * (N + 1) + i);
    for (let j = N - 1; j > 0; j--) anillo.push(j * (N + 1));
    const baja = (mate.latDeY(y, z) - mate.latDeY(y + 1, z)) * (pintar ? POLLERA_EST : POLLERA), L = anillo.length;
    for (const v of anillo) {   // la pollera lleva el color del borde (no se ve como franja estirada)
      pos.push(pos[3 * v], pos[3 * v + 1] - baja, pos[3 * v + 2]); uv.push(uv[2 * v], uv[2 * v + 1]);
      if (pintar) { col.push(col[3 * v], col[3 * v + 1], col[3 * v + 2]); agua.push(agua[v]); }
    }
    for (let k = 0; k < L; k++) { const a = anillo[k], b = anillo[(k + 1) % L], a2 = n0 + k, b2 = n0 + (k + 1) % L; idx.push(a, b, a2, b, b2, a2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (pintar) {
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('agua', new THREE.Float32BufferAttribute(agua, 1));
  }
  g.setIndex(idx);
  if (pintar) g.computeVertexNormals();
  return g;
}

// tesela fuera del cono sur (o de la grilla)
function fuera(zz, x, y) {
  const n = 2 ** zz;
  return x < 0 || y < 0 || x >= n || y >= n || mate.lonDeX(x + 1, zz) < LIM.lonO || mate.lonDeX(x, zz) > LIM.lonE
    || mate.latDeY(y, zz) < LIM.latS || mate.latDeY(y + 1, zz) > LIM.latN;
}

export function crearTeselas(padre, camara, { fuente = 'estilizado', relieve: quiereRelieve = true, rotulos = true, url, maxZoom = 18, opacidad = 1, onError = () => {}, onAlturas = () => {} } = {}) {
  const ign = fuente === 'ign', estilo = fuente === 'estilizado' && !url;
  const relieve = estilo || (quiereRelieve && !ign);     // el IGN va plano, como antes; el estilizado siempre lleva alturas (lo pintan)
  const plantilla = url ?? (ign ? URL_IGN : URL_SAT);
  const conRot = rotulos && !ign && !url && !estilo;   // los rótulos de Esri van sobre la foto de Esri
  // reloj propio del agua (no depende del host): lo adelanta onBeforeRender de cada malla estilizada
  const uT = { value: 0 }, t0 = performance.now(), latir = () => { uT.value = (performance.now() - t0) / 1000; };
  const atribucion = estilo ? 'AWS Terrain Tiles (Mapzen)' : ign ? 'IGN — Argenmap' : 'Esri World Imagery' + (conRot ? ' + Reference (rutas y lugares)' : '') + (relieve ? ' · AWS Terrain Tiles (Mapzen)' : '');
  const grupo = new THREE.Group(); grupo.name = 'teselas'; grupo.position.y = relieve ? 0 : Y_PISO; padre.add(grupo);
  const cargador = new THREE.TextureLoader().setCrossOrigin('anonymous');
  const cache = new Map();     // clave → { tex, estado: 'carga'|'ok'|'fallo'|'fuera', uso }   (orden de inserción = LRU)
  const alturas = new Map();   // clave z/x/y (z ≤ 12) → { h: Float32Array|null, w, estado }
  const mallas = new Map();    // clave → Mesh visible (mesh.userData = datos de la tesela)
  const fondo = new Map();     // anillo grueso: 'ez:z/x/y' → Mesh; no se dibuja adentro de la caja del anillo fino (uCaja)
  const uCaja = { value: new THREE.Vector4(0, 0, 0, 0) };   // xmin, zmin, xmax, zmax del anillo fino, en coordenadas del grupo
  let sucio = true, firma = '', muerto = false, ok = 0, fallos = 0, avisado = false, z = 0, tick = 0, aviso = 0;

  const clave = (zz, x, y) => `${zz}/${x}/${y}`;

  // avisa al host (throttle 400 ms) que hay alturas nuevas para re-apoyar puntos y modelos
  function avisarAlturas() {
    if (aviso || muerto) return;
    aviso = setTimeout(() => { aviso = 0; if (!muerto) onAlturas(); }, 400);
  }

  // tesela de alturas que cubre (zz,x,y): la misma o su ancestro z12
  function datosAlt(zz, x, y) {
    const zh = Math.min(zz, ZH_MAX), s = 2 ** (zz - zh);
    return { zh, s, ax: Math.floor(x / s), ay: Math.floor(y / s) };
  }

  function pedirAlt(zh, ax, ay) {
    const k = clave(zh, ax, ay); let a = alturas.get(k);
    if (a) return a;
    a = { h: null, w: 0, estado: 'carga' }; alturas.set(k, a);
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (muerto) return;
      try {
        const w = img.width, c = document.createElement('canvas'); c.width = c.height = w;
        const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, w, w).data, h = new Float32Array(w * w);
        for (let i = 0; i < h.length; i++) { const m = mate.decodificarTerrarium(px[4 * i], px[4 * i + 1], px[4 * i + 2]); h[i] = m <= 0.5 ? 0 : m; }   // agua = 0
        a.h = h; a.w = w; a.estado = 'ok'; if (estilo) ok++;
      } catch { a.estado = 'fallo'; if (estilo) fallo(); }
      sucio = true; avisarAlturas();
    };
    img.onerror = () => { if (!muerto) { a.estado = 'fallo'; sucio = true; if (estilo) fallo(); } };   // sin altura la tesela queda plana
    img.src = URL_ALT.replace('{z}', zh).replace('{x}', ax).replace('{y}', ay);
    return a;
  }

  // en el estilizado las alturas son la única red: sus fallos avisan como los de la foto
  function fallo() {
    fallos++;
    if (!avisado && ok === 0 && fallos >= PRIMERAS_N) { avisado = true; onError(`no cargaron las primeras ${fallos} teselas (${atribucion}; ¿red bloqueada?)`); }
  }

  // rot: con rótulos (solo el anillo fino; en el fondo, 8× más grueso, saldrían letras gigantes). Clave aparte: 'r:' + z/x/y
  function pedir(zz, x, y, rot = false) {
    rot = rot && conRot;
    const k = (rot ? 'r:' : '') + clave(zz, x, y); let e = cache.get(k);
    if (e) { e.uso = ++tick; cache.delete(k); cache.set(k, e); return e; }
    e = { tex: null, estado: 'carga', uso: ++tick }; cache.set(k, e);
    if (fuera(zz, x, y)) { e.estado = 'fuera'; return e; }
    if (relieve) { const d = datosAlt(zz, x, y); pedirAlt(d.zh, d.ax, d.ay); }
    if (estilo) { e.estado = 'ok'; return e; }   // sin imagen: la malla espera solo las alturas
    const u = plantilla.replace('{z}', zz).replace('{x}', x).replace('{y}', ign ? mate.yTMS(y, zz) : y);
    cargador.load(u, tex => {
      if (muerto) { tex.dispose(); return; }
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      e.tex = tex; e.estado = 'ok'; ok++; sucio = true;
      if (rot) rotular(e, tex, zz, x, y);
    }, undefined, () => {
      if (muerto) return;
      e.estado = 'fallo'; sucio = true; fallo();     // marcada: no se reintenta
    });
    return e;
  }

  // pinta rutas y lugares encima de la foto en un canvas; si un rótulo falla, queda la foto sola (nunca bloquea)
  function rotular(e, foto, zz, x, y) {
    const capas = URL_ROT.map(t => new Promise(ok => {
      const img = new Image(); img.crossOrigin = 'anonymous';   // antes del src: si no, el canvas queda "sucio" y WebGL lo rechaza
      img.onload = () => ok(img); img.onerror = () => ok(null);
      img.src = t.replace('{z}', zz).replace('{x}', x).replace('{y}', y);
    }));
    Promise.all(capas).then(imgs => {
      if (muerto || e.tex !== foto || !imgs.some(Boolean)) return;
      const w = foto.image.width || 256, c = document.createElement('canvas'); c.width = c.height = w;
      const cx = c.getContext('2d'); cx.drawImage(foto.image, 0, 0, w, w);
      for (const i of imgs) if (i) cx.drawImage(i, 0, 0, w, w);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      e.tex = t;
      for (const m of mallas.values()) if (m.material.map === foto) { m.material.map = t; m.material.needsUpdate = true; }
      foto.dispose();
    });
  }

  function quitar(k, mapa = mallas) {
    const m = mapa.get(k); if (!m) return;
    grupo.remove(m); m.geometry.dispose(); m.material.dispose(); mapa.delete(k);
  }

  // material del fondo: descarta lo que cae adentro de la caja del anillo fino (ahí dibuja el fino, con más detalle)
  function matFondo(tex) {
    const m = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, depthWrite: true });
    m.onBeforeCompile = sh => {
      sh.uniforms.uCaja = uCaja;
      sh.vertexShader = 'varying vec2 vXZ;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvXZ = position.xz;');
      sh.fragmentShader = 'varying vec2 vXZ;\nuniform vec4 uCaja;\n' + sh.fragmentShader.replace('void main() {',
        'void main() {\n if (vXZ.x > uCaja.x && vXZ.x < uCaja.z && vXZ.y > uCaja.y && vXZ.y < uCaja.w) discard;');
    };
    m.customProgramCacheKey = () => 'loop4d-fondo';
    return m;
  }

  // material estilizado: Lambert (luces del motor) + vertex colors + flatShading (maqueta); el agua ondula con uT.
  // Fondo: además recorta la caja del anillo fino, como matFondo.
  function matEstilo(esFondo) {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    m.onBeforeCompile = sh => {
      sh.uniforms.uT = uT; sh.uniforms.uCaja = uCaja; sh.uniforms.uAgua = { value: C_AGUA };
      sh.vertexShader = 'attribute float agua;\nvarying float vAgua;\nvarying vec2 vXZ;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvAgua = agua; vXZ = position.xz;');
      sh.fragmentShader = 'uniform float uT;\nuniform vec4 uCaja;\nuniform vec3 uAgua;\nvarying float vAgua;\nvarying vec2 vXZ;\n' + sh.fragmentShader
        .replace('void main() {', 'void main() {\n' + (esFondo ? ' if (vXZ.x > uCaja.x && vXZ.x < uCaja.z && vXZ.y > uCaja.y && vXZ.y < uCaja.w) discard;' : ''))
        .replace('#include <color_fragment>', `#include <color_fragment>
  // cada onda se apaga cuando su período cae debajo de ~6 px (fwidth): de lejos no hace moiré, de cerca ondula
  float px = fwidth(vXZ.x) + fwidth(vXZ.y);
  float ola = sin(vXZ.x * 55.0 + uT * 1.1) * sin(vXZ.y * 41.0 - uT * 0.8) * clamp(1.0 - px * 55.0, 0.0, 1.0)
            + 0.5 * sin((vXZ.x + vXZ.y) * 170.0 + uT * 2.3) * clamp(1.0 - px * 170.0, 0.0, 1.0);
  float esAgua = smoothstep(0.45, 0.55, vAgua);
  diffuseColor.rgb = mix(diffuseColor.rgb, uAgua * (1.0 + 0.08 * ola) + vec3(0.015, 0.03, 0.045) * (0.6 + 0.4 * ola), esAgua);`);
    };
    m.customProgramCacheKey = () => esFondo ? 'loop4d-estilo-fondo' : 'loop4d-estilo';
    return m;
  }
  const malla = (g, mat) => { const m = new THREE.Mesh(g, mat); if (estilo) m.onBeforeRender = latir; return m; };

  // anillo grueso alrededor de (lon,lat): solo con relieve (es el modo de vista inclinada) y si hay zoom para bajar
  function actualizarFondo(lon, lat) {
    const zf = z - FONDO_DZ;
    if (!relieve || zf < 2) { for (const k of [...fondo.keys()]) quitar(k, fondo); return; }
    const n = 2 ** zf, [fx, fy] = mate.tileDe(lon, lat, zf), quiero = new Set();
    let pendientes = 0;
    for (let dy = -RAD_Y; dy <= RAD_Y; dy++) for (let dx = -RAD_X; dx <= RAD_X; dx++) {
      const x = fx + dx, y = fy + dy; if (x < 0 || y < 0 || x >= n || y >= n) continue;
      const k = `${z}:${zf}/${x}/${y}`, e = pedir(zf, x, y); quiero.add(k);
      if (e.estado === 'carga') { pendientes++; continue; }
      if (e.estado !== 'ok' || fondo.has(k)) continue;
      const d = { z: zf, ez: z, x, y, ...datosAlt(zf, x, y), alt: null, sinPollera: !estilo, est: estilo };   // estilizado: con pollera (del color del borde)
      const a = pedirAlt(d.zh, d.ax, d.ay);
      if (a.estado === 'carga') { pendientes++; continue; }
      if (a.estado === 'ok') d.alt = a;
      d.claveAlt = clave(d.zh, d.ax, d.ay);
      const m = malla(geometria(d, estilo), estilo ? matEstilo(true) : matFondo(e.tex));
      m.userData = d; m.renderOrder = zf; m.frustumCulled = false; grupo.add(m); fondo.set(k, m);
    }
    if (!pendientes) for (const k of [...fondo.keys()]) if (!quiero.has(k)) quitar(k, fondo);
    return pendientes;
  }

  function purgar() {
    for (const [k, e] of cache) {
      if (cache.size <= TOPE_CACHE) break;
      if (mallas.has(k) || e.estado === 'carga' || (e.tex && [...fondo.values()].some(m => m.material.map === e.tex))) continue;
      e.tex?.dispose(); cache.delete(k);
    }
    if (alturas.size > 60) {   // las alturas que ninguna malla usa se sueltan (el ancestro z12 sirve a muchas)
      const en = new Set([...mallas.values(), ...fondo.values()].map(m => m.userData.claveAlt));
      for (const [k, a] of alturas) { if (alturas.size <= 60) break; if (!en.has(k) && a.estado !== 'carga') alturas.delete(k); }
    }
  }

  // y del motor en lon/lat con la malla dibujada más fina que lo cubre; 0 si no hay altura cargada
  function alturaEn(lon, lat) {
    let mejor = null;
    const s = Math.sin(lat * RAD);
    for (const m of [...mallas.values(), ...fondo.values()]) {   // el fondo cubre lo que está lejos (mismo exag que el fino)
      const d = m.userData; if (!d.alt || (mejor && mejor.z >= d.z)) continue;
      const n = 2 ** d.z, u = (lon + 180) / 360 * n - d.x, v = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - d.y;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) mejor = { z: d.z, d, u, v };
    }
    return mejor ? yDe(mejor.d, mejor.u, mejor.v) : 0;
  }

  function actualizar(cam = camara, target = new THREE.Vector3()) {
    if (muerto) return;
    const lon = target.x / KX + LON0, lat = LAT0 - target.z;
    z = mate.zParaVista(cam.position.distanceTo(target), cam.fov ?? 45, lat, maxZoom);
    const n = 2 ** z, [cx, cy] = mate.tileDe(lon, lat, z);
    const f = `${z}/${cx}/${cy}`;
    if (f === firma && !sucio) return;
    firma = f; sucio = false;

    const quiero = [];
    for (let dy = -RAD_Y; dy <= RAD_Y; dy++) for (let dx = -RAD_X; dx <= RAD_X; dx++) {
      const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= n || y >= n) continue;
      quiero.push([x, y, pedir(z, x, y, true)]);
    }
    let pendientes = 0, nuevas = false;
    for (const [x, y, e] of quiero) {
      if (e.estado === 'carga') { pendientes++; continue; }
      const k = clave(z, x, y);
      if (e.estado !== 'ok' || mallas.has(k)) continue;   // mallas usa z/x/y; la textura (con o sin rótulos) la da pedir()
      const d = { z, x, y, ...datosAlt(z, x, y), alt: null, est: estilo };
      if (relieve) {
        const a = pedirAlt(d.zh, d.ax, d.ay);
        if (a.estado === 'carga') { pendientes++; continue; }
        if (a.estado === 'ok') d.alt = a;
      }
      d.claveAlt = clave(d.zh, d.ax, d.ay);
      const m = malla(geometria(d, estilo), estilo ? matEstilo(false) : new THREE.MeshBasicMaterial({ map: e.tex, side: THREE.DoubleSide, transparent: opacidad < 1, opacity: opacidad, depthWrite: relieve && opacidad >= 1 }));
      m.userData = d; nuevas ||= !!d.alt;
      m.renderOrder = z;                       // el zoom más fino pisa al grueso sin z-fighting
      m.frustumCulled = false; grupo.add(m); mallas.set(k, m);
    }
    // Hasta que no termine de cargar el zoom nuevo se dejan las teselas viejas (no hay huecos ni parpadeo).
    if (!pendientes) {
      const vivas = new Set(quiero.map(([x, y]) => clave(z, x, y)));
      for (const k of [...mallas.keys()]) if (!vivas.has(k)) quitar(k);
      // caja del anillo fino ya completo: el fondo se recorta ahí (mientras carga queda la caja anterior: sin huecos nuevos)
      // recortada al cono sur: las teselas 'fuera' no se dibujan, y sin esto el fondo quedaba con un hueco (rectángulo azul)
      const [lx0, ly0] = mate.tileDe(LIM.lonO, LIM.latN, z), [lx1, ly1] = mate.tileDe(LIM.lonE, LIM.latS, z);
      const x0 = Math.max(0, cx - RAD_X, lx0), x1 = Math.min(n, cx + RAD_X + 1, lx1 + 1), y0 = Math.max(0, cy - RAD_Y, ly0), y1 = Math.min(n, cy + RAD_Y + 1, ly1 + 1);
      if (x0 >= x1 || y0 >= y1) uCaja.value.set(0, 0, 0, 0);
      else {
        const [ax, az] = xz(mate.lonDeX(x0, z), mate.latDeY(y0, z)), [bx, bz] = xz(mate.lonDeX(x1, z), mate.latDeY(y1, z));
        uCaja.value.set(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz));
      }
    }
    if (actualizarFondo(lon, lat)) sucio = true;   // el fondo también espera sus teselas
    if (nuevas) avisarAlturas();
    purgar();
  }

  function dispose() {
    muerto = true; clearTimeout(aviso);
    for (const k of [...mallas.keys()]) quitar(k);
    for (const k of [...fondo.keys()]) quitar(k, fondo);
    for (const e of cache.values()) e.tex?.dispose();
    cache.clear(); alturas.clear(); padre.remove(grupo);
  }

  // setVisible(false): el host las esconde (p. ej. adentro de la vista de Google 3D, que no se mezcla con otra base)
  return { actualizar, dispose, alturaEn, atribucion, setVisible: (si) => { grupo.visible = si; }, estado: () => ({ z, mallas: mallas.size, fondo: fondo.size, cache: cache.size, ok, fallos, alturas: [...alturas.values()].filter(a => a.estado === 'ok').length }) };
}
