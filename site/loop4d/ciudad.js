// LOOP 4D — calles, edificios y ciudades sobre el relieve, con teselas VECTORIALES de OpenFreeMap (esquema OpenMapTiles,
// datos © OpenStreetMap contributors). OSM va SOLO como fondo cartográfico: los datos de negocio siguen siendo oficiales.
// Lo carga loop4d.js con import() dinámico cuando montar() recibe `ciudad` (apagado por defecto: la copia de Cloudera no tiene red).
//
//   const c = crearCiudad(mundo, camara, { alturaEn: (lon, lat) => y, alto: () => px, onError: m => ... });
//   // en cada frame: c.actualizar(camara, controles.target);   c.setVisible(si);   al cerrar: c.dispose();
//
// Por zoom de la vista (el mismo de teselas.js): país/provincia → nombres de ciudades y pueblos (capa place, por jerarquía, sin
// amontonarse); z ≥ 8 → rutas y calles como cintas por clase; z14 → edificios extruidos con render_height. Una malla de calles
// y una de edificios por tesela; las alturas del suelo se re-sondean solas (llegan tarde y la exageración cambia con el zoom).
// El decodificador MVT es propio (protobuf mínimo): sin bundler, sin CDN.
import * as THREE from 'three';
import { mate } from './teselas.js';

const LAT0 = -38, LON0 = -64, KX = Math.cos(LAT0 * Math.PI / 180);   // las de loop4d.js (sin import circular)
const xz = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0)];
const TILEJSON = 'https://tiles.openfreemap.org/planet';   // la URL de las .pbf trae la fecha del build: se lee del TileJSON
export const ATRIBUCION = '© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap';   // la del TileJSON (OpenMapTiles es CC-BY)
const LIM = { lonO: -90, lonE: -45, latS: -62, latN: -12 };   // cono sur, como teselas.js
const Z_MAX = 14, Z_CALLES = 8, Z_EDIF = 14;
const EN_VUELO = 6, TOPE_LRU = 30, TOPE_EDIF = 5000, TOPE_ROT = 32, PRIMERAS_N = 4, G = 32;   // G: celdas de la grilla de suelo (= teselas.js)
const M = 1 / 111000;   // metros → unidades del motor
// clase → [ancho en px de la tesela, color, orden (más alto = más arriba), zoom mínimo]
const CLASES = {
  motorway: [4.2, '#e8b45a', 6, 0], trunk: [3.6, '#eec46f', 5, 0], primary: [3, '#f2d892', 4, 0], secondary: [2.5, '#f1e6c2', 3, 9],
  tertiary: [2, '#ece6d6', 2, 11], minor: [1.4, '#e3dfd5', 1, 12], busway: [1.4, '#e3dfd5', 1, 12], service: [0.9, '#d3cfc5', 0, 14],
  track: [0.8, '#d2c4a4', 0, 13],   // de tierra: sin estas, las calles de los barrios periféricos se ven cortadas

};
// place: clase → [peso para ordenar (menos = más importante), px, negrita, color, zoom mínimo]
const LUGARES = {
  city: [0, 13, '600', '#ffffff', 0], town: [100, 12, '600', '#eef3f8', 0], village: [200, 11, '', '#e2e9f1', 9],
  suburb: [300, 11, 'italic 600', '#dbe5ef', 12], quarter: [320, 10.5, 'italic', '#d2ddea', 13], neighbourhood: [340, 10.5, 'italic', '#d2ddea', 13],
};   // chicos y algo transparentes (OPAC_ROT): el fondo no compite con los datos
const OPAC_ROT = 0.78;
// paleta oscura (opción oscuro del motor): calles en grises sobre negro, las principales más claras; edificios grafito
const OSCURO = { motorway: '#9aa0a8', trunk: '#8c929a', primary: '#767c85', secondary: '#5d636b', tertiary: '#4a4f56', minor: '#383c42',
  busway: '#383c42', service: '#2b2e33', track: '#2b2e33' };

// ---------------- decodificador MVT (Mapbox Vector Tile 2.x sobre protobuf) ----------------
const td = new TextDecoder();
function lector(b, p, fin) {
  const r = {
    p, fin,
    // con límites: una tesela corrupta (largo de 2^42, varint sin fin) tira en vez de colgar la pestaña
    varint() { let v = 0, m = 1, c, i = 0; do { if (r.p >= r.fin || ++i > 10) throw new Error('MVT: varint'); c = b[r.p++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return v; },   // sin <<: pasa los 32 bits
    sub() { const n = r.varint(), s = r.p; if (n > r.fin - s) throw new Error('MVT: largo'); r.p += n; return [s, r.p]; },
    saltar(t) { if (t === 0) r.varint(); else if (t === 1) r.p += 8; else if (t === 2) r.p += r.varint(); else if (t === 5) r.p += 4; else throw new Error('MVT: tipo ' + t); },
  };
  return r;
}
const zigzag = n => n % 2 ? -(n + 1) / 2 : n / 2;
function valor(b, s, e, dv) {
  const r = lector(b, s, e); let v = null;
  while (r.p < e) {
    const k = r.varint(), f = k >> 3;
    if (f === 1) { const [a, z] = r.sub(); v = td.decode(b.subarray(a, z)); }
    else if (f === 2) { v = dv.getFloat32(r.p, true); r.p += 4; }
    else if (f === 3) { v = dv.getFloat64(r.p, true); r.p += 8; }
    else if (f === 4) { v = r.varint(); if (v >= 2 ** 63) v -= 2 ** 64; }   // int64 negativo (aproximado: alcanza para alturas y rangos)
    else if (f === 5) v = r.varint();
    else if (f === 6) v = zigzag(r.varint());
    else if (f === 7) v = !!r.varint();
    else r.saltar(k & 7);
  }
  return v;
}
// geometría → [[x,y,x,y,…], …] en coordenadas de la tesela (0..extent); los anillos quedan abiertos (ClosePath implícito)
function geom(b, s, e) {
  const r = lector(b, s, e), out = []; let x = 0, y = 0, act = null;
  while (r.p < e) {
    const c = r.varint(), cmd = c & 7, n = Math.floor(c / 8);
    if (cmd === 7) continue;
    for (let i = 0; i < n; i++) {
      x += zigzag(r.varint()); y += zigzag(r.varint());
      if (cmd === 1) { act = [x, y]; out.push(act); } else act?.push(x, y);
    }
  }
  return out;
}
// → { capa: { extent, rasgos: [{ tipo: 1 punto|2 línea|3 polígono, props, geom }] } } solo de las capas pedidas
export function decodificarMVT(buf, quiero = null) {
  const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), r = lector(b, 0, b.length), out = {};
  while (r.p < r.fin) {
    const k = r.varint();
    if (k >> 3 !== 3 || (k & 7) !== 2) { r.saltar(k & 7); continue; }
    const [s, e] = r.sub(), L = lector(b, s, e);
    let nombre = '', extent = 4096; const claves = [], vals = [], rasgos = [];
    while (L.p < e) {   // primero los rangos crudos: las capas que no se piden no se decodifican
      const q = L.varint(), f = q >> 3;
      if (f === 1) { const [a, z] = L.sub(); nombre = td.decode(b.subarray(a, z)); }
      else if (f === 2) rasgos.push(L.sub());
      else if (f === 3) { const [a, z] = L.sub(); claves.push(td.decode(b.subarray(a, z))); }
      else if (f === 4) vals.push(L.sub());
      else if (f === 5) extent = L.varint();
      else L.saltar(q & 7);
    }
    if (quiero && !quiero.includes(nombre)) continue;
    const valores = vals.map(([a, z]) => valor(b, a, z, dv));
    out[nombre] = { extent, rasgos: rasgos.map(([a, z]) => {
      const F = lector(b, a, z), props = {}; let tipo = 0, g = [];
      while (F.p < z) {
        const q = F.varint(), f = q >> 3;
        if (f === 2) { const [c, d] = F.sub(), T = lector(b, c, d); while (T.p < d) { const ki = T.varint(), vi = T.varint(); props[claves[ki]] = valores[vi]; } }
        else if (f === 3) tipo = F.varint();
        else if (f === 4) { const [c, d] = F.sub(); g = geom(b, c, d); }
        else F.saltar(q & 7);
      }
      return { tipo, props, geom: g };
    }) };
  }
  return out;
}
// área con signo (fórmula del agrimensor, coords de tesela): MVT 2 → exterior > 0, agujero < 0
export const area = a => { let s = 0; for (let i = 0, n = a.length; i < n; i += 2) { const j = (i + 2) % n; s += a[i] * a[j + 1] - a[j] * a[i + 1]; } return s / 2; };
export function poligonos(anillos) {
  const out = []; let signo = 0;
  for (const a of anillos) {
    const s = Math.sign(area(a)); if (!s || a.length < 6) continue;
    if (!signo) signo = s;   // tolera teselas v1 (orientación al revés): manda el primer anillo
    if (s === signo) out.push([a]); else out.at(-1)?.push(a);
  }
  return out;
}
// altura del suelo en (u,v) 0..1 con la misma triangulación que la malla de teselas.js (diagonal NE–SO), así no se hunde ni flota
export function sueloEn(g, n, u, v) {
  const px = Math.min(n, Math.max(0, u * n)), py = Math.min(n, Math.max(0, v * n));
  const i = Math.min(n - 1, Math.floor(px)), j = Math.min(n - 1, Math.floor(py)), tx = px - i, ty = py - j, w = n + 1;
  const a = g[j * w + i], b = g[j * w + i + 1], c = g[(j + 1) * w + i], e = g[(j + 1) * w + i + 1];
  return tx + ty <= 1 ? a + (b - a) * tx + (c - a) * ty : e + (c - e) * (1 - tx) + (b - e) * (1 - ty);
}

// ---------------- rótulos ----------------
let medidor = null;
function rotuloCanvas(txt, px, peso, color) {
  const K = 2, fuente = `${peso} ${px * K}px system-ui, sans-serif`, g0 = (medidor ||= document.createElement('canvas').getContext('2d'));
  g0.font = fuente;
  const w = Math.ceil(g0.measureText(txt).width / K) + 8, h = px + 8;
  const c = Object.assign(document.createElement('canvas'), { width: w * K, height: h * K }), g = c.getContext('2d');
  g.font = fuente; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  g.lineWidth = 3.5 * K; g.strokeStyle = 'rgba(8,22,36,.85)'; g.strokeText(txt, w * K / 2, h * K / 2);
  g.fillStyle = color; g.fillText(txt, w * K / 2, h * K / 2);
  return [c, w, h];
}

export const vivas = new Set();   // instancias (el banco de prueba lee estado() sin tocar loop4d.js)

export function crearCiudad(padre, camara, { alturaEn = () => 0, alto = null, onError = () => {}, url = TILEJSON, oscuro = false } = {}) {
  const grupo = new THREE.Group(); grupo.name = 'ciudad'; padre.add(grupo);
  const matCalle = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const matEdif = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const teselas = new Map();   // 'z/x/y' → { z, x, y, estado: 'cola'|'carga'|'datos'|'lista'|'fallo', buf, ctrl, mallas, rotulos, grilla }
  const lru = new Map();       // 'z/x/y' → ArrayBuffer (orden de inserción = LRU); se re-decodifica al volver
  let plantilla = null, muerto = false, ok = 0, fallos = 0, avisado = false, enVuelo = 0, zv = 0, zvis = 0, rr = 0, cuadro = 0, rotulos = [], rotSucio = false;
  const ctrlTJ = new AbortController();
  fetch(url, { signal: ctrlTJ.signal }).then(r => r.ok ? r.json() : Promise.reject(new Error('TileJSON HTTP ' + r.status)))
    .then(j => { if (!j.tiles?.[0]) throw new Error('TileJSON sin tiles'); plantilla = j.tiles[0]; })
    .catch(e => { if (!muerto) { avisado = true; onError(`no cargó OpenFreeMap (${e.message}; ¿red bloqueada?)`); } });

  const clave = (z, x, y) => `${z}/${x}/${y}`;
  const fuera = (z, x, y) => { const n = 2 ** z; return x < 0 || y < 0 || x >= n || y >= n || mate.lonDeX(x + 1, z) < LIM.lonO || mate.lonDeX(x, z) > LIM.lonE || mate.latDeY(y, z) < LIM.latS || mate.latDeY(y + 1, z) > LIM.latN; };

  function bajar(t) {
    const k = clave(t.z, t.x, t.y), b = lru.get(k);
    if (b) { lru.delete(k); lru.set(k, b); t.buf = b; t.estado = 'datos'; return; }
    t.estado = 'carga'; t.ctrl = new AbortController(); enVuelo++;
    fetch(plantilla.replace('{z}', t.z).replace('{x}', t.x).replace('{y}', t.y), { signal: t.ctrl.signal })
      .then(r => r.status === 204 || r.status === 404 ? new ArrayBuffer(0) : r.ok ? r.arrayBuffer() : Promise.reject(new Error('HTTP ' + r.status)))
      .then(buf => { if (muerto) return; ok++; t.buf = buf; t.estado = 'datos'; lru.set(k, buf); while (lru.size > TOPE_LRU) lru.delete(lru.keys().next().value); })
      .catch(e => {
        if (muerto || e.name === 'AbortError') return;
        t.estado = 'fallo'; fallos++;   // marcada: no se reintenta
        if (!avisado && ok === 0 && fallos >= PRIMERAS_N) { avisado = true; onError(`no cargaron las primeras ${fallos} teselas de OpenFreeMap (${e.message})`); }
      })
      .finally(() => { enVuelo--; t.ctrl = null; });
  }

  // grilla de alturas del suelo (n+1)² en la tesela: alturaEn recorre todas las mallas del relieve, así que no va por vértice.
  // n = 32 (la grilla de teselas.js) si el relieve está al mismo zoom; 64 si la vista está más cerca que z14 (el relieve es más fino:
  // con 32 las calles quedaban hasta ~9 m bajo el suelo en el microcentro; 64 = los píxeles del terrarium z12 en una tesela z14)
  const nDe = t => t.z >= Z_MAX && zvis > t.z ? 2 * G : G;
  function sondear(t, n = t.G) {
    const w = n + 1, g = new Float32Array(w * w), lon0 = mate.lonDeX(t.x, t.z), lon1 = mate.lonDeX(t.x + 1, t.z);
    for (let j = 0; j <= n; j++) { const lat = mate.latDeY(t.y + j / n, t.z); for (let i = 0; i <= n; i++) g[j * w + i] = alturaEn(lon0 + (lon1 - lon0) * i / n, lat); }
    return g;
  }
  // re-apoya mallas y rótulos de la tesela si el suelo cambió (llegaron alturas, cambió la exageración o el zoom del relieve)
  function reapoyar(t) {
    const n = nDe(t), g = sondear(t, n), v = t.grilla; let dif = n !== t.G ? 1 : 0;
    for (let i = 0; !dif && i < g.length; i++) dif = Math.max(dif, Math.abs(g[i] - v[i]));
    if (dif < 1e-7) return;
    t.grilla = g; t.G = n;
    for (const m of t.mallas) {
      const { gu, gv, off } = m.userData, p = m.geometry.attributes.position;
      for (let i = 0; i < off.length; i++) p.array[i * 3 + 1] = sueloEn(g, n, gu[i], gv[i]) + off[i];
      p.needsUpdate = true; m.geometry.computeBoundingSphere();
    }
    for (const r of t.rotulos) { r.y = sueloEn(g, n, r.u, r.v) + r.alza; r.sprite?.position.setY(r.y); }
  }

  function construir(t) {
    const { z, x, y } = t, capas = t.buf.byteLength ? decodificarMVT(t.buf, ['transportation', 'building', 'place']) : {};
    t.buf = null; t.mallas = []; t.rotulos = [];
    t.G = nDe(t); t.grilla = sondear(t);
    const lon0 = mate.lonDeX(x, z), lon1 = mate.lonDeX(x + 1, z), altoT = mate.latDeY(y, z) - mate.latDeY(y + 1, z), px = altoT / 256;
    const mundo = (u, v) => xz(lon0 + (lon1 - lon0) * u, mate.latDeY(y + v, z));
    const c = new THREE.Color();
    // --- calles: cintas por clase, densificadas a la grilla del suelo (siguen el relieve) ---
    const tr = capas.transportation;
    if (tr && z >= Z_CALLES) {
      const pos = [], col = [], gu = [], gv = [], off = [], idx = [], E = tr.extent;
      const rasgos = tr.rasgos.filter(f => f.tipo === 2 && CLASES[f.props.class] && z >= CLASES[f.props.class][3] && f.props.brunnel !== 'tunnel' && !f.props.indoor)
        .sort((a, b) => CLASES[a.props.class][2] - CLASES[b.props.class][2]);
      for (const f of rasgos) {
        const [ancho, color, orden] = CLASES[f.props.class], w = ancho * px / 2;
        const alza = px * (0.12 + 0.03 * orden) + 2 * M + (f.props.brunnel === 'bridge' ? 6 * M : 0);   // principales arriba; 2 m: lo que la grilla no ve
        c.set(oscuro ? OSCURO[f.props.class] : color);
        for (const l of f.geom) {
          const uv = [];
          for (let i = 0; i < l.length; i += 2) {
            const u = l[i] / E, v = l[i + 1] / E;
            if (uv.length) {   // densificar: un punto cada media celda de la grilla
              const pu = uv.at(-2), pv = uv.at(-1), n = Math.ceil(Math.hypot(u - pu, v - pv) * G * 2);   // paso 1/64 de tesela: alcanza para n = 64
              for (let k = 1; k < n; k++) uv.push(pu + (u - pu) * k / n, pv + (v - pv) * k / n);
            }
            uv.push(u, v);
          }
          const n = uv.length / 2; if (n < 2) continue;
          const P = []; for (let i = 0; i < n; i++) P.push(mundo(uv[2 * i], uv[2 * i + 1]));
          const base = pos.length / 3;
          for (let i = 0; i < n; i++) {
            const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
            let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
            let k = 1;   // inglete: el ancho se mantiene en las curvas (tope 2× en las cerradas)
            if (i > 0 && i < n - 1) {
              const s0 = [P[i][0] - a[0], P[i][1] - a[1]], l0 = Math.hypot(...s0) || 1;
              k = 1 / Math.max(0.5, (s0[0] * dx + s0[1] * dz) / l0);
            }
            const [X, Z] = P[i], u = uv[2 * i], v = uv[2 * i + 1], y0 = sueloEn(t.grilla, t.G, u, v) + alza;
            pos.push(X - dz * w * k, y0, Z + dx * w * k, X + dz * w * k, y0, Z - dx * w * k);
            col.push(c.r, c.g, c.b, c.r, c.g, c.b); gu.push(u, u); gv.push(v, v); off.push(alza, alza);
            if (i) { const q = base + 2 * i; idx.push(q - 2, q - 1, q, q - 1, q + 1, q); }
          }
        }
      }
      if (pos.length) t.mallas.push(malla(pos, col, gu, gv, off, idx, matCalle, 4));
    }
    // --- edificios (z14): extruidos con render_height, del más alto al más bajo hasta el tope ---
    const ed = capas.building;
    if (ed && z >= Z_EDIF) {
      const E = ed.extent, lista = [];
      for (const f of ed.rasgos) {
        if (f.tipo !== 3 || f.props.hide_3d) continue;
        for (const pol of poligonos(f.geom)) {
          const ext = pol[0]; let cu = 0, cv = 0; for (let i = 0; i < ext.length; i += 2) { cu += ext[i]; cv += ext[i + 1]; }
          cu /= ext.length / 2 * E; cv /= ext.length / 2 * E;
          if (cu < 0 || cu >= 1 || cv < 0 || cv >= 1) continue;   // el buffer de la tesela lo dibuja la vecina (sin duplicados)
          lista.push({ pol, cu, cv, h: Math.max(3, +f.props.render_height || 0), h0: Math.max(0, +f.props.render_min_height || 0) });
        }
      }
      lista.sort((a, b) => b.h - a.h);
      const pos = [], col = [], gu = [], gv = [], off = [], ex = mate.exagEstDeZ(z) * M;
      const bajo = new THREE.Color(oscuro ? '#15171b' : '#d8d1c4'), alto = new THREE.Color(oscuro ? '#1d2025' : '#aebccb');
      for (const b of lista.slice(0, TOPE_EDIF)) {
        // oscuro = mapa plano (el usuario: "sacá el 3D este"): el edificio es solo su planta, a ras del piso y debajo de las calles
        const yb = oscuro ? 0 : b.h0 ? b.h0 * ex : -2 * M, yt = oscuro ? 0.5 * M : Math.max(b.h, b.h0 + 1) * ex;   // base 2 m enterrada: no flota en pendiente
        c.copy(bajo).lerp(alto, Math.min(1, b.h / 90));
        const P = b.pol.map(a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push(mundo(a[i] / E, a[i + 1] / E)); return o; });
        const vert = (p, y) => { pos.push(p[0], 0, p[1]); col.push(c.r, c.g, c.b); gu.push(b.cu); gv.push(b.cv); off.push(y); };
        for (const anillo of P) for (let i = 0; i < anillo.length; i++) {   // paredes
          const p = anillo[i], q = anillo[(i + 1) % anillo.length];
          vert(p, yb); vert(q, yb); vert(q, yt); vert(p, yb); vert(q, yt); vert(p, yt);
        }
        let tris = [];
        try { tris = THREE.ShapeUtils.triangulateShape(P[0].map(p => new THREE.Vector2(p[0], p[1])), P.slice(1).map(a => a.map(p => new THREE.Vector2(p[0], p[1])))); } catch { /* techo degenerado: quedan las paredes */ }
        const todos = P.flat();
        for (const [a, bb, cc] of tris) { vert(todos[a], yt); vert(todos[bb], yt); vert(todos[cc], yt); }
      }
      t.edificios = Math.min(lista.length, TOPE_EDIF);
      if (pos.length) {
        const m = malla(pos, col, gu, gv, off, null, matEdif, 5);
        const p = m.geometry.attributes.position.array;
        for (let i = 0; i < off.length; i++) p[i * 3 + 1] = sueloEn(t.grilla, t.G, gu[i], gv[i]) + off[i];
        m.geometry.computeBoundingSphere(); t.mallas.push(m);
      }
    }
    // --- lugares: rótulos (se desamontonan en conjunto, entre teselas) ---
    const pl = capas.place;
    if (pl) for (const f of pl.rasgos) {
      const L = LUGARES[f.props.class], nombre = f.props['name:es'] || f.props.name;
      if (f.tipo !== 1 || !L || !nombre || zv < L[4] || !f.geom[0]) continue;
      const u = f.geom[0][0] / pl.extent, v = f.geom[0][1] / pl.extent;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const [X, Z] = mundo(u, v), cap = f.props.capital, alza = 3 * px;
      t.rotulos.push({ k: f.props.class + '|' + nombre, nombre, L, u, v, x: X, z: Z, alza, y: sueloEn(t.grilla, t.G, u, v) + alza,
        peso: L[0] + (+f.props.rank || 10) - (cap === 2 ? 1000 : cap === 4 ? 500 : 0), sprite: null });
    }
    t.mallas.forEach(m => grupo.add(m));
    t.estado = 'lista'; rotSucio = true;
  }
  function malla(pos, col, gu, gv, off, idx, mat, orden) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (idx) g.setIndex(idx);
    const m = new THREE.Mesh(g, mat);
    m.userData = { gu: new Float32Array(gu), gv: new Float32Array(gv), off: new Float32Array(off) };
    m.renderOrder = orden; m.geometry.computeBoundingSphere();
    return m;
  }
  function soltar(t) {
    t.ctrl?.abort();
    for (const m of t.mallas || []) { grupo.remove(m); m.geometry.dispose(); }
    for (const r of t.rotulos || []) quitarSprite(r);
    t.mallas = []; t.rotulos = [];
  }
  function quitarSprite(r) { if (!r.sprite) return; grupo.remove(r.sprite); r.sprite.material.map.dispose(); r.sprite.material.dispose(); r.sprite = null; }

  // ---- rótulos: los más importantes primero; el que pisa a uno ya puesto no sale; tamaño constante en pantalla ----
  const tmp = new THREE.Vector3(), cam = new THREE.Vector3();
  let visibles = 0;
  function rotular(dist) {
    if (rotSucio) {
      rotSucio = false;
      const vistos = new Set(), todos = [];
      for (const t of teselas.values()) for (const r of t.rotulos || []) {
        if (vistos.has(r.k)) { quitarSprite(r); continue; }   // el mismo lugar en dos teselas (buffer): uno solo
        vistos.add(r.k); todos.push(r);
      }
      rotulos = todos.sort((a, b) => a.peso - b.peso);
    }
    camara.updateMatrixWorld(); cam.setFromMatrixPosition(camara.matrixWorld);
    const P = alto?.() || 900, porPx = 2 * Math.tan(THREE.MathUtils.degToRad(camara.fov) / 2) / P, sx = P / 2 * camara.aspect, sy = P / 2;
    const puestos = [], lejos = dist * 4;
    for (const r of rotulos) {
      let si = puestos.length < TOPE_ROT, d = 0;
      if (si) {
        padre.localToWorld(tmp.set(r.x, r.y, r.z)); d = tmp.distanceTo(cam); tmp.project(camara);
        si = d < lejos && tmp.z < 1 && Math.abs(tmp.x) < 1 && Math.abs(tmp.y) < 1;
      }
      if (si) {
        if (!r.px) { const [cv, w, h] = rotuloCanvas(r.nombre, r.L[1], r.L[2], r.L[3]); r.cv = cv; r.px = [w, h]; }
        const [w, h] = r.px, x0 = tmp.x * sx - w / 2, y0 = tmp.y * sy - h / 2, caja = [x0 - 3, y0 - 3, x0 + w + 3, y0 + h + 3];
        si = x0 >= -sx && x0 + w <= sx && y0 >= -sy && y0 + h <= sy   // entero en pantalla (si no, sale cortado en el borde)
          && !puestos.some(p => caja[0] < p[2] && p[0] < caja[2] && caja[1] < p[3] && p[1] < caja[3]);
        if (si) puestos.push(caja);
      }
      if (!si) { if (r.sprite) r.sprite.visible = false; continue; }
      if (!r.sprite) {
        const tex = new THREE.CanvasTexture(r.cv); tex.colorSpace = THREE.SRGBColorSpace;
        r.sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: OPAC_ROT, depthTest: false, depthWrite: false, fog: false }));
        r.sprite.renderOrder = 990;   // debajo de los carteles de datos (999): el dato manda
        r.sprite.position.set(r.x, r.y, r.z); grupo.add(r.sprite);
      }
      const e = porPx * d; r.sprite.scale.set(r.px[0] * e, r.px[1] * e, 1); r.sprite.visible = true;
    }
    visibles = puestos.length;
  }

  function actualizar(cam = camara, target = new THREE.Vector3()) {
    if (muerto || !plantilla) return;
    const lon = target.x / KX + LON0, lat = LAT0 - target.z, dist = cam.position.distanceTo(target);
    zvis = mate.zParaVista(dist, cam.fov ?? 45, lat, 18); zv = Math.min(Z_MAX, zvis);
    const R = zv >= Z_EDIF ? 1 : 2,   // 5×5; con edificios 3×3 (pesan)
[cx, cy] = mate.tileDe(lon, lat, zv), quiero = [];
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const x = cx + dx, y = cy + dy; if (fuera(zv, x, y)) continue;
      const k = clave(zv, x, y); let t = teselas.get(k);
      if (!t) { t = { z: zv, x, y, estado: 'cola', d: Math.abs(dx) + Math.abs(dy) }; teselas.set(k, t); }
      quiero.push(k);
    }
    const set = new Set(quiero);
    // lo que dejó de estar en el anillo y no terminó de bajar se cancela
    for (const [k, t] of teselas) if (!set.has(k) && t.estado !== 'lista') { soltar(t); teselas.delete(k); }
    for (const t of [...teselas.values()].filter(t => t.estado === 'cola').sort((a, b) => a.d - b.d)) { if (enVuelo >= EN_VUELO) break; bajar(t); }
    const lista = quiero.map(k => teselas.get(k)).find(t => t.estado === 'datos');   // una por frame: sin tirones largos
    if (lista) try { construir(lista); } catch (e) {   // tesela rara (gzip sin Content-Encoding, HTML de un proxy): queda vacía, no rompe el frame
      soltar(lista); lista.estado = 'fallo'; lista.buf = null; fallos++; lru.delete(clave(lista.z, lista.x, lista.y)); console.warn('ciudad: tesela', lista.z, lista.x, lista.y, e.message);
    }
    // el anillo nuevo completo: se sueltan las teselas viejas (mientras tanto quedan, sin huecos)
    if (quiero.every(k => ['lista', 'fallo'].includes(teselas.get(k).estado)))
      for (const [k, t] of teselas) if (!set.has(k)) { soltar(t); teselas.delete(k); rotSucio = true; }
    const hechas = [...teselas.values()].filter(t => t.estado === 'lista');
    if (hechas.length && ++cuadro % 3 === 0) reapoyar(hechas[rr++ % hechas.length]);   // una cada 3 frames, en ronda (sondear cuesta)
    rotular(dist);
  }

  function dispose() {
    muerto = true; ctrlTJ.abort();
    for (const t of teselas.values()) soltar(t);
    teselas.clear(); lru.clear(); matCalle.dispose(); matEdif.dispose(); padre.remove(grupo); vivas.delete(api);
  }
  const api = {
    actualizar, dispose, atribucion: ATRIBUCION, setVisible: si => { grupo.visible = si; },
    estado: () => {
      const h = [...teselas.values()], ms = h.flatMap(t => t.mallas || []);
      return { zv, visible: grupo.visible, teselas: h.filter(t => t.estado === 'lista').length, cargando: enVuelo, fallos, ok, mallas: ms.length,
        vertices: ms.reduce((s, m) => s + m.geometry.attributes.position.count, 0), edificios: h.reduce((s, t) => s + (t.edificios || 0), 0),
        rotulos: rotulos.length, rotulosVisibles: visibles, nombres: rotulos.filter(r => r.sprite?.visible).map(r => r.nombre) };
    },
    // autochequeo "ni hundido ni flotando": metros entre el suelo guardado de cada tesela y el relieve de ahora (en los vértices de la grilla)
    desfaseM: () => Math.max(0, ...[...teselas.values()].filter(t => t.estado === 'lista').map(t => { const g = sondear(t); return Math.max(...g.map((v, i) => Math.abs(v - t.grilla[i]))) / M; })),
    // y adentro de las celdas (cuando el relieve está a un zoom más fino que la tesela vectorial): metros que el suelo real queda ARRIBA del nuestro
    hundidoM: () => { let mx = 0; for (const t of teselas.values()) if (t.estado === 'lista') for (let k = 0; k < 400; k++) {
      const u = Math.random(), v = Math.random(), lon = mate.lonDeX(t.x + u, t.z), lat = mate.latDeY(t.y + v, t.z);
      mx = Math.max(mx, (alturaEn(lon, lat) - sueloEn(t.grilla, t.G, u, v)) / M); } return mx; },
  };
  vivas.add(api);
  return api;
}
