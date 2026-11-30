#!/usr/bin/env python3
"""Importa el paquete de LUBRICANTES (/api/bi/paquete.zip) al proyecto de Cloudera CML. Solo stdlib, sin claves; sin red salvo --url.

    python tools/cml_paquete.py importar [paquete.zip] [--destino DIR] [--forzar]
    python tools/cml_paquete.py importar --url [--destino DIR] [--forzar]   # si CML tiene internet: baja del celu (o de Render) a entrada/ e importa
    python tools/cml_paquete.py bajada [bajada.zip] [--destino DIR] [--forzar]     # datos tal cual (/api/bajada.zip) -> DIR/espejo/, lo que sirve tools/cml_app.py
    python tools/cml_paquete.py bajada --url [--destino DIR] [--forzar]            # si CML tiene internet: baja /api/bajada.zip del celu (o de Render) a entrada_bajada/
    python tools/cml_paquete.py resumen [--destino DIR] [--json]
    python tools/cml_paquete.py test

Flujo: el usuario baja paquete.zip (celu o Render), lo pasa a la PC del trabajo y lo sube a DIR/entrada/ del proyecto; un Job de CML corre `importar`.
DIR por defecto: env LUB_DESTINO o /home/cdsw/lubricantes. Resultado: DIR/actual/*.csv (sin BOM) + estado.json, copia en DIR/historico/<ultimo_dato>_<commit>/,
zip original en DIR/procesados/. `bajada` lee DIR/entrada_bajada/ (el zip más nuevo), deja DIR/espejo/ (data/, seed/, bajada.json) con reemplazo atómico y mueve el zip a procesados/.
Un zip roto, incompleto o con último dato anterior al de actual/ se rechaza (exit 1) sin tocar actual/ (salvo --forzar)."""
import csv, io, json, os, re, shutil, sys, tempfile, zipfile
from datetime import datetime, timezone

DESTINO = os.environ.get("LUB_DESTINO", "/home/cdsw/lubricantes")


class Rechazo(Exception):
    pass


def _csv(crudo):
    """Bytes del zip -> texto sin BOM."""
    try:
        return crudo.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise Rechazo(f"no es UTF-8: {e}")


def validar(ruta_zip):
    """Devuelve (meta, archivos{nombre: bytes sin BOM}, filas{tabla: n}). Levanta Rechazo con el motivo."""
    try:
        z = zipfile.ZipFile(ruta_zip)
        malo = z.testzip()
    except (zipfile.BadZipFile, OSError) as e:
        raise Rechazo(f"zip ilegible: {e}")
    if malo:
        raise Rechazo(f"zip corrupto en {malo}")
    nombres = set(z.namelist())
    for n in ("diccionario.csv", "LEEME.txt"):
        if n not in nombres:
            raise Rechazo(f"falta {n}")
    dic = list(csv.DictReader(io.StringIO(_csv(z.read("diccionario.csv")))))
    cols = {}
    for r in dic:
        cols.setdefault(r.get("tabla", ""), []).append(r.get("columna", ""))
    if not cols or "" in cols:
        raise Rechazo("diccionario.csv vacío o sin columnas tabla/columna")
    archivos, filas = {}, {}
    for t, esperadas in cols.items():
        if t + ".csv" not in nombres:
            raise Rechazo(f"falta {t}.csv (lo lista el diccionario)")
        texto = _csv(z.read(t + ".csv"))
        lector = csv.reader(io.StringIO(texto))
        enc = next(lector, None)
        if enc != esperadas:
            raise Rechazo(f"encabezado de {t}.csv distinto del diccionario: trae {enc}, esperado {esperadas}")
        filas[t] = sum(1 for _ in lector)
        archivos[t + ".csv"] = texto.encode("utf-8")
    leeme = _csv(z.read("LEEME.txt"))
    m = re.search(r"Ultimo dato[^:\n]*:\s*(\d{4}-\d{2}-\d{2})", leeme)
    if not m:
        raise Rechazo("el LEEME.txt no trae «Ultimo dato» con fecha")
    c = re.search(r"Commit[^:\n]*:\s*([0-9a-f]{7,40})", leeme)
    g = re.search(r"Generado:\s*(\S+)", leeme)
    archivos["diccionario.csv"] = _csv(z.read("diccionario.csv")).encode("utf-8")
    archivos["LEEME.txt"] = leeme.encode("utf-8")
    meta = {"ultimo_dato": m.group(1), "commit": c.group(1)[:12] if c else "", "generado": g.group(1) if g else ""}
    return meta, archivos, filas


SERVIDORES = ["https://lubricantes.fln-data-analysis.com", "https://lubricantes-ypf.onrender.com"]  # celu (principal), Render (respaldo, tarda en despertar)


def bajar(destino, servidores=SERVIDORES, ruta_api="/api/bi/paquete.zip", carpeta="entrada", prefijo="paquete-"):
    """--url: deja /api/bi/paquete.zip (o /api/bajada.zip) del primer servidor que responda en DIR/entrada/ (o entrada_bajada/); después `importar` (o `bajada`) sigue igual que con un zip subido a mano.
    Solo sirve si CML tiene salida a internet (HTTPS_PROXY si YPF lo exige; urllib lo toma solo). Lectura abierta: sin claves."""
    import urllib.request
    entrada, errores = os.path.join(destino, carpeta), []
    os.makedirs(entrada, exist_ok=True)
    for base in servidores:
        try:
            req = urllib.request.Request(base + ruta_api, headers={"User-Agent": "cml-lubricantes/1"})
            with urllib.request.urlopen(req, timeout=300) as r:
                crudo = r.read()
        except Exception as e:  # cualquier falla de red: se prueba el siguiente
            errores.append(f"{base}: {e!r}")
            continue
        ruta = os.path.join(entrada, prefijo + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ".zip")
        with open(ruta, "wb") as f:
            f.write(crudo)
        return ruta
    raise Rechazo("ningún servidor respondió (¿CML sin salida a internet o falta HTTPS_PROXY?):\n" + "\n".join(errores))


def leer_estado(destino):
    try:
        with open(os.path.join(destino, "actual", "estado.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def importar(destino, ruta_zip=None, forzar=False):
    entrada = os.path.join(destino, "entrada")
    if ruta_zip is None:
        zips = sorted((os.path.join(entrada, n) for n in os.listdir(entrada) if n.lower().endswith(".zip")), key=os.path.getmtime) if os.path.isdir(entrada) else []
        if not zips:
            raise Rechazo(f"no hay ningún .zip en {entrada}")
        ruta_zip = zips[-1]
    meta, archivos, filas = validar(ruta_zip)
    previo = leer_estado(destino)
    if previo and meta["ultimo_dato"] < previo.get("ultimo_dato", "") and not forzar:
        raise Rechazo(f"último dato {meta['ultimo_dato']} es anterior al de actual/ ({previo['ultimo_dato']}); usar --forzar")
    estado = dict(meta, importado=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), origen_zip=os.path.basename(ruta_zip), filas=filas)
    archivos["estado.json"] = json.dumps(estado, ensure_ascii=False, indent=1).encode("utf-8")
    os.makedirs(destino, exist_ok=True)
    nuevo = tempfile.mkdtemp(prefix=".nuevo_", dir=destino)
    try:
        for n, b in archivos.items():
            with open(os.path.join(nuevo, n), "wb") as f:
                f.write(b)
        # historico: copia propia (si falla acá, actual/ ni se tocó)
        hist = os.path.join(destino, "historico", f"{meta['ultimo_dato']}_{meta['commit'] or 'sindato'}")
        os.makedirs(os.path.dirname(hist), exist_ok=True)
        tmp_h = hist + ".tmp"
        shutil.rmtree(tmp_h, ignore_errors=True)
        shutil.copytree(nuevo, tmp_h)
        shutil.rmtree(hist, ignore_errors=True)
        os.rename(tmp_h, hist)
        # actual: se aparta el viejo y se pone el nuevo; si falla el rename, vuelve el viejo
        actual, viejo = os.path.join(destino, "actual"), os.path.join(destino, ".actual_viejo")
        shutil.rmtree(viejo, ignore_errors=True)
        if os.path.isdir(actual):
            os.rename(actual, viejo)
        try:
            os.rename(nuevo, actual)
        except OSError:
            if os.path.isdir(viejo):
                os.rename(viejo, actual)
            raise
        shutil.rmtree(viejo, ignore_errors=True)
    finally:
        shutil.rmtree(nuevo, ignore_errors=True)
    if os.path.abspath(os.path.dirname(ruta_zip)) == os.path.abspath(entrada):
        os.makedirs(os.path.join(destino, "procesados"), exist_ok=True)
        os.replace(ruta_zip, os.path.join(destino, "procesados", os.path.basename(ruta_zip)))
    return estado


def validar_bajada(ruta_zip):
    """Devuelve (meta, archivos{ruta: bytes}). Levanta Rechazo con el motivo. Solo data/ y seed/ (CSV) y bajada.json; nada con ruta absoluta o `..`."""
    try:
        z = zipfile.ZipFile(ruta_zip)
        malo = z.testzip()
    except (zipfile.BadZipFile, OSError) as e:
        raise Rechazo(f"zip ilegible: {e}")
    if malo:
        raise Rechazo(f"zip corrupto en {malo}")
    if sum(i.file_size for i in z.infolist()) > 2 << 30:
        raise Rechazo("zip descomprimido de más de 2 GB")
    nombres = [n for n in z.namelist() if not n.endswith("/")]
    for n in nombres:
        if n.startswith("/") or ".." in n.split("/") or ":" in n or (n != "bajada.json" and not (n.startswith(("data/", "seed/")) and n.endswith(".csv"))):
            raise Rechazo(f"archivo inesperado en la bajada: {n}")
    for n in ("bajada.json", "seed/productos.csv", "data/fuentes.csv"):
        if n not in nombres:
            raise Rechazo(f"falta {n}")
    if not any(n.startswith("data/obs/") for n in nombres):
        raise Rechazo("falta data/obs/*.csv")
    try:
        meta = json.loads(z.read("bajada.json").decode("utf-8-sig"))
    except ValueError as e:
        raise Rechazo(f"bajada.json ilegible: {e}")
    if not isinstance(meta, dict) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(meta.get("ultimo_dato", ""))) or not meta.get("generado") or "commit" not in meta:
        raise Rechazo("bajada.json sin commit, ultimo_dato (AAAA-MM-DD) y generado")
    archivos = {n: z.read(n) for n in nombres}
    for n in ("seed/productos.csv", "data/fuentes.csv"):
        try:
            archivos[n].decode("utf-8-sig")
        except UnicodeDecodeError as e:
            raise Rechazo(f"{n} no es UTF-8: {e}")
    return meta, archivos


def leer_espejo(destino):
    try:
        with open(os.path.join(destino, "espejo", "bajada.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def importar_bajada(destino, ruta_zip=None, forzar=False):
    entrada = os.path.join(destino, "entrada_bajada")
    if ruta_zip is None:
        zips = sorted((os.path.join(entrada, n) for n in os.listdir(entrada) if n.lower().endswith(".zip")), key=os.path.getmtime) if os.path.isdir(entrada) else []
        if not zips:
            raise Rechazo(f"no hay ningún .zip en {entrada}")
        ruta_zip = zips[-1]
    meta, archivos = validar_bajada(ruta_zip)
    previo = leer_espejo(destino)
    if previo and not forzar and (meta["ultimo_dato"], meta["generado"]) < (previo.get("ultimo_dato", ""), previo.get("generado", "")):
        raise Rechazo(f"la bajada ({meta['ultimo_dato']}, generada {meta['generado']}) es más vieja que el espejo actual ({previo.get('ultimo_dato')}, {previo.get('generado')}); usar --forzar")
    os.makedirs(destino, exist_ok=True)
    nuevo = tempfile.mkdtemp(prefix=".nuevo_", dir=destino)
    try:
        for n, b in archivos.items():
            ruta = os.path.join(nuevo, *n.split("/"))
            os.makedirs(os.path.dirname(ruta), exist_ok=True)
            with open(ruta, "wb") as f:
                f.write(b)
        # ponytail: entre los dos rename no hay espejo/ por microsegundos; el server (vigila cada 5 min) lo toparía una vez en un millón. Con renameat2 sería atómico de verdad.
        espejo, viejo = os.path.join(destino, "espejo"), os.path.join(destino, ".espejo_viejo")
        shutil.rmtree(viejo, ignore_errors=True)
        if os.path.isdir(espejo):
            os.rename(espejo, viejo)
        try:
            os.rename(nuevo, espejo)
        except OSError:
            if os.path.isdir(viejo):
                os.rename(viejo, espejo)
            raise
        shutil.rmtree(viejo, ignore_errors=True)
    finally:
        shutil.rmtree(nuevo, ignore_errors=True)
    if os.path.abspath(os.path.dirname(ruta_zip)) == os.path.abspath(entrada):
        os.makedirs(os.path.join(destino, "procesados"), exist_ok=True)
        os.replace(ruta_zip, os.path.join(destino, "procesados", os.path.basename(ruta_zip)))
    return dict(meta, archivos=len(archivos) - 1)


def _tabla(destino, nombre):
    try:
        with open(os.path.join(destino, "actual", nombre + ".csv"), encoding="utf-8", newline="") as f:
            return list(csv.DictReader(f))
    except OSError:
        return None


def resumen(destino):
    est = leer_estado(destino)
    if not est:
        raise Rechazo(f"no hay datos importados en {destino}/actual (correr importar)")
    out = {"estado": est, "indice": None, "indice_ypf": None}
    ind = _tabla(destino, "indice")
    if ind:
        dia = max(r["fecha"] for r in ind)
        out["indice"] = {"fecha": dia, "filas": [r for r in ind if r["fecha"] == dia and r["marca"] != "YPF" and r["indice"]]}
    ic = _tabla(destino, "indice_competencia")
    if ic:
        dia = max(r["fecha"] for r in ic)
        out["indice_ypf"] = {"fecha": dia, "filas": [r for r in ic if r["fecha"] == dia and r["indice"] and r["producto_id"].startswith("ypf-")]}
    return out


def texto_resumen(r):
    e = r["estado"]
    L = [f"Último dato: {e['ultimo_dato']}   Commit: {e['commit'] or 'sin dato'}   Generado: {e['generado']}   Importado: {e['importado']}",
         "Filas por tabla: " + ", ".join(f"{t}={n}" for t, n in e["filas"].items())]
    if r["indice"]:
        L += ["", f"Índice por marca (YPF = 100), {r['indice']['fecha']}:"]
        g = lambda x, k: x.get(k) or ""  # .get: el paquete real trae todas las columnas; el sintético del test, solo algunas
        L += [f"  {g(x, 'pais')} {g(x, 'segmento'):<8} {g(x, 'sae'):<7} {x['marca']:<14} indice {x['indice']:>6}  ({g(x, 'mediana_litro')} {g(x, 'moneda')}/L, n={g(x, 'n')})"
              for x in sorted(r["indice"]["filas"], key=lambda x: (g(x, "pais"), g(x, "segmento"), g(x, "sae"), x["marca"]))] or ["  (sin marcas con dato ese día)"]
    if r["indice_ypf"]:
        L += ["", f"Productos YPF frente a su competencia (competencia = 100), {r['indice_ypf']['fecha']}:"]
        L += [f"  {x['producto_id']:<42} indice {x['indice']:>6}  (n_ypf={x['n_ypf']}, n_comp={x['n_comp']})"
              for x in sorted(r["indice_ypf"]["filas"], key=lambda x: x["producto_id"])] or ["  (sin pares con dato ese día)"]
    return "\n".join(L)


def main(argv):
    if argv and argv[0] == "test":
        demo()
        return 0
    destino, forzar, js, url, pos, i = DESTINO, False, False, False, [], 1
    while i < len(argv):
        a = argv[i]
        if a == "--destino" and i + 1 < len(argv):
            destino, i = argv[i + 1], i + 1
        elif a == "--forzar":
            forzar = True
        elif a == "--url":
            url = True
        elif a == "--json":
            js = True
        else:
            pos.append(a)
        i += 1
    try:
        if argv and argv[0] == "importar" and len(pos) <= (0 if url else 1):
            if url:
                bajar(destino)
            e = importar(destino, pos[0] if pos else None, forzar)
            print(f"OK: último dato {e['ultimo_dato']}, commit {e['commit']}, {sum(e['filas'].values())} filas en {len(e['filas'])} tablas -> {destino}/actual")
            return 0
        if argv and argv[0] == "bajada" and len(pos) <= (0 if url else 1):
            if url:
                bajar(destino, SERVIDORES, "/api/bajada.zip", "entrada_bajada", "bajada-")
            e = importar_bajada(destino, pos[0] if pos else None, forzar)
            print(f"OK: último dato {e['ultimo_dato']}, commit {e['commit'] or 'sin dato'}, generada {e['generado']}, {e['archivos']} archivos -> {destino}/espejo")
            return 0
        if argv and argv[0] == "resumen" and not pos:
            r = resumen(destino)
            print(json.dumps(r, ensure_ascii=False, indent=1) if js else texto_resumen(r))
            return 0
    except Rechazo as e:
        print("RECHAZADO: " + str(e), file=sys.stderr)
        return 1
    print(__doc__, file=sys.stderr)
    return 2


def _zip(ruta, ultimo="2026-11-27", commit="abc123def456", cambiar=None, sin=None):
    """Zip sintético con el formato del paquete real (dos tablas, con BOM como el real)."""
    dic = "tabla,columna,tipo,unidad,descripcion,ejemplo\nprecios,fecha,fecha,,d,x\nprecios,precio,decimal,,d,1\nindice,fecha,fecha,,d,x\nindice,marca,texto,,d,x\nindice,indice,decimal,,d,1\n"
    cont = {"precios.csv": "fecha,precio\n2026-11-27,10\n", "indice.csv": f"fecha,marca,indice\n{ultimo},YPF,100\n{ultimo},Castrol,\"86,1\"\n",
            "diccionario.csv": dic, "LEEME.txt": f"Generado: 2026-11-27T19:00:00Z\nUltimo dato (ultima observacion de precio): {ultimo}\nCommit de datos servido: {commit}\n"}
    cont.update(cambiar or {})
    with zipfile.ZipFile(ruta, "w") as z:
        for n, t in cont.items():
            if n != sin:
                z.writestr(n, "﻿".encode("utf-8") + t.encode("utf-8"))
    return ruta


def _bzip(ruta, ultimo="2026-11-27", generado="2026-11-27T19:00:00Z", commit="abc123def456", extra=None, sin=None):
    """Bajada sintética con el formato de /api/bajada.zip (CSV tal cual, sin BOM) + bajada.json."""
    cont = {"data/obs/2026-11.csv": "fecha,precio\n2026-11-27,10\n", "data/fuentes.csv": "fecha,fuente\n2026-11-27,ml\n", "seed/productos.csv": "producto_id,marca\nypf-a,YPF\n",
            "bajada.json": json.dumps({"commit": commit, "ultimo_dato": ultimo, "generado": generado})}
    cont.update(extra or {})
    with zipfile.ZipFile(ruta, "w") as z:
        for n, t in cont.items():
            if n != sin:
                z.writestr(n, t)
    return ruta


def demo_bajada(base):
    import http.server, threading
    d = os.path.join(base, "dest_b")
    bz = lambda n, **k: _bzip(os.path.join(base, n), **k)
    leer = lambda: {os.path.relpath(os.path.join(r, f), d): open(os.path.join(r, f), "rb").read() for r, _, fs in os.walk(os.path.join(d, "espejo")) for f in fs}
    # buena: deja espejo/ con los archivos tal cual y bajada.json
    e = importar_bajada(d, bz("a.zip"))
    assert e["ultimo_dato"] == "2026-11-27" and e["commit"] == "abc123def456" and e["archivos"] == 3
    assert open(os.path.join(d, "espejo", "data", "obs", "2026-11.csv"), encoding="utf-8").read() == "fecha,precio\n2026-11-27,10\n" and leer_espejo(d)["generado"] == "2026-11-27T19:00:00Z"
    antes = leer()

    def rechaza(zip_, **k):
        try:
            importar_bajada(d, zip_, **k)
        except Rechazo:
            pass
        else:
            raise AssertionError("debió rechazar")
        assert leer() == antes and sorted(os.listdir(d)) == ["espejo"]  # espejo/ intacto y sin temporales
    rechaza(bz("b.zip", sin="bajada.json"))
    rechaza(bz("c.zip", sin="seed/productos.csv"))
    rechaza(bz("c2.zip", sin="data/fuentes.csv"))
    rechaza(bz("c3.zip", sin="data/obs/2026-11.csv"))
    rechaza(bz("c4.zip", extra={"bajada.json": "{roto"}))
    rechaza(bz("c5.zip", extra={"../afuera.csv": "x"}))  # ruta que se sale
    rechaza(bz("c6.zip", extra={".correo_local": "x"}))  # nada fuera de data/ y seed/
    open(os.path.join(base, "roto_b.zip"), "wb").write(b"PKbasura")
    rechaza(os.path.join(base, "roto_b.zip"))
    rechaza(bz("v.zip", ultimo="2026-11-20"))                                  # último dato más viejo
    rechaza(bz("v2.zip", generado="2026-11-27T18:00:00Z"))                     # mismo último dato, generada antes
    # reimportar la misma o una más nueva funciona; --forzar admite la vieja
    importar_bajada(d, bz("a2.zip"))
    assert importar_bajada(d, bz("n.zip", ultimo="2026-11-28", generado="2026-11-28T10:00:00Z", commit="1111111111111", extra={"data/obs/2026-12.csv": "fecha,precio\n2026-12-01,5\n"}))["archivos"] == 4
    assert leer_espejo(d)["ultimo_dato"] == "2026-11-28" and os.path.isfile(os.path.join(d, "espejo", "data", "obs", "2026-12.csv"))
    assert not os.path.exists(os.path.join(d, "espejo", "data", "obs", "2026-11-viejo.csv"))
    antes = leer()
    assert importar_bajada(d, bz("f.zip", ultimo="2026-11-20"), forzar=True)["ultimo_dato"] == "2026-11-20" and "data/obs/2026-12.csv" not in {k.split("espejo" + os.sep, 1)[1].replace(os.sep, "/") for k in leer()}
    importar_bajada(d, bz("n2.zip", ultimo="2026-11-28", generado="2026-11-28T10:00:00Z", commit="1111111111111", extra={"data/obs/2026-12.csv": "fecha,precio\n2026-12-01,5\n"}))
    antes = leer()
    # atómico: si falla el rename final, vuelve el espejo anterior entero
    real = os.rename
    def falla(a, b, *x):
        if os.path.basename(b) == "espejo" and os.path.basename(a).startswith(".nuevo_"):
            raise OSError("simulado")
        return real(a, b, *x)
    os.rename = falla
    try:
        importar_bajada(d, bz("z.zip", ultimo="2026-11-29", generado="2026-11-29T10:00:00Z"))
        raise AssertionError("debió fallar")
    except OSError:
        pass
    finally:
        os.rename = real
    assert leer() == antes and sorted(os.listdir(d)) == ["espejo"]
    # sin zip: toma el más nuevo de entrada_bajada/ y lo pasa a procesados/; vacío = rechazo por CLI
    os.makedirs(os.path.join(d, "entrada_bajada"))
    _bzip(os.path.join(d, "entrada_bajada", "p.zip"), ultimo="2026-11-30", generado="2026-11-30T09:00:00Z", commit="2222222222222")
    assert importar_bajada(d)["commit"] == "2222222222222" and os.listdir(os.path.join(d, "entrada_bajada")) == [] and os.listdir(os.path.join(d, "procesados")) == ["p.zip"]
    assert main(["bajada", "--destino", d]) == 1
    # --url: el primer servidor no responde, baja /api/bajada.zip del segundo y lo importa
    crudo = open(_bzip(os.path.join(base, "u.zip"), ultimo="2026-12-01", generado="2026-12-01T08:00:00Z", commit="3333333333333"), "rb").read()

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if self.path == "/api/bajada.zip" else 404)
            self.end_headers()
            self.wfile.write(crudo if self.path == "/api/bajada.zip" else b"")
        log_message = lambda *a: None
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        ruta = bajar(d, ["http://127.0.0.1:1", f"http://127.0.0.1:{srv.server_port}"], "/api/bajada.zip", "entrada_bajada", "bajada-")
        assert os.path.dirname(ruta) == os.path.join(d, "entrada_bajada") and importar_bajada(d)["ultimo_dato"] == "2026-12-01"
    finally:
        srv.shutdown()


def demo():
    assert argumentos(["bajada"], {"JOB_ARGUMENTS": "importar"}) == ["bajada"]
    assert argumentos([], {"JOB_ARGUMENTS": "bajada --url"}) == ["bajada", "--url"] and argumentos([], {}) == []
    base = tempfile.mkdtemp(prefix="cml_test_")
    try:
        d = os.path.join(base, "dest")
        zp = lambda n, **k: _zip(os.path.join(base, n), **k)
        # bueno, con BOM de entrada: sale sin BOM, con estado y copia histórica
        e = importar(d, zp("a.zip"))
        assert e["ultimo_dato"] == "2026-11-27" and e["commit"] == "abc123def456" and e["filas"] == {"precios": 1, "indice": 2}
        for n in ("precios.csv", "indice.csv", "diccionario.csv", "LEEME.txt", "estado.json"):
            assert not open(os.path.join(d, "actual", n), "rb").read().startswith((b"\xef\xbb\xbf", b"\xff\xfe")), n
        assert os.path.isfile(os.path.join(d, "historico", "2026-11-27_abc123def456", "indice.csv"))
        leer = lambda: {n: open(os.path.join(d, "actual", n), "rb").read() for n in os.listdir(os.path.join(d, "actual"))}
        antes = leer()

        def rechaza(zip_, **k):
            try:
                importar(d, zip_, **k)
            except Rechazo:
                pass
            else:
                raise AssertionError("debió rechazar")
            assert leer() == antes  # actual/ intacto
        rechaza(zp("b.zip", cambiar={"indice.csv": "fecha,indice,marca\n2026-11-28,100,YPF\n"}, ultimo="2026-11-28"))  # encabezado malo
        rechaza(zp("c.zip", sin="indice.csv", ultimo="2026-11-28"))  # tabla faltante
        rechaza(zp("d.zip", sin="LEEME.txt", ultimo="2026-11-28"))
        rechaza(zp("e.zip", ultimo="2026-11-20"))  # último dato viejo
        open(os.path.join(base, "roto.zip"), "wb").write(b"PK\x03\x04basura")
        rechaza(os.path.join(base, "roto.zip"))
        # viejo con --forzar entra
        assert importar(d, zp("f.zip", ultimo="2026-11-20", commit="0123456789ab"), forzar=True)["ultimo_dato"] == "2026-11-20"
        assert leer_estado(d)["ultimo_dato"] == "2026-11-20"
        # idempotente: reimportar el mismo no duplica filas ni carpetas
        importar(d, zp("g.zip")), importar(d, zp("g.zip"))
        assert leer_estado(d)["filas"] == {"precios": 1, "indice": 2}
        assert sorted(os.listdir(os.path.join(d, "historico"))) == ["2026-11-20_0123456789ab", "2026-11-27_abc123def456"]
        assert sorted(os.listdir(d)) == ["actual", "historico"]  # sin temporales
        # sin zip: toma el más nuevo de entrada/ y lo pasa a procesados/
        os.makedirs(os.path.join(d, "entrada"))
        _zip(os.path.join(d, "entrada", "p.zip"), ultimo="2026-11-28", commit="ffffffffffff")
        assert importar(d)["ultimo_dato"] == "2026-11-28" and os.listdir(os.path.join(d, "entrada")) == [] and os.listdir(os.path.join(d, "procesados")) == ["p.zip"]
        # resumen: marcas contra YPF=100 del último día
        r = resumen(d)
        assert r["indice"]["fecha"] == "2026-11-28" and [x["marca"] for x in r["indice"]["filas"]] == ["Castrol"] and r["indice_ypf"] is None
        assert "Castrol" in texto_resumen(r) and "2026-11-28" in texto_resumen(r)
        assert main(["importar", "--destino", d]) == 1  # entrada/ vacía
        # --url: el primer servidor no responde, baja del segundo a entrada/ e importa igual que a mano
        import http.server, threading
        crudo = open(_zip(os.path.join(base, "u.zip"), ultimo="2026-11-29", commit="eeeeeeeeeeee"), "rb").read()

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200 if self.path == "/api/bi/paquete.zip" else 404)
                self.end_headers()
                self.wfile.write(crudo if self.path == "/api/bi/paquete.zip" else b"")
            log_message = lambda *a: None
        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            ruta = bajar(d, ["http://127.0.0.1:1", f"http://127.0.0.1:{srv.server_port}"])
            assert os.path.dirname(ruta) == os.path.join(d, "entrada") and importar(d)["ultimo_dato"] == "2026-11-29"
            try:
                bajar(d, ["http://127.0.0.1:1"])
                raise AssertionError("debió rechazar")
            except Rechazo as e:
                assert "127.0.0.1:1" in str(e) and leer_estado(d)["ultimo_dato"] == "2026-11-29"
        finally:
            srv.shutdown()
        demo_bajada(base)
        print("OK")
    finally:
        shutil.rmtree(base, ignore_errors=True)


def argumentos(argv, env=os.environ):
    """En un Job de CML con Runtime PBJ los Arguments no llegan como argv, solo en JOB_ARGUMENTS."""
    import shlex
    return argv or shlex.split(env.get("JOB_ARGUMENTS", ""))


if __name__ == "__main__":
    sys.exit(main(argumentos(sys.argv[1:])))


# ---- Ejemplos (sin probar en CML) ----
# Spark: una tabla por CSV. Si los ejecutores no ven /home/cdsw, subir antes los CSV a HDFS/S3.
# from pyspark.sql import SparkSession
# spark = SparkSession.builder.appName("lubricantes").getOrCreate()
# for t in ["precios", "indice", "indice_competencia", "productos", "equivalencias", "fuentes", "provincias", "fx"]:
#     (spark.read.option("header", True).option("inferSchema", True)
#           .csv(f"file:///home/cdsw/lubricantes/actual/{t}.csv")
#           .write.mode("overwrite").saveAsTable(f"lub_{t}"))
# pandas:
# import pandas as pd
# precios = pd.read_csv("/home/cdsw/lubricantes/actual/precios.csv")
# indice = pd.read_csv("/home/cdsw/lubricantes/actual/indice.csv")
