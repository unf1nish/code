#!/usr/bin/env python3
"""Recolecta los itinerarios de buques de cada puerto y genera eta.json."""
import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
from bs4 import BeautifulSoup

SALIDA = Path(__file__).resolve().parent.parent / "eta.json"
BOGOTA = timezone(timedelta(hours=-5))
AHORA = datetime.now(BOGOTA).replace(tzinfo=None)
DIAS_HISTORIA = 10  # no se guardan arribos más antiguos que esto

# Cartagena: parámetro ter= de la URL. CNR = Contecar, SPC = Sociedad Portuaria (SPRC).
# Ojo: un ter desconocido NO da error, el sitio responde con la lista de SPRC.
CARTAGENA = {"CNR": "Cartagena - Contecar", "SPC": "Cartagena - SPRC"}

sesion = requests.Session()
sesion.headers["User-Agent"] = "consulta-eta/1.0 (+https://github.com/unf1nish/code)"


class Parcial(Exception):
    """Se leyó una parte de la lista antes de que el sitio dejara de responder."""

    def __init__(self, buques, causa):
        super().__init__(causa)
        self.buques = buques


def pedir(url, **kw):
    r = sesion.get(url, timeout=40, **kw)
    r.raise_for_status()
    return r


def limpio(texto):
    return re.sub(r"\s+", " ", texto or "").strip()


def fecha(texto):
    """'23/12/2026 - 15:30', '23/12/2026 13:00' o '28/12/2026 4.00 PM' -> ISO local."""
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})(?:\D+?(\d{1,2})[:.](\d{2})\s*([AP]M)?)?", texto or "", re.I)
    if not m:
        return None
    d, mes, a, h, mi, ampm = m.groups()
    h, mi = int(h or 0), int(mi or 0)
    if ampm:
        h = h % 12 + (12 if ampm.upper() == "PM" else 0)
    try:
        return datetime(int(a), int(mes), int(d), h, mi).isoformat(timespec="minutes")
    except ValueError:
        return None


def registro(puerto, buque, eta, etd=None, estado="Anunciado", viaje="", linea="", servicio=""):
    return {"puerto": puerto, "buque": limpio(buque), "eta": eta, "etd": etd, "estado": estado,
            "viaje": limpio(viaje), "linea": limpio(linea), "servicio": limpio(servicio)}


def filas_con_encabezado(tabla):
    """Convierte una tabla HTML en diccionarios {ENCABEZADO: valor}."""
    filas = tabla.find_all("tr")
    if not filas:
        return []
    cab = [limpio(c.get_text(" ")).upper() for c in filas[0].find_all(["th", "td"])]
    salida = []
    for tr in filas[1:]:
        celdas = [limpio(c.get_text(" ")) for c in tr.find_all("td")]
        if len(celdas) == len(cab):
            salida.append(dict(zip(cab, celdas)))
    return salida


def puerto_antioquia():
    html = pedir("https://www.puertoantioquia.com.co/en/situacion").content
    tablas = BeautifulSoup(html, "lxml").select("table.port-table")
    if len(tablas) != 3:
        raise ValueError(f"se esperaban 3 tablas y hay {len(tablas)}")
    res = []
    for tabla, estado in zip(tablas, ["Anunciado", "Atracado", "Zarpado"]):
        for f in filas_con_encabezado(tabla):
            res.append(registro("Urabá - Puerto Antioquia", f.get("VESSEL"), fecha(f.get("ETA")),
                                fecha(f.get("ETD")), estado, f.get("VOYAGE"), f.get("AGENCY"), f.get("SERVICE")))
    return res


def filas_cartagena(html):
    """El HTML de Cartagena no cierra filas ni celdas, así que se parte por etiquetas."""
    m = re.search(r"<table[^>]*class=['\"]tbSumm['\"][^>]*>(.*?)(?:</table>|$)", html, re.I | re.S)
    if not m:
        raise ValueError("no se encontró la tabla de naves")
    filas = []
    for tr in re.split(r"<tr\b[^>]*>", m.group(1), flags=re.I)[1:]:
        celdas = [limpio(BeautifulSoup(c, "lxml").get_text(" "))
                  for c in re.split(r"<td\b[^>]*>", tr, flags=re.I)[1:]]
        if len(celdas) == 5:  # UVI, nave, ETA, ETD, agencia
            filas.append(celdas)
    return filas


def cartagena(ter):
    base = "https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario"
    res, inicio, siguiente = [], 0, 21
    for _ in range(15):  # 20 naves por página
        time.sleep(15)  # pausa entre consultas para no cargar el sitio
        try:
            r = pedir(f"{base}?openagent&L=S&i={inicio}&tip=2&O=E&ter={ter}")
            r.encoding = "windows-1252"
            filas = filas_cartagena(r.text)
        except Exception as e:
            if res:
                raise Parcial(res, str(e))
            raise
        for uvi, nave, eta, etd, agencia in filas:
            res.append(registro(CARTAGENA[ter], nave, fecha(eta), fecha(etd), "Anunciado", uvi, agencia))
        # Solo se sigue si el sitio muestra el botón "siguiente" hacia esa página.
        if not filas or f"i={siguiente}&tip=2" not in r.text:
            break
        inicio, siguiente = siguiente, siguiente + 20
    return res


def aguadulce():
    html = pedir("https://www.puertoaguadulce.com/programacion-de-buques/").content
    estados = {"ANUNCIADO": "Anunciado", "CONFIRMADO": "Confirmado",
               "CANCELADO": "Cancelado", "ZARPADO": "Zarpado"}
    res = []
    for tabla in BeautifulSoup(html, "lxml").find_all("table"):
        for f in filas_con_encabezado(tabla):
            if "VESSEL NAME" not in f:
                continue
            fase = f.get("PHASE", "")
            res.append(registro("Buenaventura - Aguadulce", f["VESSEL NAME"], fecha(f.get("ETA")),
                                fecha(f.get("ETD")), estados.get(fase.upper(), fase),
                                f.get("I/B VYG"), f.get("LINE"), f.get("SERVICE NAME")))
    return res


def utc_a_local(texto):
    if not texto:
        return None
    dt = datetime.strptime(texto, "%Y-%m-%dT%H:%M:%S.%f%z").astimezone(BOGOTA)
    return dt.replace(tzinfo=None).isoformat(timespec="minutes")


def sprbun():
    base = "https://portaln4.sprbun.com/portal/externalapi/situacion-portuaria/"
    res = []
    for ruta, estado in [("motonaves", "Atracado"), ("proximas", "Anunciado")]:
        for pagina in range(20):
            j = pedir(base + ruta, params={"page": pagina, "size": 100},
                      headers={"Accept": "application/json"}).json()
            for v in j["content"]:
                if re.search(r"PRUEBA|DUMMY", v["vesselName"], re.I):  # registros de prueba del puerto
                    continue
                # Algunas líneas vienen como códigos internos numéricos: se omiten.
                lineas = ", ".join(x for x in v.get("lines") or [] if not x.isdigit())
                res.append(registro("Buenaventura - SPRBUN", v["vesselName"], utc_a_local(v.get("eta")),
                                    None, estado, "", lineas, v.get("serviceId")))
            if j.get("last", True):
                break
    return res


FUENTES = {
    "antioquia": puerto_antioquia,
    "contecar": lambda: cartagena("CNR"),
    "sprc": lambda: cartagena("SPC"),
    "aguadulce": aguadulce,
    "sprbun": sprbun,
}


def vigente(r, limite):
    return bool(r["buque"] and r["eta"] and r["eta"] >= limite)


def main():
    anterior = json.loads(SALIDA.read_text("utf-8")) if SALIDA.exists() else {"fuentes": {}}
    limite = (AHORA - timedelta(days=DIAS_HISTORIA)).isoformat(timespec="minutes")
    fuentes, ok = {}, 0
    for clave, funcion in FUENTES.items():
        previo = anterior["fuentes"].get(clave, {})
        try:
            crudos = funcion()
            if not crudos:
                raise ValueError("la página no devolvió ningún buque")
            fuentes[clave] = {"actualizado": AHORA.isoformat(timespec="minutes"), "error": None,
                              "buques": [r for r in crudos if vigente(r, limite)]}
            ok += 1
        except Parcial as e:
            fuentes[clave] = {"actualizado": AHORA.isoformat(timespec="minutes"), "error": str(e)[:200],
                              "parcial": True, "buques": [r for r in e.buques if vigente(r, limite)]}
            ok += 1
        except Exception as e:  # un puerto caído no debe borrar los demás
            fuentes[clave] = {"actualizado": previo.get("actualizado"), "error": str(e)[:200],
                              "buques": previo.get("buques", [])}
        f = fuentes[clave]
        print(f"{clave}: {len(f['buques'])} buques" + (f"  ERROR: {f['error']}" if f["error"] else ""))
    SALIDA.write_text(json.dumps({"fuentes": fuentes}, ensure_ascii=False, indent=1), "utf-8")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
