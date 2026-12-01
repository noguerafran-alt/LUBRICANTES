#!/usr/bin/env python3
"""Sube el CSV de la Task de Grok a POST /api/cargar con el usuario de rol `carga`. Solo stdlib.

    python tools/cargar_grok.py <archivo.csv | -> [--url URL]
    python tools/cargar_grok.py test

Credenciales: env LUB_CARGA_USUARIO / LUB_CARGA_CONTRASENA o archivo `.carga_local` en la raíz del repo
(JSON {"usuario","contrasena","url"?}). Nunca por línea de comandos; ni la contraseña ni la cookie se imprimen.
URL por defecto: https://lubricantes-ypf.onrender.com (HTTPS obligatorio salvo loopback). Sale con código != 0 si la carga no fue ok."""
import json, os, sys, threading, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

URL = "https://lubricantes-ypf.onrender.com"
RAIZ = Path(__file__).resolve().parent.parent


def credenciales(raiz=RAIZ, env=None):
    env = os.environ if env is None else env
    u, c, url = env.get("LUB_CARGA_USUARIO"), env.get("LUB_CARGA_CONTRASENA"), None
    arch = Path(raiz) / ".carga_local"
    if not (u and c) and arch.is_file():
        try:
            d = json.loads(arch.read_text(encoding="utf-8"))
            u, c, url = d.get("usuario"), d.get("contrasena"), d.get("url")
        except (ValueError, AttributeError):
            sys.exit("`.carga_local` no es un JSON válido {usuario, contrasena, url?}")
    if not (u and c):
        sys.exit("faltan credenciales: env LUB_CARGA_USUARIO y LUB_CARGA_CONTRASENA, o el archivo .carga_local")
    return u, c, url


def url_valida(url):
    p = urlsplit(url)
    if p.scheme != "https" and not (p.scheme == "http" and p.hostname in ("127.0.0.1", "localhost", "::1")):
        sys.exit("la URL tiene que ser https (http solo en loopback)")
    return url.rstrip("/")


def post(url, cuerpo, tipo, cookie=None):
    h = {"Content-Type": tipo, **({"Cookie": cookie} if cookie else {})}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=cuerpo, method="POST", headers=h), timeout=120) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()
    except OSError as e:
        sys.exit(f"no se pudo conectar: {type(e).__name__}")


def cargar(csv_bytes, url, usuario, clave):
    """-> (código HTTP de la carga, dict de la respuesta). Sale del proceso si el login falla."""
    url = url_valida(url)
    st, hd, _ = post(url + "/login", json.dumps({"usuario": usuario, "contrasena": clave}).encode(), "application/json")
    if st == 429:
        sys.exit("demasiados fallos de login: esa IP quedó bloqueada un rato, probá más tarde")
    ck = next((v.split(";")[0] for k, v in hd.items() if k.lower() == "set-cookie" and v.startswith("lub_sesion=")), None)
    if st != 200 or not ck:
        sys.exit(f"login rechazado (HTTP {st})")
    st, _, cuerpo = post(url + "/api/cargar", csv_bytes, "text/csv", ck)
    try:
        return st, json.loads(cuerpo)
    except ValueError:
        return st, {"ok": False, "error": f"respuesta no JSON (HTTP {st})"}


def main(argv):
    url, args = None, []
    it = iter(argv)
    for a in it:
        if a == "--url":
            url = next(it, None)
        else:
            args.append(a)
    if len(args) != 1 or (argv and "--url" in argv and not url):
        sys.exit(__doc__)
    datos = sys.stdin.buffer.read() if args[0] == "-" else Path(args[0]).read_bytes()
    usuario, clave, url_arch = credenciales()
    st, resp = cargar(datos, url or url_arch or URL, usuario, clave)
    print(json.dumps(resp, ensure_ascii=False, indent=2))
    return 0 if st == 200 and resp.get("ok") else 1


def demo():
    import tempfile

    class H(BaseHTTPRequestHandler):
        log_message = lambda *a: None

        def responder(self, st, d, extra=()):
            b = json.dumps(d).encode()
            self.send_response(st)
            for k, v in extra:
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_POST(self):
            cuerpo = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if self.path == "/login":
                d = json.loads(cuerpo)
                if d["usuario"] == "BLOQ":
                    return self.responder(429, {"error": "x"})
                if (d["usuario"], d["contrasena"]) != ("GROK", "secreta"):
                    return self.responder(401, {"error": "x"})
                return self.responder(200, {"rol": "carga"}, [("Set-Cookie", "lub_sesion=abc; HttpOnly")])
            if self.headers.get("Cookie") != "lub_sesion=abc" or self.headers.get("Content-Type") != "text/csv":
                return self.responder(401, {"error": "sin sesión"})
            self.responder(200, {"ok": True, "recibido": cuerpo.decode()})

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_port}"
    assert cargar(b"a,b\n1,2\n", base, "GROK", "secreta") == (200, {"ok": True, "recibido": "a,b\n1,2\n"})
    for u, c in (("GROK", "mala"), ("BLOQ", "x")):   # login malo y 429: sale con mensaje, sin cargar
        try:
            cargar(b"x", base, u, c)
            assert False
        except SystemExit as e:
            assert "secreta" not in str(e) and ("429" not in str(e)) and (u != "BLOQ" or "demasiados" in str(e))
    for mala in ("http://ejemplo.com", "ftp://x"):
        try:
            url_valida(mala)
            assert False
        except SystemExit:
            pass
    assert url_valida("https://x.com/") == "https://x.com" and url_valida("http://localhost:8080") == "http://localhost:8080"
    with tempfile.TemporaryDirectory() as td:
        assert credenciales(td, {"LUB_CARGA_USUARIO": "U", "LUB_CARGA_CONTRASENA": "C"}) == ("U", "C", None)
        (Path(td) / ".carga_local").write_text('{"usuario":"A","contrasena":"B","url":"https://z"}')
        assert credenciales(td, {}) == ("A", "B", "https://z")
        (Path(td) / ".carga_local").unlink()
        try:
            credenciales(td, {})
            assert False
        except SystemExit:
            pass
    srv.shutdown()
    print("OK")


if __name__ == "__main__":
    if sys.argv[1:2] == ["test"]:
        demo()
    else:
        sys.exit(main(sys.argv[1:]))
