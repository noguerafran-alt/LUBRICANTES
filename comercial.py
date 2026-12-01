#!/usr/bin/env python3
"""Mapa comercial: lee el CSV de puntos de la app YPF (estaciones y aeroplantas con coordenadas y métricas) que vive SOLO dentro de Cloudera CML.

    python comercial.py test

Contrato del archivo en docs/mapa-comercial.md. Nunca se inventa una ubicación: la fila que no cumple se descarta y se cuenta en `avisos`.
Los datos son internos de YPF: este módulo no los copia a ningún lado (ni git, ni bajada.zip, ni paquete.zip)."""
import csv
import io
import os
import re
import tempfile
import unicodedata
from datetime import datetime, timezone

LAT = (-56.0, -21.0)
LON = (-74.0, -53.0)
OBLIG = ("tipo", "id", "nombre", "lat", "lon")
RX_NUM = re.compile(r"[+-]?\d+(?:[.,]\d+)?")
RX_PER = re.compile(r"(\d{4})-(\d{2})(?:-(\d{2}))?")
NO_DISPONIBLE = {"disponible": False, "motivo": "Los datos comerciales se cargan solo en Cloudera"}
_cache = {}  # (ruta, mtime_ns, tamaño) → respuesta


def _sin_tildes(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))


def _col(s):
    return re.sub(r"\s+", "_", _sin_tildes(s.strip().lower()))


def numero(s):
    """'12.5', '12,5', '1.234,5', '1,234.5' → float; el último separador es el decimal, los repetidos son de miles. None si no es número."""
    s = s.strip().replace(" ", "")
    if "," in s and "." in s:
        dec = "," if s.rindex(",") > s.rindex(".") else "."
        s = s.replace("." if dec == "," else ",", "")
    elif s.count(",") > 1 or s.count(".") > 1:
        s = s.replace(",", "").replace(".", "")
    s = s.replace(",", ".")
    return float(s) if RX_NUM.fullmatch(s) else None


def tipo_de(s):
    t = _sin_tildes(s.strip().lower())
    return t if t in ("estacion", "aeroplanta") else "otro"


def _periodo_ok(p):
    m = RX_PER.fullmatch(p)
    if not m or not 1 <= int(m[2]) <= 12:
        return False
    return m[3] is None or 1 <= int(m[3]) <= 31


def parsear(texto):
    """Texto del CSV → respuesta de /api/comercial."""
    texto = texto.lstrip("﻿")
    cab = texto.split("\n", 1)[0]
    delim = ";" if cab.count(";") > cab.count(",") else ","
    filas = list(csv.reader(io.StringIO(texto), delimiter=delim))
    if not filas or not any(c.strip() for c in filas[0]):
        return {"disponible": False, "motivo": "El archivo está vacío"}
    cols = [_col(c) for c in filas[0]]
    falta = [c for c in OBLIG if c not in cols]
    if falta:
        return {"disponible": False, "motivo": "Falta la columna obligatoria: " + ", ".join(falta)}
    filas = [dict(zip(cols, r)) for r in filas[1:] if any(c.strip() for c in r)]
    extra = [c for c in cols if c not in OBLIG + ("provincia", "periodo") and c]
    metricas = [c for c in dict.fromkeys(extra)
                if any(f.get(c, "").strip() for f in filas) and all(not f.get(c, "").strip() or numero(f[c]) is not None for f in filas)]
    puntos, malas, avisos, tipos_raros, invertidas = [], {}, [], 0, 0
    por_periodos = "periodo" in cols

    def mala(motivo):
        malas[motivo] = malas.get(motivo, 0) + 1

    for f in filas:
        lat, lon = numero(f["lat"]), numero(f["lon"])
        if lat is None or lon is None:
            mala("lat o lon no numéricas"); continue
        if not (LAT[0] <= lat <= LAT[1] and LON[0] <= lon <= LON[1]):
            if LAT[0] <= lon <= LAT[1] and LON[0] <= lat <= LON[1]:
                lat, lon, invertidas = lon, lat, invertidas + 1
            else:
                mala("coordenadas fuera de Argentina"); continue
        if not f["id"].strip() or not f["nombre"].strip():
            mala("sin id o sin nombre"); continue
        per = f.get("periodo", "").strip()
        if por_periodos and not per:
            mala("sin período"); continue
        if per and not _periodo_ok(per):
            mala("período inválido"); continue
        if tipo_de(f["tipo"]) == "otro" and _sin_tildes(f["tipo"].strip().lower()) != "otro":
            tipos_raros += 1
        puntos.append({"tipo": tipo_de(f["tipo"]), "id": f["id"].strip(), "nombre": f["nombre"].strip(), "lat": lat, "lon": lon,
                       "provincia": f.get("provincia", "").strip(), "periodo": per,
                       "metricas": {c: numero(f[c]) for c in metricas if f.get(c, "").strip()},
                       "datos": {c: f[c].strip() for c in extra if c not in metricas and f.get(c, "").strip()}})
    if invertidas:
        avisos.append(f"{invertidas} filas tenían lat y lon invertidas: se dieron vuelta")
    if tipos_raros:
        avisos.append(f"{tipos_raros} filas con un tipo que no es estacion ni aeroplanta: quedaron como «otro»")
    avisos += [f"{n} filas descartadas: {m}" for m, n in malas.items()]
    if not puntos:
        return {"disponible": False, "motivo": "Ninguna fila del archivo tiene datos válidos", "avisos": avisos}
    return {"disponible": True, "puntos": puntos, "metricas": metricas, "periodos": sorted({p["periodo"] for p in puntos if p["periodo"]}), "avisos": avisos}


def leer(ruta):
    """Respuesta de /api/comercial para el archivo de LUB_COMERCIAL (cache por mtime). Sin variable o sin archivo, dice por qué: nunca un mapa relleno."""
    if not ruta:
        return NO_DISPONIBLE
    try:
        st = os.stat(ruta)
    except OSError:
        return {"disponible": False, "motivo": "Falta el archivo comercial/puntos.csv"}  # nombre relativo: una ruta local no sale por la API
    k = (ruta, st.st_mtime_ns, st.st_size)
    if k not in _cache:
        _cache.clear()
        try:
            with open(ruta, encoding="utf-8-sig") as f:
                r = parsear(f.read())
        except UnicodeDecodeError:
            r = {"disponible": False, "motivo": "El archivo no está en UTF-8"}
        except OSError:
            r = {"disponible": False, "motivo": "No se pudo leer el archivo comercial/puntos.csv"}
        _cache[k] = {**r, "archivo_mtime": datetime.fromtimestamp(st.st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    return _cache[k]


def demo():
    assert [numero(x) for x in ("12.5", "12,5", "1.234,5", "1,234.5", "1.234.567", "-34.603", "-34,6", "abc", "", "1e3")] == [12.5, 12.5, 1234.5, 1234.5, 1234567.0, -34.603, -34.6, None, None, None]
    assert [tipo_de(x) for x in ("Estación", "ESTACION", "Aeroplanta", "otro", "kiosco", "")] == ["estacion", "estacion", "aeroplanta", "otro", "otro", "otro"]
    base = "tipo,id,nombre,lat,lon,provincia,periodo,litros,canal\n"
    r = parsear("﻿" + base + "Estación,E1,Uno,-34.60,-58.38,CABA,2026-01,1000,propia\nAeroplanta,A1,Dos,-31.4,-64.2,Córdoba,2026-02-15,\"2.500,5\",\n")
    assert r["disponible"] and r["metricas"] == ["litros"] and r["periodos"] == ["2026-01", "2026-02-15"]   # BOM, coma decimal entre comillas, período AAAA-MM-DD
    p = r["puntos"]
    assert p[0]["tipo"] == "estacion" and p[0]["metricas"] == {"litros": 1000.0} and p[0]["datos"] == {"canal": "propia"}   # número = métrica, texto = dato de ficha
    assert p[1]["metricas"] == {"litros": 2500.5} and p[1]["datos"] == {} and not r["avisos"]
    r = parsear("tipo;id;nombre;lat;lon;ventas\nestacion;E1;Uno;-34,60;-58,38;1.234,5\n")   # separador ; y decimales con coma
    assert r["puntos"][0]["lat"] == -34.6 and r["puntos"][0]["metricas"] == {"ventas": 1234.5} and r["periodos"] == []
    r = parsear(base + "estacion,E1,Uno,-58.38,-34.60,,2026-01,1,\n")   # invertidas: se dan vuelta con aviso
    assert r["puntos"][0]["lat"] == -34.6 and r["puntos"][0]["lon"] == -58.38 and any("invertidas" in a for a in r["avisos"])
    r = parsear(base + "estacion,E1,Ok,-34.6,-58.4,,2026-01,1,\nestacion,E2,Madrid,40.4,-3.7,,2026-01,1,\nestacion,E3,Sin,x,y,,2026-01,1,\nestacion,E4,Mes13,-34.6,-58.4,,2026-13,1,\nestacion,E5,SinPer,-34.6,-58.4,,,1,\nkiosco,E6,Raro,-34.6,-58.4,,2026-01,1,\n")
    assert [x["id"] for x in r["puntos"]] == ["E1", "E6"] and r["puntos"][1]["tipo"] == "otro"   # nunca se inventa ubicación ni período
    for m in ("fuera de Argentina", "no numéricas", "período inválido", "sin período", "quedaron como «otro»"):
        assert any(m in a for a in r["avisos"]), m
    r = parsear(base + "estacion,E1,Uno,-34.6,-58.4,,2026-01,1,\nestacion,E2,Dos,-34.6,-58.4,,2026-01,mucho,\n")   # un valor no numérico: toda la columna es dato
    assert r["metricas"] == [] and r["puntos"][1]["datos"]["litros"] == "mucho"
    r = parsear("tipo,id,nombre,lat\nestacion,E1,Uno,-34\n")
    assert not r["disponible"] and "lon" in r["motivo"]
    assert not parsear("")["disponible"] and not parsear(base + "estacion,E1,Madrid,40,-3,,2026-01,1,\n")["disponible"]
    assert leer(None) == NO_DISPONIBLE and "comercial/puntos.csv" in leer("/no/existe.csv")["motivo"] and "/no/" not in leer("/no/existe.csv")["motivo"]
    with tempfile.TemporaryDirectory() as d:
        ruta = os.path.join(d, "p.csv")
        with open(ruta, "w", encoding="utf-8") as f:
            f.write(base + "estacion,E1,Uno,-34.6,-58.4,,2026-01,1,\n")
        a = leer(ruta)
        assert a["disponible"] and a["archivo_mtime"].endswith("Z") and leer(ruta) is a   # cache por mtime
        with open(ruta, "wb") as f:
            f.write(b"\xff\xfe\x00")
        assert "UTF-8" in leer(ruta)["motivo"]
    print("OK")


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["test"]:
        sys.exit(demo())
    print(__doc__)
