# Mapa comercial: el CSV que carga Copilot

La pestaña **Mapa comercial** dibuja en 3D (motor LOOP 4D) las estaciones y aeroplantas de la app YPF sobre Argentina. Lo único que se toca es **una tabla**: `puntos.csv`. El 3D, los filtros y el panel de cada punto ya están hechos.

**Los datos son internos de YPF y viven solo dentro de Cloudera CML.** El archivo nunca va a git, a Render, al celu ni a `/api/bajada.zip` ni a `/api/bi/paquete.zip`.

## Dónde va

`$LUB_DESTINO/comercial/puntos.csv` (en CML, `/home/cdsw/lubricantes/comercial/puntos.csv`). Está **fuera de `espejo/`**, que se pisa con cada bajada. La Application (`tools/cml_app.py`) lo toma sola con `LUB_COMERCIAL`; el server mira la fecha del archivo, así que al reemplazarlo basta recargar la pestaña. Sin el archivo, la pestaña dice por qué y no dibuja nada.

## Columnas

| columna | |
|---|---|
| `tipo` | obligatoria: `estacion`, `aeroplanta` u `otro` (se aceptan mayúsculas y tildes: `Estación`) |
| `id` | obligatoria, identifica al punto |
| `nombre` | obligatoria |
| `lat`, `lon` | obligatorias, grados decimales (`-34.6037`, `-58.3816`) |
| `provincia` | opcional |
| `periodo` | opcional, `AAAA-MM` o `AAAA-MM-DD`. Si está, aparece el slider de período (abre en el último) y cada fila vale para su período; en ese caso toda fila necesita período |
| cualquier otra | si **todos** sus valores no vacíos son números es una **métrica** (litros, ventas, transacciones, usuarios_app…: sirve para la altura de la torre); si no, es un **dato de ficha** (texto que se ve al tocar el punto) |

Archivo UTF-8 (con o sin BOM). Separador `,` o `;` (se detecta solo). Decimales con punto o coma (`1234,5`, `1.234,5` y `1,234.5` valen igual; un solo separador es decimal). Para cambiar de métrica no hay que tocar nada más: la columna nueva aparece sola en «Altura =».

## Qué se valida

- `lat` entre -56 y -21 y `lon` entre -74 y -53. Si vienen invertidas se dan vuelta y se avisa.
- La fila inválida (coordenadas fuera de Argentina o no numéricas, sin id o nombre, período mal escrito o vacío) **se descarta** y se cuenta en «Avisos del archivo». Nunca se inventa una ubicación.
- Falta una columna obligatoria: la pestaña no dibuja y nombra la columna.
- Un valor vacío en una métrica = torre chata (disco), nunca una altura inventada.

## Ejemplo

`docs/mapa-comercial-ejemplo.csv` es la plantilla: filas **ficticias** (`Estación ejemplo 1`…), coordenadas de ciudades reales, dos períodos y tres métricas. Reemplazar por la tabla real conservando los nombres de las columnas obligatorias.

```csv
tipo,id,nombre,lat,lon,provincia,periodo,litros,ventas,usuarios_app,canal
estacion,EJ-E1,Estación ejemplo 1,-34.6037,-58.3816,CABA,2026-10,120000,95000000,8200,propia
aeroplanta,EJ-A1,Aeroplanta ejemplo 1,-34.5592,-58.4156,CABA,2026-10,450000,380000000,,propia
```

## Probarlo fuera de Cloudera

`LUB_COMERCIAL=<copia del csv> python server.py` y abrir la pestaña (con sesión). La copia no se comitea (`comercial/` está en `.gitignore`).
