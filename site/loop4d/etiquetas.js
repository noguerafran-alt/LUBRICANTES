// Carteles de datos propios como THREE.Sprite con CanvasTexture (no CSS2D: tienen que verse en el holograma de 4 vistas y en WebXR).
// crearEtiquetas(padre, camara, {tope, alto}) — alto(): alto real de la vista en px CSS (1 px lógico = 1 px CSS) -> { poner(items), actualizar(), dispose() }
// item: { x, y, z, titulo, lineas: [string] } en unidades del motor. Cartel compacto: título + 1 línea de dato (la 1.ª que no repita el título).
// Tamaño constante en pantalla. Declutter: cada cuadro se proyecta a pantalla, gana el más cercano a la cámara y se descarta el que
// pisa a uno ya puesto; como mucho `tope` a la vez. El canvas se pinta la primera vez que el item gana (no miles de canvas).
import * as THREE from 'three';

const PX_PANTALLA = 900; // alto supuesto si no se pasa alto() (o da 0): 1 px lógico del cartel = 1/900 del alto de la vista
const PALITO = 34; // px del palito bajo el cartel: el cartel queda arriba del modelo 3D
const K = 2; // el canvas se pinta al doble para que no se pixele
const T = 15, L = 12, PAD = 7, MARGEN = 4; // px: título, línea de dato, relleno, aire mínimo entre carteles
const fuente = (px, peso) => `${peso} ${px * K}px system-ui, sans-serif`;
let medidor = null;
const corto = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s); // los nombres de ANAC llegan a ~40 caracteres

function medir(titulo, linea) {
  const g = (medidor ||= document.createElement('canvas').getContext('2d'));
  g.font = fuente(T, 'bold');
  let ancho = g.measureText(titulo).width;
  if (linea) { g.font = fuente(L, ''); ancho = Math.max(ancho, g.measureText(linea).width); }
  const w = Math.ceil(ancho / K + 2 * PAD), h = PAD + T + (linea ? 3 + L : 0) + PAD;
  return [w, h];
}

function cartel(titulo, linea, [w, h]) {
  const c = Object.assign(document.createElement('canvas'), { width: w * K, height: (h + PALITO) * K });
  const g = c.getContext('2d');
  g.scale(K, K);
  g.fillStyle = 'rgba(0,71,186,0.88)'; // azul YPF
  g.strokeStyle = '#74acdf'; // celeste
  g.lineWidth = 1.5;
  g.beginPath(); g.roundRect(1, 1, w - 2, h - 2, 5); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(w / 2, h); g.lineTo(w / 2, h + PALITO); g.stroke(); // el palito
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#fff'; g.textBaseline = 'top';
  g.font = fuente(T, 'bold'); g.fillText(titulo, PAD * K, PAD * K);
  if (linea) { g.fillStyle = '#d6e9ff'; g.font = fuente(L, ''); g.fillText(linea, PAD * K, (PAD + T + 3) * K); }
  return c;
}

export function crearEtiquetas(padre, camara, { tope = 40, alto = null } = {}) {
  let items = [];
  const tmp = new THREE.Vector3(), cam = new THREE.Vector3();
  const liberar = (it) => {
    if (!it.sprite) return;
    padre.remove(it.sprite);
    it.sprite.material.map.dispose();
    it.sprite.material.dispose();
    it.sprite = null;
  };
  return {
    poner(nuevos) {
      const antes = items, viejos = new Map(antes.map((it) => [it.k, it])), usados = new Set(); // se reusan los que siguen (cada 0,5 s)
      items = nuevos.map((o) => {
        const nombre = String(o.titulo ?? ''), titulo = corto(nombre, 28);
        const linea = corto(String((o.lineas || []).find((l) => l && !(nombre && String(l).includes(nombre))) ?? ''), 34); // la 1.ª que no repite el nombre
        const k = `${o.x},${o.y},${o.z},${titulo},${linea}`, v = viejos.get(k);
        if (v && !usados.has(v)) { usados.add(v); return v; }
        return { ...o, k, titulo, linea, px: medir(titulo, linea), sprite: null, d: 0 };
      });
      antes.forEach((it) => usados.has(it) || liberar(it)); // también los duplicados de clave, que el Map no guarda
    },
    actualizar() {
      camara.updateMatrixWorld();
      cam.setFromMatrixPosition(camara.matrixWorld);
      const P = alto?.() || PX_PANTALLA;
      const porPx = (2 * Math.tan(THREE.MathUtils.degToRad(camara.fov) / 2)) / P; // unidades por px a distancia 1
      const sx = (P / 2) * camara.aspect, sy = P / 2; // NDC → px lógicos
      for (const it of items) it.d = cam.distanceTo(padre.localToWorld(tmp.set(it.x, it.y, it.z)));
      const puestos = [];
      // ponytail: declutter O(n·tope) con cajas, alcanza para cientos de candidatas; una grilla si algún día son miles
      for (const it of [...items].sort((a, b) => a.d - b.d)) {
        let ok = puestos.length < tope;
        if (ok) {
          padre.localToWorld(tmp.set(it.x, it.y, it.z)).project(camara);
          const [w, h] = it.px, x0 = tmp.x * sx - w / 2, y0 = tmp.y * sy + PALITO; // la caja del cartel (sin el palito)
          ok = tmp.z < 1 && tmp.y > -1 && x0 >= -sx && x0 + w <= sx && y0 + h <= sy; // entero en pantalla, si no no ocupa lugar
          if (ok) {
            const caja = [x0 - MARGEN, y0 - MARGEN, x0 + w + MARGEN, y0 + h + MARGEN];
            ok = !puestos.some((p) => caja[0] < p[2] && p[0] < caja[2] && caja[1] < p[3] && p[1] < caja[3]);
            if (ok) puestos.push(caja);
          }
        }
        if (!ok) { if (it.sprite) it.sprite.visible = false; continue; }
        if (!it.sprite) {
          const c = cartel(it.titulo, it.linea, it.px);
          const tex = new THREE.CanvasTexture(c);
          tex.colorSpace = THREE.SRGBColorSpace;
          const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false /* siempre al frente: dato propio, como un HUD */ }));
          s.center.set(0.5, 0); // el ancla es la base del palito
          s.renderOrder = 999;
          s.position.set(it.x, it.y, it.z);
          padre.add(s);
          it.sprite = s;
        }
        const [w, h] = it.px, e = porPx * it.d;
        it.sprite.scale.set(w * e, (h + PALITO) * e, 1);
        it.sprite.visible = true;
      }
    },
    dispose() { items.forEach(liberar); items = []; },
  };
}
