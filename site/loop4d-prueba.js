// Datos FICTICIOS del «modo prueba» del Mapa comercial: sirven para ver los modelos 3D, las calles y las etiquetas del motor
// sin datos comerciales. Los lugares son plausibles, los items no existen. Todo título lleva «PRUEBA». Nunca se mezclan con datos reales sin ese rótulo.
const P = (modelo, titulo, lat, lon, datos = {}) => ({ lat, lon, titulo: "PRUEBA " + titulo, datos: { ...datos, Dato: "ficticio, de prueba" }, _prueba: true });
export const CAPAS_PRUEBA = [
  { id: "prueba-estacion", modelo: "estacion", nombre: "PRUEBA Estaciones", color: "#f5b942", tipo: "punto", items: [
    P("estacion", "Estación Palermo", -34.5800, -58.4300), P("estacion", "Estación Centro La Plata", -34.9210, -57.9540), P("estacion", "Estación Neuquén", -38.9516, -68.0591)] },
  { id: "prueba-refineria", modelo: "refineria", nombre: "PRUEBA Refinerías", color: "#f5b942", tipo: "punto", items: [
    P("refineria", "Refinería La Plata", -34.8700, -57.8900), P("refineria", "Refinería Luján de Cuyo", -33.0300, -68.8800)] },
  { id: "prueba-puerto", modelo: "puerto", nombre: "PRUEBA Puertos", color: "#f5b942", tipo: "punto", items: [
    P("puerto", "Puerto Ingeniero White", -38.7800, -62.2700)] },
  { id: "prueba-pozo", modelo: "pozo", nombre: "PRUEBA Pozos", color: "#f5b942", tipo: "punto", items: [
    P("pozo", "Pozo Loma Campana", -38.5500, -68.9000), P("pozo", "Pozo Vaca Muerta Norte", -38.4000, -69.2000)] },
  { id: "prueba-planta", modelo: "planta", nombre: "PRUEBA Plantas", color: "#f5b942", tipo: "punto", items: [
    P("planta", "Planta Plaza Huincul", -38.9300, -69.2000), P("planta", "Planta Mendoza", -32.9000, -68.8000)] },
  { id: "prueba-aeroplanta", modelo: "aeroplanta", nombre: "PRUEBA Aeroplantas", color: "#f5b942", tipo: "punto", items: [
    P("aeroplanta", "Aeroplanta Aeroparque", -34.5600, -58.4200), P("aeroplanta", "Aeroplanta Ezeiza", -34.8200, -58.5400)] },
];

export function demo() {
  const todos = CAPAS_PRUEBA.flatMap(c => c.items.map(i => ({ ...i, m: c.modelo })));
  const modelos = new Set(CAPAS_PRUEBA.map(c => c.modelo));
  for (const m of ["estacion", "refineria", "puerto", "pozo", "planta", "aeroplanta"]) if (!modelos.has(m)) throw new Error("falta " + m);
  for (const i of todos) {
    if (!i.titulo.startsWith("PRUEBA ")) throw new Error("sin rótulo PRUEBA: " + i.titulo);
    if (!(i.lat <= -21 && i.lat >= -56 && i.lon <= -53 && i.lon >= -74)) throw new Error("fuera de Argentina: " + i.titulo);
  }
  return todos.length;
}
