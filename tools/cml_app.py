#!/usr/bin/env python3
"""Lanzador de la Application de Cloudera CML: sirve la página LUBRICANTES con los datos de DIR/espejo/ (lo deja `cml_paquete.py bajada`).

    python tools/cml_app.py test
    python tools/cml_app.py        # script de la Application; CML da el puerto en CDSW_APP_PORT y hace de proxy

DIR = env LUB_DESTINO o /home/cdsw/lubricantes. Pide el mismo login que el celu (usuarios de seed/usuarios.csv del código subido; LUB_SESION_SECRETO fija el secreto de las cookies, si falta se sortea uno por arranque). La carga POST no existe y la página no muestra Grok ni la pestaña Cargar (LUB_MODO=cloudera). Escucha solo en 127.0.0.1.
Recarga sola cuando una bajada nueva cambia espejo/bajada.json (cada LUB_RECARGA_MIN minutos, 5 por defecto)."""
import os, sys

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DESTINO = os.environ.get("LUB_DESTINO", "/home/cdsw/lubricantes")


def preparar(env=os.environ):
    """Fija el entorno del server y devuelve la carpeta de datos; sale con mensaje si todavía no hay ninguna bajada importada."""
    espejo = os.path.join(env.get("LUB_DESTINO", DESTINO), "espejo")
    if not os.path.isfile(os.path.join(espejo, "bajada.json")):
        sys.exit(f"Todavía no hay datos en {espejo}.\nSubí /api/bajada.zip (bajado del celu o de Render) a {os.path.dirname(espejo)}/entrada_bajada/ "
                 f"y corré: python tools/cml_paquete.py bajada --destino {os.path.dirname(espejo)}")
    if env.get("CDSW_APP_PORT"):
        env["PORT"] = env["CDSW_APP_PORT"]
    env["LUB_DATOS"] = espejo
    env["LUB_MODO"] = "cloudera"  # server.modo_cloudera(): la página no nombra a Grok y no tiene la pestaña Cargar
    env["LUB_COMERCIAL"] = os.path.join(env.get("LUB_DESTINO", DESTINO), "comercial", "puntos.csv")  # datos internos de la app YPF: fuera de espejo/ (se pisa con cada bajada) y de git
    env.setdefault("LUB_RECARGA_MIN", "5")
    for k in ("GH_CARGA_TOKEN", "RENDER"):  # sin token de commit ni modo Render (0.0.0.0): la app es solo lectura y loopback; el login sí queda (LUB_SESION_SECRETO)
        env.pop(k, None)
    return espejo


def demo():
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        env = {"LUB_DESTINO": d, "CDSW_APP_PORT": "8123", "GH_CARGA_TOKEN": "x", "RENDER": "1", "LUB_SESION_SECRETO": "s"}
        try:
            preparar(env)
            raise AssertionError("debió salir sin espejo")
        except SystemExit as e:
            assert "entrada_bajada" in str(e) and "cml_paquete.py bajada" in str(e)
        os.makedirs(os.path.join(d, "espejo"))
        open(os.path.join(d, "espejo", "bajada.json"), "w").write("{}")
        assert preparar(env) == os.path.join(d, "espejo")
        assert env == {"LUB_DESTINO": d, "CDSW_APP_PORT": "8123", "PORT": "8123", "LUB_DATOS": os.path.join(d, "espejo"), "LUB_MODO": "cloudera", "LUB_COMERCIAL": os.path.join(d, "comercial", "puntos.csv"), "LUB_RECARGA_MIN": "5", "LUB_SESION_SECRETO": "s"}, env   # el secreto de sesión sobrevive
        env2 = {"LUB_DESTINO": d, "LUB_RECARGA_MIN": "1"}
        preparar(env2)
        assert "PORT" not in env2 and env2["LUB_RECARGA_MIN"] == "1"
    print("OK")


if __name__ == "__main__":
    if sys.argv[1:] == ["test"]:
        sys.exit(demo())
    preparar()
    sys.path.insert(0, RAIZ)
    import server
    server.main()
