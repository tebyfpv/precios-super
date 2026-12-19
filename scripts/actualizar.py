#!/usr/bin/env python3
"""Descarga el dataset oficial SEPA (Precios Claros), filtra Día/Coto/Carrefour
dentro de la zona de config.json y genera app/data/precios.json para la app.

Solo usa la biblioteca estándar de Python.

Uso:
  python3 scripts/actualizar.py --historial datos/historial.json.gz --salida app/data
  python3 scripts/actualizar.py --zip archivo_local.zip ...   (sin descargar)
"""
import argparse
import collections
import csv
import datetime as dt
import gzip
import io
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.request
import zipfile

CKAN = "https://datos.produccion.gob.ar/api/3/action/package_show?id=sepa-precios"
UA = {"User-Agent": "precios-super/1.0"}
AR_TZ = dt.timezone(dt.timedelta(hours=-3))

csv.field_size_limit(10_000_000)


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- descarga
def con_reintentos(fn, *a, intentos=4):
    """El portal oficial a veces tarda o corta: reintenta con espera creciente."""
    import time
    for i in range(intentos):
        try:
            return fn(*a)
        except Exception as e:  # noqa: BLE001
            if i == intentos - 1:
                raise
            espera = 30 * (i + 1)
            log(f"Falló ({e}); reintento en {espera} s")
            time.sleep(espera)


def ultimo_recurso():
    req = urllib.request.Request(CKAN, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        pkg = json.load(r)["result"]
    zips = [x for x in pkg["resources"] if (x.get("url") or "").lower().endswith(".zip")]
    if not zips:
        raise SystemExit("No encontré archivos .zip en el dataset SEPA")
    zips.sort(key=lambda x: x.get("last_modified") or x.get("created") or "", reverse=True)
    return zips[0]


def descargar(url, destino):
    log("Descargando", url)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=600) as r, open(destino, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    log("Descargado:", os.path.getsize(destino) // (1 << 20), "MB")


# ---------------------------------------------------------------- lectura SEPA
def norm_col(c):
    return c.strip().lstrip("\ufeff").lower()


def leer_csv(fh):
    """Lee un CSV SEPA (separado por '|'); ignora líneas de pie ('Última actualización')."""
    txt = io.TextIOWrapper(fh, encoding="utf-8-sig", errors="replace", newline="")
    rd = csv.reader(txt, delimiter="|")
    try:
        cab = [norm_col(c) for c in next(rd)]
    except StopIteration:
        return
    n = len(cab)
    for fila in rd:
        if len(fila) < n - 2:
            continue
        yield dict(zip(cab, (v.strip() for v in fila)))


def paquetes(zip_path, tmpdir):
    """Devuelve paquetes {nombre_csv: abridor} agrupando por carpeta,
    abriendo zips anidados si los hay."""
    salida = []

    def agrupar(zf, etiqueta):
        grupos = collections.defaultdict(dict)
        for info in zf.infolist():
            nombre = info.filename
            base = os.path.basename(nombre).lower()
            if base.endswith(".zip"):
                destino = os.path.join(tmpdir, f"{len(os.listdir(tmpdir))}.zip")
                with zf.open(info) as src, open(destino, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                try:
                    interno = zipfile.ZipFile(destino)
                except zipfile.BadZipFile:
                    log("  zip interno dañado:", nombre)
                    continue
                agrupar(interno, nombre)
            elif base in ("comercio.csv", "sucursales.csv", "productos.csv"):
                grupos[(etiqueta, os.path.dirname(nombre))][base] = (lambda zf=zf, info=info: zf.open(info))
        for clave, archivos in grupos.items():
            if {"comercio.csv", "sucursales.csv", "productos.csv"} <= archivos.keys():
                salida.append((clave, archivos))

    agrupar(zipfile.ZipFile(zip_path), "")
    return salida


def num(v):
    if v is None:
        return None
    v = v.strip().replace("$", "").replace(" ", "")
    if not v:
        return None
    if "," in v and "." in v:
        v = v.replace(".", "").replace(",", ".")
    else:
        v = v.replace(",", ".")
    try:
        x = float(v)
    except ValueError:
        return None
    return x if x > 0 else None


def clave_cadena(texto, cadenas):
    t = texto.lower()
    for k, c in cadenas.items():
        if re.search(c["patron"], t):
            return k
    return None


def cod_limpio(c):
    c = re.sub(r"\D", "", c or "")
    return c.lstrip("0") or c


# ---------------------------------------------------------------- proceso
def procesar(zip_path, cfg):
    zona, cadenas = cfg["zona"], cfg["cadenas"]
    sucursales = []          # lista final
    idx_suc = {}             # (comercio, bandera, sucursal) -> índice
    suc_por_cadena = collections.defaultdict(list)
    # productos[pid] = {"d","m","q","e", "precios": {cadena: {idx: (precio, leyenda, precio_promo)}}}
    productos = {}

    with tempfile.TemporaryDirectory() as tmp:
        for (etq, carpeta), arch in paquetes(zip_path, tmp):
            with arch["comercio.csv"]() as fh:
                filas = list(leer_csv(fh))
            # Si una bandera de la empresa coincide (ej. "Hipermercado Carrefour"), se toman
            # todas sus banderas (Market, Express...), que a veces no repiten el nombre.
            por_empresa = {}
            for c in filas:
                texto = " ".join([c.get("comercio_bandera_nombre", ""), c.get("comercio_razon_social", "")])
                k = clave_cadena(texto, cadenas)
                if k:
                    por_empresa[c.get("id_comercio")] = k
            banderas = {}
            for c in filas:
                k = por_empresa.get(c.get("id_comercio"))
                if k:
                    banderas[(c.get("id_comercio"), c.get("id_bandera"))] = (k, c.get("comercio_bandera_nombre") or "")
            if not banderas:
                continue
            log("Procesando", etq or carpeta, "->", {v[1] for v in banderas.values()})

            locales = {}
            with arch["sucursales.csv"]() as fh:
                for s in leer_csv(fh):
                    b = banderas.get((s.get("id_comercio"), s.get("id_bandera")))
                    if not b:
                        continue
                    try:
                        lat = float(s.get("sucursales_latitud", "").replace(",", "."))
                        lon = float(s.get("sucursales_longitud", "").replace(",", "."))
                    except ValueError:
                        continue
                    if not (zona["lat_min"] <= lat <= zona["lat_max"] and zona["lon_min"] <= lon <= zona["lon_max"]):
                        continue
                    clave = (s["id_comercio"], s["id_bandera"], s["id_sucursal"])
                    if clave in idx_suc:
                        locales[clave] = idx_suc[clave]
                        continue
                    i = len(sucursales)
                    idx_suc[clave] = locales[clave] = i
                    calle = " ".join(x for x in [s.get("sucursales_calle", ""), s.get("sucursales_numero", "")] if x)
                    sucursales.append({
                        "c": b[0], "b": b[1].strip(), "n": s.get("sucursales_nombre", "").strip(),
                        "dir": calle.strip().title(), "barrio": s.get("sucursales_barrio", "").strip().title(),
                        "lat": round(lat, 6), "lon": round(lon, 6),
                    })
                    suc_por_cadena[b[0]].append(i)
            if not locales:
                continue
            log("  sucursales en zona:", len(locales))

            n = 0
            with arch["productos.csv"]() as fh:
                for p in leer_csv(fh):
                    clave = (p.get("id_comercio"), p.get("id_bandera"), p.get("id_sucursal"))
                    i = locales.get(clave)
                    if i is None:
                        continue
                    precio = num(p.get("productos_precio_lista"))
                    if precio is None:
                        continue
                    cad = sucursales[i]["c"]
                    idp = (p.get("id_producto") or "").strip()
                    es_ean = (p.get("productos_ean") or "").strip() in ("1", "true", "True") and idp.isdigit()
                    pid = cod_limpio(idp) if es_ean else f"{cad}:{idp}"
                    prod = productos.get(pid)
                    if prod is None:
                        cant = (p.get("productos_cantidad_presentacion") or "").strip()
                        um = (p.get("productos_unidad_medida_presentacion") or "").strip()
                        prod = productos[pid] = {
                            "d": (p.get("productos_descripcion") or "").strip(),
                            "m": (p.get("productos_marca") or "").strip(),
                            "q": f"{cant} {um}".strip(),
                            "e": 1 if es_ean else 0,
                            "precios": collections.defaultdict(dict),
                        }
                    # cada cadena nombra distinto (Día abrevia): se guardan todos para buscar
                    prod.setdefault("nombres", set()).add(((p.get("productos_descripcion") or "").strip(), (p.get("productos_marca") or "").strip()))
                    leyenda = (p.get("productos_leyenda_promo1") or "").strip()
                    promo = num(p.get("productos_precio_unitario_promo1"))
                    prod["precios"][cad][i] = (round(precio, 2), leyenda, round(promo, 2) if promo else None)
                    n += 1
            log("  precios:", n)
    return sucursales, suc_por_cadena, productos


def moda(valores):
    return collections.Counter(valores).most_common(1)[0][0]


def compactar(sucursales, suc_por_cadena, productos):
    """Por cadena guarda la moda del precio + excepciones por sucursal,
    y qué sucursales tienen o no el producto (lo que ocupe menos)."""
    salida = []
    modas = {}
    for pid, prod in productos.items():
        pc = {}
        for cad, por_suc in prod["precios"].items():
            m = moda([v[0] for v in por_suc.values()])
            promos = [(v[1], v[2]) for v in por_suc.values() if v[1]]
            promo = moda(promos) if promos else ("", None)
            reg = {"m": m}
            x = {str(i): v[0] for i, v in por_suc.items() if v[0] != m}
            if x:
                reg["x"] = x
            todas = suc_por_cadena[cad]
            faltan = [i for i in todas if i not in por_suc]
            if len(faltan) <= len(por_suc):
                if faltan:
                    reg["n"] = faltan
            else:
                reg["s"] = sorted(por_suc)
            if promo[0]:
                reg["pl"] = promo[0]
                if promo[1]:
                    reg["pp"] = promo[1]
                con = sorted(i for i, v in por_suc.items() if (v[1], v[2]) == promo)
                if len(con) < len(por_suc):
                    reg["ps"] = con  # sucursales donde rige la promo
            pc[cad] = reg
            modas[(pid, cad)] = m
        nombres = sorted(prod.get("nombres") or {(prod["d"], prod["m"])}, key=lambda x: -len(x[0] + x[1]))
        d, m = nombres[0]
        reg = {"i": pid, "d": d, "m": m, "q": prod["q"], "e": prod["e"], "p": pc}
        otros = " ".join(sorted({t for n in nombres[1:] for t in n if t} - {d, m}))
        if otros:
            reg["a"] = otros  # otros nombres, solo para la búsqueda
        salida.append(reg)
    return salida, modas


def actualizar_historial(path, modas, hoy, cfg):
    hist = {}
    if path and os.path.exists(path):
        with gzip.open(path, "rt", encoding="utf-8") as f:
            hist = json.load(f)
    for (pid, cad), precio in modas.items():
        serie = hist.setdefault(pid, {}).setdefault(cad, [])
        if serie and serie[-1][0] == hoy:
            serie[-1][1] = precio
        elif not serie or serie[-1][1] != precio:
            serie.append([hoy, precio])
    # podar: deja lo de la ventana + el último punto anterior a ella
    corte = (dt.date.fromisoformat(hoy) - dt.timedelta(days=cfg["historial_dias"])).isoformat()
    for pid in list(hist):
        for cad in list(hist[pid]):
            s = hist[pid][cad]
            k = 0
            while k + 1 < len(s) and s[k + 1][0] <= corte:
                k += 1
            hist[pid][cad] = s[k:]
            if s[-1][0] < corte and (pid, cad) not in modas:
                del hist[pid][cad]
        if not hist[pid]:
            del hist[pid]
    if path:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with gzip.open(path, "wt", encoding="utf-8") as f:
            json.dump(hist, f, separators=(",", ":"))
    return hist


def estadisticas(productos, hist, hoy, cfg):
    desde = (dt.date.fromisoformat(hoy) - dt.timedelta(days=cfg["ventana_minimo_dias"])).isoformat()
    for prod in productos:
        h = hist.get(prod["i"], {})
        for cad, reg in prod["p"].items():
            serie = h.get(cad, [])
            if not serie:
                continue
            # precio vigente al inicio de la ventana + cambios dentro de ella
            vent = [p for f, p in serie if f >= desde]
            prev_ini = [p for f, p in serie if f < desde][-1:]
            valores = prev_ini + vent
            reg["min"] = min(valores)
            reg["max"] = max(valores)
            reg["d0"] = serie[0][0]  # desde cuándo hay datos
            if len(serie) >= 2:
                reg["ant"] = serie[-2][1]
                reg["fc"] = serie[-1][0]  # fecha del último cambio


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "..", "config.json"))
    ap.add_argument("--zip", help="usar un zip SEPA local en vez de descargar")
    ap.add_argument("--historial", default="datos/historial.json.gz")
    ap.add_argument("--salida", default="app/data")
    ap.add_argument("--fecha", help="fecha de los datos (AAAA-MM-DD); por defecto hoy")
    a = ap.parse_args()

    with open(a.config, encoding="utf-8") as f:
        cfg = json.load(f)
    hoy = a.fecha or dt.datetime.now(AR_TZ).date().isoformat()

    fuente = {"tipo": "local", "nombre": a.zip}
    with tempfile.TemporaryDirectory() as tmp:
        zip_path = a.zip
        if not zip_path:
            rec = con_reintentos(ultimo_recurso)
            fuente = {"tipo": "SEPA", "nombre": rec.get("name"), "modificado": rec.get("last_modified") or rec.get("created")}
            zip_path = os.path.join(tmp, "sepa.zip")
            con_reintentos(descargar, rec["url"], zip_path)
        sucursales, por_cadena, productos = procesar(zip_path, cfg)

    if not productos:
        raise SystemExit("No se encontraron precios para las cadenas configuradas; no publico nada.")

    lista, modas = compactar(sucursales, por_cadena, productos)
    hist = actualizar_historial(a.historial, modas, hoy, cfg)
    estadisticas(lista, hist, hoy, cfg)

    datos = {
        "v": 1,
        "fecha": hoy,
        "generado": dt.datetime.now(AR_TZ).isoformat(timespec="minutes"),
        "fuente": fuente,
        "cadenas": {k: {"nombre": c["nombre"], "color": c["color"], "web": c["web"]} for k, c in cfg["cadenas"].items()},
        "sucursales": sucursales,
        "productos": lista,
    }
    os.makedirs(a.salida, exist_ok=True)
    cuerpo = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(a.salida, "precios.json"), "w", encoding="utf-8") as f:
        f.write(cuerpo)
    meta = {"fecha": hoy, "generado": datos["generado"], "bytes": len(cuerpo.encode()),
            "productos": len(lista), "sucursales": len(sucursales)}
    with open(os.path.join(a.salida, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)
    log("Listo:", meta)


if __name__ == "__main__":
    main()
