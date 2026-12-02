// LOOP 4D — modelos 3D procedurales del negocio YPF (sin assets externos) + LOD por cercanía a la cámara.
// Todo son MeshStandardMaterial: REQUIEREN LUCES en la escena (ambiente/hemisferio + direccional).
// Los bordes "año 2100" (neon) y las llamas son MeshBasic: se ven sin luz.
//
//   import { estacion, crearLOD, tuberia } from './modelos.js';
//   const lod = crearLOD(mundo, camara, { tipos: { estacion: { max: 60 }, pozo: { max: 30 } } });
//   lod.setItems('estacion', [{ lat, lon, rumbo? }, ...]);   // cada cuadro: lod.actualizar(dt)
//   lod.dispose();
//
// Convención: cada fábrica devuelve un THREE.Group con la base en y=0 y tamaño ≈ 1 unidad.
// Partes animables por nombre: 'balancin' + 'varilla' (pozo), 'llama' (refinería). Ver animar().
import * as THREE from 'three';

const LAT0 = -38, LON0 = -64, KX = Math.cos(LAT0 * Math.PI / 180);
const xz = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0)]; // mismo contrato que loop4d.js
const AZUL = '#0033A0', AZUL2 = '#0B5CD5', CELESTE = '#74ACDF', SOL = '#F6B40E';

// ---------- materiales (compartidos entre fábricas; liberar() los libera y se recrean solos al usarse) ----------
const std = (color, roughness, metalness, emissive, ei = 0.1) =>
  ({ color, roughness, metalness, ...(emissive && { emissive, emissiveIntensity: ei }) });
const DEF_MAT = {
  azul: std(AZUL, 0.4, 0.35, AZUL2, 0.12),
  blanco: std('#eef2f7', 0.5, 0.1),
  celeste: std(CELESTE, 0.5, 0.1, CELESTE, 0.15),
  sol: std(SOL, 0.4, 0.2, SOL, 0.35),
  acero: std('#8d99a8', 0.38, 0.85),
  oscuro: std('#1d2430', 0.6, 0.5),
  hormigon: std('#5d6673', 0.92, 0.02),
  asfalto: std('#1a202b', 0.97, 0),
  tanque: std('#dde5ee', 0.42, 0.55, AZUL2, 0.05),
  casco: std('#14233f', 0.45, 0.5, AZUL2, 0.08),
  agua: { ...std('#0a2a4a', 0.15, 0.6, AZUL2, 0.12), transparent: true, opacity: 0.9 },
  crudo: std('#15110c', 0.5, 0.6, '#8a5200', 0.35), // negro con filo ámbar
  gas: std(SOL, 0.4, 0.5, SOL, 0.25),
  multiproducto: std(AZUL2, 0.4, 0.5, AZUL2, 0.3),
};
const _mat = {};
function mat(k) {
  if (_mat[k]) return _mat[k];
  if (k === 'neon') return (_mat[k] = new THREE.MeshBasicMaterial({ color: '#6fe0ff' }));
  if (k === 'llama1') return (_mat[k] = new THREE.MeshBasicMaterial({ color: '#ff7a1a' }));
  if (k === 'llama2') return (_mat[k] = new THREE.MeshBasicMaterial({ color: '#ffd23a' }));
  if (k === 'logo') return (_mat[k] = new THREE.MeshBasicMaterial({ map: logoTextura() }));
  if (!DEF_MAT[k]) throw new Error('material desconocido: ' + k);
  return (_mat[k] = new THREE.MeshStandardMaterial(DEF_MAT[k]));
}

// Logo YPF como textura, cargada una sola vez. Mientras baja (o si el archivo no está, p. ej. en la copia de
// LUBRICANTES) se ve el texto "YPF" sobre blanco. La primera llamada fija la url.
let _logo;
export function logoTextura(url = new URL('./logo-ypf.svg', import.meta.url).href) {
  if (_logo) return _logo;
  const W = 296, H = 100, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const pintar = (img) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    if (img) g.drawImage(img, 12, 13, 272, 74);
    else { g.fillStyle = AZUL; g.font = 'bold 62px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('YPF', W / 2, H / 2 + 3); }
  };
  pintar();
  _logo = new THREE.CanvasTexture(c);
  _logo.colorSpace = THREE.SRGBColorSpace;
  const img = new Image();
  img.onload = () => { pintar(img); _logo.needsUpdate = true; };
  img.src = url; // si falla queda el texto
  return _logo;
}

// ---------- primitivas (y = base, no centro) ----------
const poner = (o, x, y, z) => { o.position.set(x, y, z); return o; };
const bx = (w, h, d, m, x = 0, y0 = 0, z = 0) => poner(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(m)), x, y0 + h / 2, z);
const cy = (r, h, m, x = 0, y0 = 0, z = 0, seg = 10, rt = r) => poner(new THREE.Mesh(new THREE.CylinderGeometry(rt, r, h, seg), mat(m)), x, y0 + h / 2, z);
const cx = (r, len, m, x, yc, z, seg = 10) => { const o = poner(new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), mat(m)), x, yc, z); o.rotation.z = Math.PI / 2; return o; }; // eje en x
const cz = (r, len, m, x, yc, z, seg = 8) => { const o = poner(new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), mat(m)), x, yc, z); o.rotation.x = Math.PI / 2; return o; }; // eje en z
const esfera = (r, m, x, yc, z) => poner(new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), mat(m)), x, yc, z);
const grupo = (nombre, ...hijos) => { const g = new THREE.Group(); g.name = nombre; g.add(...hijos); return g; };
const cartel = (w, x, y, z, dorso = false) => { // logo YPF sobre un plano (aspecto de la textura 296:100)
  const p = poner(new THREE.Mesh(new THREE.PlaneGeometry(w, w * 100 / 296), mat('logo')), x, y, z);
  if (dorso) p.rotation.y = Math.PI;
  return p;
};
// tanque vertical con filo neon arriba y banda azul
const tanque = (r, h, x, y0, z) => grupo('tanque',
  cy(r, h, 'tanque', x, y0, z, 12), cy(r * 1.01, h * 0.16, 'azul', x, y0 + h * 0.4, z, 12), cy(r * 1.015, 0.008, 'neon', x, y0 + h, z, 12));

// ---------- fábricas ----------
export function bandera() { // mástil + bandera argentina (celeste, blanco, celeste) con sol de mayo; alto ≈ 0.5
  const g = grupo('bandera', cy(0.006, 0.5, 'acero'), esfera(0.011, 'sol', 0, 0.505, 0));
  [['celeste', 0.455], ['blanco', 0.42], ['celeste', 0.385]].forEach(([m, y]) => g.add(bx(0.2, 0.035, 0.003, m, 0.106, y, 0)));
  const sol = cz(0.014, 0.008, 'sol', 0.106, 0.437, 0, 10);
  g.add(sol);
  return g;
}

export function estacion() { // playa ≈ 1.1 × 0.9; < 3k triángulos
  const g = grupo('estacion', bx(1.1, 0.012, 0.9, 'asfalto'), bx(0.9, 0.014, 0.08, 'hormigon', 0, 0.012, 0.08));
  const zc = 0.08;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(cy(0.012, 0.26, 'blanco', sx * 0.4, 0, zc + sz * 0.2, 8));
  g.add(bx(0.92, 0.06, 0.52, 'azul', 0, 0.26, zc),            // techo azul YPF
        bx(0.93, 0.022, 0.53, 'blanco', 0, 0.28, zc),         // franja blanca
        bx(0.92, 0.006, 0.52, 'neon', 0, 0.254, zc),          // filo emisivo bajo el techo
        cartel(0.2, 0, 0.29, zc + 0.263), cartel(0.2, 0, 0.29, zc - 0.263, true));
  for (const x of [-0.3, -0.1, 0.1, 0.3]) g.add(          // 4 surtidores
    bx(0.05, 0.1, 0.04, 'azul', x, 0.026, zc), bx(0.056, 0.018, 0.046, 'blanco', x, 0.126, zc),
    bx(0.03, 0.02, 0.003, 'neon', x, 0.08, zc + 0.0215), bx(0.03, 0.02, 0.003, 'neon', x, 0.08, zc - 0.0215));
  g.add(bx(0.8, 0.12, 0.14, 'blanco', 0, 0, -0.37), bx(0.82, 0.016, 0.16, 'azul', 0, 0.12, -0.37), bx(0.6, 0.05, 0.002, 'neon', 0, 0.03, -0.299));
  // tótem alto con logo
  g.add(cy(0.012, 0.5, 'acero', 0.5, 0, 0.38, 8), bx(0.12, 0.2, 0.03, 'azul', 0.5, 0.5, 0.38), cartel(0.1, 0.5, 0.62, 0.3965),
        bx(0.1, 0.012, 0.004, 'neon', 0.5, 0.56, 0.3965), bx(0.1, 0.012, 0.004, 'neon', 0.5, 0.53, 0.3965), bx(0.124, 0.008, 0.034, 'neon', 0.5, 0.7, 0.38));
  const b = bandera(); b.scale.setScalar(0.9); b.position.set(-0.5, 0, 0.38);
  g.add(b);
  return g;
}

export function refineria() { // ≈ 1.9 × 1.4, alto ≈ 1.2
  const g = grupo('refineria', bx(1.9, 0.015, 1.4, 'hormigon'));
  for (const x of [-0.6, -0.3, 0, 0.3]) g.add(tanque(0.12, 0.11, x, 0.015, 0.45));
  g.add(esfera(0.1, 'tanque', 0.68, 0.17, 0.45), cy(0.01, 0.08, 'acero', 0.68, 0.015, 0.45, 6));
  [[-0.55, 0.95, 0.06], [-0.2, 0.75, 0.05], [0.15, 0.55, 0.045]].forEach(([x, h, r], k) => { // torres de destilación
    const z = -0.15;
    g.add(cy(r, h, 'acero', x, 0.015, z, 12), cy(r, 0.08, 'acero', x, h + 0.015, z, 12, 0.01), cy(r * 1.03, 0.008, 'neon', x, h * 0.62, z, 12));
    const n = Math.floor(h / 0.16);
    for (let i = 1; i <= n; i++) {
      const y = 0.015 + i * 0.16;
      g.add(cy(r * 1.3, 0.01, 'acero', x, y, z, 12));
      if (i < n) { const e = bx(0.008, 0.2, 0.012, 'oscuro', x + r * 1.05 * (i % 2 ? 1 : -1), y + 0.075, z); e.rotation.z = (i % 2 ? 1 : -1) * 0.36; g.add(e); } // escalera en zigzag
    }
  });
  g.add(cx(0.04, 0.22, 'azul', -0.35, 0.07, -0.55), cx(0.04, 0.22, 'azul', 0.1, 0.07, -0.55), // intercambiadores
        bx(1.5, 0.012, 0.012, 'oscuro', -0.1, 0.12, 0.1), bx(1.5, 0.012, 0.012, 'oscuro', -0.1, 0.09, 0.1),
        bx(0.3, 0.1, 0.18, 'blanco', 0.7, 0.015, 0.0), bx(0.31, 0.012, 0.19, 'azul', 0.7, 0.115, 0));
  // antorcha: la llama es un grupo 'llama' con el origen en la base, para escalarlo en y
  g.add(cy(0.012, 1.15, 'acero', 0.8, 0.015, -0.5, 8), cy(0.018, 0.01, 'neon', 0.8, 1.1, -0.5, 8));
  const llama = grupo('llama', cy(0.035, 0.1, 'llama1', 0, 0, 0, 8, 0.002), cy(0.02, 0.065, 'llama2', 0, 0, 0, 8, 0.002));
  llama.position.set(0.8, 1.165, -0.5);
  g.add(llama);
  return g;
}

function buque() { // buque tanque ≈ 1.0 de eslora
  const g = grupo('buque', bx(0.85, 0.06, 0.17, 'casco'), bx(0.855, 0.01, 0.172, 'celeste', 0, 0.03, 0),
    bx(0.8, 0.008, 0.15, 'blanco', 0, 0.06, 0), bx(0.5, 0.01, 0.01, 'oscuro', 0.05, 0.068, 0), bx(0.01, 0.01, 0.08, 'oscuro', 0.05, 0.068, 0),
    bx(0.1, 0.1, 0.14, 'blanco', -0.34, 0.068, 0), bx(0.102, 0.012, 0.142, 'neon', -0.34, 0.12, 0), cy(0.02, 0.05, 'azul', -0.37, 0.168, 0, 8));
  for (const x of [0.2, 0.3, 0.4]) g.add(bx(0.05, 0.01, 0.06, 'acero', x, 0.068, 0));
  const proa = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.085, 0.1, 4), mat('casco')); // proa en cuña
  proa.rotation.z = -Math.PI / 2; proa.rotation.x = Math.PI / 4; proa.scale.set(1, 1, 0.35); // ponele: pirámide aplastada
  proa.position.set(0.475, 0.03, 0);
  g.add(proa);
  return g;
}

export function puerto() { // ≈ 2.2 × 1.4: tierra al norte (-z), agua al sur (+z)
  const g = grupo('puerto', bx(2.2, 0.03, 0.6, 'hormigon', 0, 0, -0.5), bx(2.2, 0.012, 0.8, 'agua', 0, 0, 0.2), bx(1.6, 0.045, 0.14, 'hormigon', 0, 0, -0.13));
  for (const x of [-0.6, -0.3, 0, 0.3]) g.add(tanque(0.11, 0.13, x, 0.03, -0.6));
  for (let i = 0; i < 5; i++) g.add(cy(0.008, 0.02, 'oscuro', -0.7 + i * 0.35, 0.045, -0.07, 6));
  for (const x of [-0.2, 0.3]) { // brazos de carga
    const brazo = grupo('brazo', cy(0.012, 0.18, 'acero', 0, 0.045, 0, 6), bx(0.01, 0.01, 0.22, 'acero', 0, 0.225, 0.11), bx(0.01, 0.1, 0.01, 'azul', 0, 0.125, 0.22));
    brazo.position.set(x, 0, -0.13); g.add(brazo);
  }
  g.add(bx(0.02, 0.25, 0.02, 'azul', 0.7, 0.03, -0.3), bx(0.02, 0.25, 0.02, 'azul', 0.7, 0.03, -0.1), bx(0.05, 0.02, 0.4, 'azul', 0.7, 0.28, -0.2),
        bx(0.05, 0.04, 0.05, 'neon', 0.7, 0.3, -0.15)); // grúa pórtico
  const b = buque(); b.position.set(0.1, 0.004, 0.17); g.add(b);
  return g;
}

export function pozo() { // AIB "cabeza de caballo", ≈ 0.7 × 0.4
  const g = grupo('pozo', bx(0.7, 0.02, 0.36, 'hormigon'));
  for (const dz of [-0.06, 0.06]) for (const s of [-1, 1]) {
    const pata = bx(0.018, 0.36, 0.018, 'oscuro', s * 0.025, 0.02, dz); pata.rotation.z = -s * Math.atan(0.05 / 0.34); g.add(pata);
  }
  const bal = grupo('balancin', bx(0.62, 0.04, 0.05, 'azul', 0, -0.02, 0), cz(0.06, 0.04, 'azul', -0.3, -0.02, 0, 10),
    bx(0.1, 0.12, 0.05, 'acero', 0.3, -0.1, 0), bx(0.62, 0.006, 0.052, 'neon', 0, 0.0, 0)); // cabeza redonda + contrapeso
  bal.position.set(0, 0.36, 0);
  g.add(bal, cz(0.02, 0.14, 'oscuro', 0, 0.36, 0, 8),
        cy(0.02, 0.05, 'acero', -0.3, 0.02, 0), cy(0.012, 0.1, 'azul', -0.3, 0.07, 0, 8), bx(0.06, 0.014, 0.014, 'azul', -0.3, 0.11, 0), // cabezal de pozo
        bx(0.12, 0.07, 0.06, 'azul', 0.2, 0.02, 0.13));                                                                               // motor
  g.add(cy(0.006, 0.26, 'acero', -0.3, 0.08, 0, 6)).children.at(-1).name = 'varilla';
  return g;
}

function camion(banda = 'azul', largo = 0.25) { // tractor + cisterna, eje en x, cabina hacia +x
  const g = grupo('camion', bx(0.34, 0.014, 0.07, 'oscuro', 0, 0.02, 0), bx(0.07, 0.07, 0.076, 'azul', 0.16, 0.034, 0), bx(0.002, 0.025, 0.06, 'neon', 0.196, 0.07, 0),
    cx(0.04, largo, 'tanque', -0.04, 0.078, 0), cx(0.0405, 0.04, banda, -0.04, 0.078, 0));
  for (const x of [0.14, -0.06, -0.14]) for (const z of [-0.04, 0.04]) g.add(cz(0.02, 0.016, 'oscuro', x, 0.02, z));
  return g;
}

export function planta() { // despacho: tanques + playa de carga con camiones, ≈ 1.6 × 1.2
  const g = grupo('planta', bx(1.6, 0.015, 1.2, 'hormigon'));
  for (const x of [-0.5, -0.1, 0.3]) g.add(tanque(0.15, 0.22, x, 0.015, -0.35));
  g.add(bx(0.9, 0.05, 0.45, 'azul', 0.1, 0.22, 0.3), bx(0.91, 0.006, 0.46, 'neon', 0.1, 0.216, 0.3));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(cy(0.012, 0.22, 'blanco', 0.1 + sx * 0.42, 0.015, 0.3 + sz * 0.2, 8));
  for (const z of [0.2, 0.4]) { const c = camion(); c.position.set(0.1, 0.015, z); g.add(c); g.add(bx(0.03, 0.12, 0.03, 'acero', 0.1 + 0.3, 0.015, z + (z < 0.3 ? -0.08 : 0.08))); } // isla de carga
  g.add(bx(0.3, 0.1, 0.16, 'blanco', -0.55, 0.015, 0.35), bx(0.31, 0.012, 0.17, 'azul', -0.55, 0.115, 0.35));
  const b = bandera(); b.scale.setScalar(0.6); b.position.set(-0.7, 0.015, 0.5); g.add(b);
  return g;
}

export function aeroplanta() { // 2 tanques horizontales + abastecedora, ≈ 1.4 × 1.0
  const g = grupo('aeroplanta', bx(1.4, 0.015, 1.0, 'hormigon'));
  for (const z of [-0.3, -0.05]) {
    g.add(cx(0.1, 0.5, 'tanque', -0.2, 0.145, z, 14), cx(0.101, 0.06, 'azul', -0.2, 0.145, z, 14), cx(0.103, 0.008, 'neon', -0.42, 0.145, z, 14));
    for (const x of [-0.35, -0.05]) g.add(bx(0.04, 0.04, 0.16, 'oscuro', x, 0.015, z));
    g.add(cy(0.025, 0.02, 'acero', -0.2, 0.245, z, 8));
  }
  const c = camion('celeste', 0.22); c.position.set(0.05, 0.015, 0.3);
  const brazo = bx(0.012, 0.012, 0.16, 'acero', -0.12, 0.13, 0.0); brazo.rotation.x = -0.35; c.add(brazo); // pluma con la boquilla
  g.add(c, bx(0.3, 0.1, 0.16, 'blanco', 0.5, 0.015, -0.1), bx(0.31, 0.012, 0.17, 'azul', 0.5, 0.115, -0.1));
  // manga de viento
  const manga = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.02, 0.08, 8, 1, true), mat('llama1'));
  manga.rotation.z = Math.PI / 2; manga.position.set(0.58, 0.31, 0.3);
  g.add(cy(0.005, 0.3, 'acero', 0.54, 0.015, 0.3, 6), manga);
  const b = bandera(); b.scale.setScalar(0.6); b.position.set(-0.62, 0.015, 0.4); g.add(b);
  return g;
}

// Ductos: tubo suave que pasa por cada punto. puntosXYZ = [[x,y,z]…] o [{x,y,z}…] en unidades del motor (usá xz()).
// tipo: 'crudo' (negro/ámbar) | 'gas' (amarillo) | 'multiproducto' (azul). radio en unidades del motor (~0.0008 ≈ 90 m, exagerado).
export function tuberia(puntosXYZ, radio = 0.0008, tipo = 'crudo') {
  const pts = puntosXYZ.map(p => Array.isArray(p) ? new THREE.Vector3(...p) : new THREE.Vector3(p.x, p.y, p.z));
  if (pts.length < 2) throw new Error('tuberia necesita al menos 2 puntos');
  const curva = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const m = new THREE.Mesh(new THREE.TubeGeometry(curva, Math.min(pts.length * 6, 4000), radio, 6, false), mat(DEF_MAT[tipo] ? tipo : 'crudo'));
  m.name = 'tuberia-' + tipo;
  return m;
}

export const FABRICAS = { estacion, refineria, puerto, pozo, planta, aeroplanta, bandera };

// ---------- animación ----------
// Busca las partes animables una vez (los clones pierden referencias, por eso se cachean por instancia).
export function partesDe(g) { return { bal: g.getObjectByName('balancin'), var: g.getObjectByName('varilla'), llama: g.getObjectByName('llama') }; }
// Balancín (≈ 0.25 rad pico a pico), varilla acompañando la cabeza y llama titilando. t en segundos, fase en radianes.
export function animar(g, t, fase = 0, p = partesDe(g)) {
  if (p.bal) { const a = 0.22 * Math.sin(t * 2.2 + fase); p.bal.rotation.z = a; if (p.var) p.var.position.y = -0.3 * Math.sin(a) * 1; }
  if (p.llama) { p.llama.scale.set(1 + 0.12 * Math.sin(t * 23 + fase), 1 + 0.25 * Math.sin(t * 17 + fase) + 0.15 * Math.sin(t * 31), 1 + 0.12 * Math.cos(t * 19 + fase)); }
}

// Libera geometrías, materiales y texturas de un árbol. Seguro con las cachés de este módulo: se recrean al reusar.
export function liberar(obj) {
  obj.traverse(o => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material || [])) { m.map?.dispose(); m.dispose(); }
  });
}

// ---------- LOD ----------
// Por tipo: real = tamaño en grados de lat de 1 unidad del modelo (escala "de verdad"); k = escala/distancia
// (≈ tamaño constante en pantalla: k 0.05 ≈ 50 px con 800 px de alto y fov 45°); tope = escala máxima (default real×30);
// radio = distancia a la cámara a partir de la cual no se muestra; max = cuántos modelos a la vez (los más cercanos).
const DEF_LOD = {
  estacion: { real: 0.0005, k: 0.05, radio: 0.4, max: 60 },
  refineria: { real: 0.007, k: 0.07, radio: 1.2, max: 20 },
  puerto: { real: 0.007, k: 0.07, radio: 1.2, max: 20 },
  pozo: { real: 0.0001, k: 0.035, radio: 0.25, max: 30 },
  planta: { real: 0.0019, k: 0.05, radio: 0.8, max: 20 },
  aeroplanta: { real: 0.0013, k: 0.05, radio: 0.6, max: 20 },
};
const TOPE_X = 30;

// tipos = { nombre: { fabrica?, max?, radio?, k?, real?, tope? } }. La cámara debe vivir en el mismo espacio que grupoPadre.
// Cada modelo visible lleva userData.item = el item original (para raycast/click). item.rumbo (° desde el norte, horario) lo orienta.
// alturaEn(lon, lat) → y del terreno en unidades del motor (relieve de teselas.js); sin relieve, 0.
export function crearLOD(grupoPadre, camara, { tipos = {}, alturaEn = () => 0 } = {}) {
  const raiz = new THREE.Group(); raiz.name = 'lod-modelos';
  grupoPadre.add(raiz);
  const T = {};
  for (const [nombre, o] of Object.entries(tipos)) {
    const d = { ...DEF_LOD[nombre], ...o };
    const fab = d.fabrica || FABRICAS[nombre];
    if (!fab) throw new Error('crearLOD: tipo sin fábrica: ' + nombre);
    T[nombre] = { max: 20, radio: 0.4, k: 0.05, real: 0.001, ...d, tope: d.tope ?? (d.real ?? 0.001) * TOPE_X, proto: fab(), items: [], slots: [], vis: 0 };
  }
  let t = 0;
  const cam = new THREE.Vector3();
  const tipo = (n) => { if (!T[n]) throw new Error('crearLOD: tipo no declarado: ' + n); return T[n]; };

  return {
    setItems(nombre, items) {
      tipo(nombre).items = items.filter(i => Number.isFinite(i.lat) && Number.isFinite(i.lon)).map((it, n) => {
        const [x, z] = xz(it.lon, it.lat);
        return { it, x, y: alturaEn(it.lon, it.lat) || 0, z, d2: 0, fase: (n * 0.6180339 % 1) * 2 * Math.PI };
      });
    },
    visibles: (nombre) => tipo(nombre).vis,
    actualizar(dt = 0) {
      t += dt;
      grupoPadre.worldToLocal(camara.getWorldPosition(cam));
      for (const A of Object.values(T)) {
        const r2 = A.radio * A.radio, cand = [];
        for (const p of A.items) {
          const dx = p.x - cam.x, dz = p.z - cam.z;
          const dy = cam.y - p.y;
          p.d2 = dx * dx + dz * dz + dy * dy;
          if (p.d2 < r2) cand.push(p);
        }
        if (cand.length > A.max) { cand.sort((a, b) => a.d2 - b.d2); cand.length = A.max; }
        while (A.slots.length < cand.length) { // el pool solo crece hasta max; nunca se destruye por cuadro
          const g = A.proto.clone(true); raiz.add(g); A.slots.push({ g, partes: partesDe(g) });
        }
        A.slots.forEach((s, i) => {
          const p = cand[i];
          s.g.visible = !!p;
          if (!p) return;
          s.g.position.set(p.x, p.y, p.z);
          s.g.scale.setScalar(Math.min(A.tope, Math.max(A.real, Math.sqrt(p.d2) * A.k)));
          s.g.rotation.y = Number.isFinite(p.it.rumbo) ? -p.it.rumbo * Math.PI / 180 : 0;
          s.g.userData.item = p.it;
          animar(s.g, t, p.fase, s.partes);
        });
        A.vis = cand.length;
      }
    },
    dispose() {
      raiz.removeFromParent();
      for (const A of Object.values(T)) { liberar(A.proto); A.slots.length = 0; A.items = []; }
    },
  };
}
