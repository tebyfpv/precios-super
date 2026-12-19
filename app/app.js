/* Precios Super — app offline para comparar precios de Día, Coto y Carrefour.
   Datos: SEPA / Precios Claros. Todo lo personal (zona, lista) queda en el teléfono. */
"use strict";

const URL_DATOS = "data/precios.json";
const URL_META = "data/meta.json";
const CACHE_DATOS = "precios-datos";
const $ = (s) => document.querySelector(s);
const plata = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 2 });
const $$ = (n) => (n == null ? "—" : plata.format(n));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const normTxt = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const codLimpio = (c) => { c = String(c || "").replace(/\D/g, ""); return c.replace(/^0+/, "") || c; };

// ------------------------------------------------------------------ estado
let datos = null;               // precios.json
let porId = new Map();          // id -> producto
let textos = null;              // [ [texto normalizado, producto] ]
let cercanas = [];              // sucursales en zona: {idx, ...suc, dist}
let cercanasPorCadena = {};     // cadena -> [suc]

const cfgDefecto = { lat: null, lon: null, radio: 1, cadenas: { dia: true, coto: true, carrefour: true }, excluidas: [],
  medios: { ciudad: true, modo: true, mp: true, icbc: true } };
let cfg = Object.assign({}, cfgDefecto, JSON.parse(localStorage.getItem("cfg") || "{}"));
cfg.medios = Object.assign({}, cfgDefecto.medios, cfg.medios);
let lista = JSON.parse(localStorage.getItem("lista") || "[]");   // [{i, c}]
const guardarCfg = () => localStorage.setItem("cfg", JSON.stringify(cfg));
const guardarLista = () => { localStorage.setItem("lista", JSON.stringify(lista)); pintarBadge(); };

// Configurar la zona con un link: .../#lat=-34.59&lon=-58.41&r=1.5 (el # nunca llega al servidor)
(function zonaDesdeLink() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.has("lat") && h.has("lon")) {
    cfg.lat = parseFloat(h.get("lat")); cfg.lon = parseFloat(h.get("lon"));
    if (h.has("r")) cfg.radio = parseFloat(h.get("r"));
    guardarCfg();
    history.replaceState(null, "", location.pathname);
  }
})();

// ------------------------------------------------------------------ datos
async function cargarDatosLocales() {
  try {
    const c = await caches.open(CACHE_DATOS);
    const r = await c.match(URL_DATOS);
    if (r) usarDatos(await r.json());
  } catch (e) { console.warn(e); }
}

async function descargarDatos() {
  const btn = $("#btn-actualizar");
  btn.disabled = true; estado("Descargando precios…");
  try {
    const r = await fetch(URL_DATOS + "?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const copia = r.clone();
    const json = await r.json();
    const c = await caches.open(CACHE_DATOS);
    await c.put(URL_DATOS, copia);
    usarDatos(json);
    estado("✔︎ Actualizado · " + $("#estado").innerHTML);
  } catch (e) {
    estado("No se pudo descargar (¿sin conexión?). Seguís usando los precios guardados.");
  } finally { btn.disabled = false; }
}

async function chequearNovedades() {
  if (!navigator.onLine) return;
  try {
    const r = await fetch(URL_META + "?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return;
    const m = await r.json();
    if (!datos) return descargarDatos();
    if (m.fecha > datos.fecha) {
      estado(`Hay precios nuevos del ${fechaCorta(m.fecha)} (${(m.bytes / 1e6).toFixed(1)} MB). `
        + `<a href="#" id="lnk-act">Actualizar</a>`);
      $("#lnk-act").onclick = (e) => { e.preventDefault(); descargarDatos(); };
    }
  } catch (_) { /* offline */ }
}

function usarDatos(d) {
  datos = d;
  porId = new Map(d.productos.map((p) => [p.i, p]));
  textos = null;
  calcularCercanas();
  pintarEstado();
  pintarAjustes();
  pintarLista();
}

// ------------------------------------------------------------------ zona
function distKm(a, b, c, d) {
  const R = 6371, r = Math.PI / 180;
  const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function calcularCercanas() {
  cercanas = []; cercanasPorCadena = {};
  if (!datos || cfg.lat == null) return;
  const excl = new Set(cfg.excluidas);
  datos.sucursales.forEach((s, idx) => {
    const dist = distKm(cfg.lat, cfg.lon, s.lat, s.lon);
    if (dist > cfg.radio) return;
    const suc = Object.assign({ idx, dist, excluida: excl.has(idx) }, s);
    cercanas.push(suc);
  });
  cercanas.sort((a, b) => a.dist - b.dist);
  for (const s of cercanas) {
    if (s.excluida || !cfg.cadenas[s.c]) continue;
    (cercanasPorCadena[s.c] ||= []).push(s);
  }
}

// ------------------------------------------------------------------ precios
function precioEn(reg, idx) {
  if (reg.s && !reg.s.includes(idx)) return null;
  if (reg.n && reg.n.includes(idx)) return null;
  return (reg.x && reg.x[idx] != null) ? reg.x[idx] : reg.m;
}

/** Mejor precio de cada cadena entre las sucursales elegidas. */
function mejoresPorCadena(prod) {
  const out = [];
  for (const [cad, reg] of Object.entries(prod.p)) {
    if (!cfg.cadenas[cad]) continue;
    const sucs = cercanasPorCadena[cad] || [];
    let mejor = null, cuantas = 0;
    for (const s of sucs) {
      const pr = precioEn(reg, s.idx);
      if (pr == null) continue;
      cuantas++;
      if (!mejor || pr < mejor.precio || (pr === mejor.precio && s.dist < mejor.suc.dist)) mejor = { precio: pr, suc: s };
    }
    if (mejor) out.push({ cad, reg, precio: mejor.precio, suc: mejor.suc, cuantas, total: sucs.length });
    else out.push({ cad, reg, precio: null, cadena: reg.m });
  }
  out.sort((a, b) => (a.precio ?? 1e15) - (b.precio ?? 1e15));
  return out;
}

function veredictoHistorico(prod, mejor) {
  const regs = Object.entries(prod.p).filter(([c]) => cfg.cadenas[c]).map(([, r]) => r);
  const mins = regs.map((r) => r.min).filter((x) => x != null);
  const desde = regs.map((r) => r.d0).filter(Boolean).sort()[0];
  if (!mins.length || mejor == null) return null;
  const ref = Math.min(...mins);
  const dias = desde ? Math.round((Date.now() - new Date(desde)) / 864e5) : 0;
  if (dias < 14) return { cls: "v-medio", t: "Todavía no sé si es buen precio", s: `Junto precios desde el ${fechaCorta(desde)}; en un par de semanas te puedo decir si conviene. Mientras, compará sucursales abajo.` };
  const nota = dias < 30 ? ` (historial desde ${fechaCorta(desde)}, todavía corto)` : " en los últimos 90 días";
  if (mejor <= ref * 1.02) return { cls: "v-bien", t: "Buen momento para comprar", s: `Es el precio más bajo registrado${nota}.` };
  if (mejor > ref * 1.10) return { cls: "v-mal", t: "Está caro: si podés, esperá", s: `Llegó a ${$$(ref)}${nota} (${pct(mejor, ref)} más barato).` };
  return { cls: "v-medio", t: "Precio normal", s: `El mínimo${nota} fue ${$$(ref)}.` };
}
const pct = (a, b) => Math.round((1 - b / a) * 100) + "%";

// ------------------------------------------------------------------ promos bancarias
let PROMOS = { promos: [], medios: {} };
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
fetch("promos.json").then((r) => r.json()).then((j) => { PROMOS = j; pintarAjustes(); pintarLista(); }).catch(() => {});

const hoyISO = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);   // hora argentina
const diaHoy = () => new Date(Date.now() - 3 * 3600e3).getUTCDay();
const nombreMedios = (p) => p.medios.filter((m) => cfg.medios[m]).map((m) => PROMOS.medios[m] || m).join(" / ");

/** Promos vigentes para una cadena y día, con los medios de pago elegidos. */
function promosDe(cad, dia) {
  const hoy = hoyISO();
  return PROMOS.promos.filter((p) => p.cadena === cad && p.dias.includes(dia) && p.hasta >= hoy && p.medios.some((m) => cfg.medios[m]));
}
/** Mejor descuento para un monto (respeta tope y mínimo). */
function mejorPromo(cad, dia, monto) {
  let mejor = null;
  for (const p of promosDe(cad, dia)) {
    if (p.minimo && monto < p.minimo) continue;
    let desc = monto * p.pct / 100;
    if (p.tope) desc = Math.min(desc, p.tope);
    if (!mejor || desc > mejor.desc) mejor = { p, desc, final: monto - desc };
  }
  return mejor;
}
const etiquetaPromo = (p) => `${nombreMedios(p)} −${p.pct}%${p.tope ? ` (tope ${$$(p.tope)}/${p.topePeriodo})` : ""}${p.minimo ? ` (mín. ${$$(p.minimo)})` : ""}${p.oficial ? "" : " ⚠︎"}`;

/** Sección de la ficha: hoy y mejor día de la semana con tus medios de pago. */
function htmlPromosProducto(filas) {
  const conPrecio = filas.filter((f) => f.precio != null);
  if (!conPrecio.length || !PROMOS.promos.length) return "";
  const d0 = diaHoy();
  const opciones = (dia) => conPrecio.map((f) => {
    const m = mejorPromo(f.cad, dia, f.precio);
    return { f, m, final: m ? m.final : f.precio };
  }).sort((a, b) => a.final - b.final);

  const hoy = opciones(d0);
  let h = `<div class="promos"><div class="sub-tit">💳 Con tus medios de pago — hoy ${DIAS[d0]}</div>`;
  h += hoy.map((o, k) => `<div class="po ${k === 0 ? "mejor" : ""}"><span>${esc(datos.cadenas[o.f.cad].nombre)}
      <small>${o.m ? esc(etiquetaPromo(o.m.p)) : "sin promo hoy"}</small></span><b>${$$(o.final)}</b></div>`).join("");

  const semana = DIAS.map((_, d) => ({ d, o: opciones(d)[0] }));
  const minSem = Math.min(...semana.map((x) => x.o.final));
  h += `<div class="sub-tit">📅 Mejor opción cada día</div><table class="semana">` + semana.map(({ d, o }) =>
    `<tr class="${o.final === minSem ? "mejor" : ""}${d === d0 ? " hoy" : ""}"><td>${DIAS[d].slice(0, 3)}</td>
     <td>${esc(datos.cadenas[o.f.cad].nombre)}${o.m ? ` · ${esc(nombreMedios(o.m.p))} −${o.m.p.pct}%${o.m.p.oficial ? "" : " ⚠︎"}` : ""}</td><td>${$$(o.final)}</td></tr>`).join("") + `</table>`;
  h += `<p class="suave">Promos al ${fechaCorta(PROMOS.actualizado)}. ⚠︎ = no confirmada en la web oficial. Algunas excluyen productos (carnes, aceite, etc.). Verificá en la app antes de pagar.</p></div>`;
  return h;
}

/** Tarjeta de la lista: total por cadena con promo, hoy y en el mejor día. */
function htmlPromosLista(totales, faltan, cads) {
  if (!PROMOS.promos.length) return "";
  const d0 = diaHoy();
  const calc = (dia) => cads.map((c) => {
    const m = totales[c] > 0 ? mejorPromo(c, dia, totales[c]) : null;
    return { c, m, final: m ? m.final : totales[c], faltan: faltan[c] };
  }).sort((a, b) => a.faltan - b.faltan || a.final - b.final);
  const hoy = calc(d0);
  let mejor = null;
  for (let d = 0; d < 7; d++) for (const o of calc(d)) {
    if (!mejor || o.faltan < mejor.faltan || (o.faltan === mejor.faltan && o.final < mejor.final)) mejor = { ...o, d };
  }
  return `<div class="tarjeta"><b>💳 Con tus medios de pago — hoy ${DIAS[d0]}</b>
    <table class="totales">${hoy.map((o) => `<tr><td>${esc(datos.cadenas[o.c].nombre)}${o.faltan ? ` <span class="suave">(faltan ${o.faltan})</span>` : ""}
      <br><small class="suave">${o.m ? esc(etiquetaPromo(o.m.p)) + " · ahorrás " + $$(o.m.desc) : "sin promo hoy"}</small></td><td>${$$(o.final)}</td></tr>`).join("")}</table>
    ${mejor ? `<div class="veredicto v-bien">Mejor día: ${DIAS[mejor.d]} en ${esc(datos.cadenas[mejor.c].nombre)}${mejor.m ? ` con ${esc(nombreMedios(mejor.m.p))}` : ""}: ${$$(mejor.final)}
      <small>${mejor.m ? `${mejor.m.p.pct}% de descuento${mejor.m.p.tope ? `, tope ${$$(mejor.m.p.tope)} por ${mejor.m.p.topePeriodo}` : ", sin tope"}. ${esc(mejor.m.p.como)}` : ""}${mejor.m && !mejor.m.p.oficial ? " ⚠︎ No confirmada en la web oficial." : ""}</small></div>` : ""}
    <p class="suave">Topes semanales o mensuales: si ya usaste parte del tope, el ahorro es menor.</p></div>`;
}

// ------------------------------------------------------------------ ficha de producto
function fichaProducto(prod, destino) {
  const filas = mejoresPorCadena(prod);
  const conPrecio = filas.filter((f) => f.precio != null);
  const mejor = conPrecio[0];
  const v = veredictoHistorico(prod, mejor && mejor.precio);
  const enLista = lista.find((x) => x.i === prod.i);

  let html = `<div class="tarjeta">
    <div class="prod-nombre">${esc(prod.d)}</div>
    <div class="suave">${esc([prod.m, prod.q].filter(Boolean).join(" · "))}${prod.e ? " · EAN " + esc(prod.i) : ""}</div>`;
  if (!cercanas.length) html += cfg.lat == null
    ? `<div class="aviso">Falta tu zona para comparar sucursales. Pegá tus coordenadas acá:
        <div class="fila"><input class="coords-rapido" inputmode="text" autocomplete="off" placeholder="34.6011, 58.4108">
        <button class="btn btn-zona-rapido">Guardar</button></div></div>`
    : `<div class="aviso">No hay sucursales en el radio elegido. Agrandalo en Ajustes.</div>`;
  if (v) html += `<div class="veredicto ${v.cls}">${v.t}<small>${v.s}</small></div>`;

  html += `<div class="fila"><input class="gondola" inputmode="decimal" placeholder="¿Cuánto dice la góndola? $">
           </div><div class="v-gondola"></div>`;

  for (const f of filas) {
    const c = datos.cadenas[f.cad] || { nombre: f.cad, color: "#888" };
    const r = f.reg;
    let det = [];
    if (f.precio != null) {
      det.push(`${esc(f.suc.b || c.nombre)} ${esc(f.suc.dir)} · ${fmtDist(f.suc.dist)}` + (f.cuantas > 1 ? ` · en ${f.cuantas} de ${f.total} sucursales cercanas` : ""));
    } else {
      det.push(`Sin sucursal cercana con este producto · precio habitual de la cadena ${$$(r.m)}`);
    }
    const promoAplica = r.pl && (!r.ps || (f.precio != null ? (cercanasPorCadena[f.cad] || []).some((s) => r.ps.includes(s.idx)) : true));
    if (promoAplica) det.push(`<span class="promo">Promo: ${esc(r.pl)}${r.pp ? " → " + $$(r.pp) + " c/u" : ""}</span>`);
    if (r.ant != null) det.push(`${r.ant > r.m ? "Bajó" : "Subió"} el ${fechaCorta(r.fc)} (antes ${$$(r.ant)})`);
    if (r.min != null && r.max != null && r.min !== r.max) det.push(`90 días: entre ${$$(r.min)} y ${$$(r.max)}`);
    html += `<div class="cadena ${f === mejor && conPrecio.length > 1 ? "mejor" : ""}">
      <span class="nom"><i style="background:${c.color}"></i>${esc(c.nombre)}</span>
      <span class="precio">${f.precio != null ? $$(f.precio) : "—"}</span>
      <span class="det">${det.join("<br>")}</span></div>`;
  }
  html += htmlPromosProducto(filas);
  html += `<div class="fila"><button class="btn btn-a-lista">${enLista ? "✔︎ En la lista (+1)" : "🛒 Agregar a la lista"}</button></div></div>`;
  destino.innerHTML = html;

  const bz = destino.querySelector(".btn-zona-rapido");
  if (bz) bz.onclick = () => { if (guardarZona(destino.querySelector(".coords-rapido").value)) fichaProducto(prod, destino); };
  destino.querySelector(".btn-a-lista").onclick = () => { agregarALista(prod.i); fichaProducto(prod, destino); };
  const inp = destino.querySelector(".gondola");
  inp.oninput = () => {
    const g = parseFloat(inp.value.replace(/\./g, "").replace(",", "."));
    const out = destino.querySelector(".v-gondola");
    if (!g || !mejor) { out.innerHTML = ""; return; }
    if (g <= mejor.precio * 1.01) {
      out.innerHTML = `<div class="veredicto v-bien">Conviene comprarlo acá<small>No hay otra sucursal cercana más barata.</small></div>`;
    } else {
      const c = datos.cadenas[mejor.cad];
      out.innerHTML = `<div class="veredicto v-mal">Más barato en ${esc(c.nombre)}: ${$$(mejor.precio)}<small>Ahorrás ${$$(g - mejor.precio)} (${pct(g, mejor.precio)}) en ${esc(mejor.suc.dir)}, a ${fmtDist(mejor.suc.dist)}.</small></div>`;
    }
  };
}

const fmtDist = (km) => (km < 1 ? Math.round(km * 1000 / 10) * 10 + " m" : km.toFixed(1).replace(".", ",") + " km");
const fechaCorta = (iso) => { if (!iso) return ""; const [a, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${a.slice(2)}`; };

function mostrarPorCodigo(codigo) {
  const destino = $("#resultado");
  if (!datos) { destino.innerHTML = `<div class="aviso">Todavía no hay precios descargados. Conectate a internet y tocá "Actualizar precios" en Ajustes.</div>`; return; }
  const prod = porId.get(codLimpio(codigo));
  if (!prod) {
    destino.innerHTML = `<div class="tarjeta"><b>Código ${esc(codigo)}</b><p class="suave">No aparece en los precios que informan Día, Coto o Carrefour en CABA. Probá buscarlo por nombre.</p></div>`;
    return;
  }
  fichaProducto(prod, destino);
}

// ------------------------------------------------------------------ escáner
// ZXing-C++ en WebAssembly (vendor/), funciona sin conexión y lee bien en iPhone.
const OPC_LECTOR = { formats: ["EAN13", "EAN8", "UPCA", "UPCE"], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 1 };
ZXingWASM.prepareZXingModule({
  overrides: { locateFile: (path, prefix) => path.endsWith(".wasm") ? new URL("vendor/zxing_reader.wasm", location.href).href : prefix + path },
  fireImmediately: true,
}).catch((e) => console.warn("lector", e));

let flujo = null, escaneando = false;
const lienzo = document.createElement("canvas");
const ctx2d = lienzo.getContext("2d", { willReadFrequently: true });

function aviso(html) { $("#resultado").innerHTML = `<div class="aviso">${html}</div>`; }

function codigoLeido(codigo) {
  detenerEscaner();
  if (navigator.vibrate) navigator.vibrate(80);
  $("#codigo").value = codigo;
  mostrarPorCodigo(codigo);
}

async function iniciarEscaner() {
  if (flujo) return detenerEscaner();
  $("#resultado").innerHTML = "";
  if (!navigator.mediaDevices?.getUserMedia) {
    aviso("Este navegador no deja usar la cámara en vivo. Usá <b>Sacar foto del código</b>.");
    return;
  }
  try {
    flujo = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    flujo = null;
    if (e.name === "NotAllowedError") aviso("No hay permiso para la cámara. En el iPhone: <b>Ajustes › Apps › Safari › Cámara › Permitir</b> (o tocá «aA» en la barra de Safari › Ajustes del sitio). Mientras, usá <b>Sacar foto del código</b>.");
    else aviso(`No pude abrir la cámara (${esc(e.name || e.message)}). Usá <b>Sacar foto del código</b>.`);
    return;
  }
  const video = $("#video");
  video.srcObject = flujo;
  $("#camara").classList.remove("oculto");
  $("#btn-escanear").textContent = "✖︎ Cerrar cámara";
  try { await video.play(); } catch (_) {}
  escaneando = true;
  bucleLectura();
}

async function bucleLectura() {
  const video = $("#video");
  while (escaneando) {
    if (video.readyState >= 2 && video.videoWidth) {
      // franja central (donde está el recuadro), achicada para que sea rápido
      const vw = video.videoWidth, vh = video.videoHeight;
      const sh = Math.round(vh * 0.5), sy = Math.round((vh - sh) / 2);
      const k = Math.min(1, 1280 / vw);
      lienzo.width = Math.round(vw * k); lienzo.height = Math.round(sh * k);
      ctx2d.drawImage(video, 0, sy, vw, sh, 0, 0, lienzo.width, lienzo.height);
      try {
        const res = await ZXingWASM.readBarcodes(ctx2d.getImageData(0, 0, lienzo.width, lienzo.height), OPC_LECTOR);
        const ok = res.find((r) => r.isValid && r.text);
        if (ok && escaneando) { codigoLeido(ok.text); return; }
      } catch (e) { console.warn(e); }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
}

function detenerEscaner() {
  escaneando = false;
  if (flujo) { flujo.getTracks().forEach((t) => t.stop()); flujo = null; }
  const v = $("#video"); if (v) v.srcObject = null;
  $("#camara").classList.add("oculto");
  $("#btn-escanear").textContent = "📷 Escanear código de barras";
}

async function leerFoto(archivo) {
  if (!archivo) return;
  detenerEscaner();
  aviso("Leyendo el código…");
  try {
    // achicar la foto (las del iPhone son enormes) antes de leerla
    const bmp = await createImageBitmap(archivo);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    lienzo.width = Math.round(bmp.width * k); lienzo.height = Math.round(bmp.height * k);
    ctx2d.drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
    let res = await ZXingWASM.readBarcodes(ctx2d.getImageData(0, 0, lienzo.width, lienzo.height), OPC_LECTOR);
    if (!res.some((r) => r.isValid)) res = await ZXingWASM.readBarcodes(archivo, OPC_LECTOR); // probar en tamaño original
    const ok = res.find((r) => r.isValid && r.text);
    if (ok) codigoLeido(ok.text);
    else aviso("No encontré un código de barras en la foto. Probá más cerca, con buena luz y el código derecho.");
  } catch (e) {
    aviso(`No pude leer la foto (${esc(e.message || e)}).`);
  }
}

// ------------------------------------------------------------------ búsqueda
function buscar(q) {
  const ul = $("#resultados");
  $("#detalle-busqueda").innerHTML = "";
  q = normTxt(q).trim();
  if (!datos || q.length < 2) { ul.innerHTML = ""; return; }
  if (!textos) textos = datos.productos.map((p) => [normTxt(`${p.d} ${p.m} ${p.q} ${p.i} ${p.a || ""}`), p]);
  const toks = q.split(/\s+/);
  const res = [];
  for (const [t, p] of textos) {
    if (toks.every((k) => t.includes(k))) { res.push(p); if (res.length >= 300) break; }
  }
  const conMejor = res.map((p) => [p, mejoresPorCadena(p).find((f) => f.precio != null)]);
  conMejor.sort((a, b) => (a[1] ? 0 : 1) - (b[1] ? 0 : 1) || (a[1]?.precio ?? 0) - (b[1]?.precio ?? 0));
  ul.innerHTML = conMejor.slice(0, 60).map(([p, m], k) =>
    `<li class="click" data-k="${k}"><div>${esc(p.d)}</div><div class="sub">${esc([p.m, p.q].filter(Boolean).join(" · "))}
     ${m ? ` · desde <b>${$$(m.precio)}</b> en ${esc(datos.cadenas[m.cad].nombre)}` : " · sin sucursal cercana"}</div></li>`).join("")
    || `<li class="suave">Sin resultados.</li>`;
  ul.querySelectorAll("li[data-k]").forEach((li) => li.onclick = () => {
    ul.innerHTML = "";
    fichaProducto(conMejor[+li.dataset.k][0], $("#detalle-busqueda"));
    window.scrollTo(0, 0);
  });
}

// ------------------------------------------------------------------ lista de compras
function agregarALista(id) {
  const it = lista.find((x) => x.i === id);
  if (it) it.c++; else lista.push({ i: id, c: 1 });
  guardarLista();
}
function pintarBadge() { $("#badge-lista").textContent = lista.length || ""; }

function pintarLista() {
  const cont = $("#lista-compras");
  pintarBadge();
  if (!lista.length) { cont.innerHTML = `<p class="suave">La lista está vacía. Escaneá o buscá productos y tocá “Agregar a la lista”.</p>`; return; }
  if (!datos) { cont.innerHTML = `<p class="suave">Descargá los precios para ver los totales.</p>`; return; }

  const totales = {}; const faltan = {}; let combinado = 0, combFaltan = 0;
  const cads = Object.keys(datos.cadenas).filter((c) => cfg.cadenas[c]);
  cads.forEach((c) => { totales[c] = 0; faltan[c] = 0; });
  let items = "";
  lista.forEach((it, k) => {
    const p = porId.get(it.i);
    if (!p) { items += `<li class="item"><div class="txt">Producto ${esc(it.i)} (ya no figura)</div><button class="btn sec" data-borrar="${k}">✕</button></li>`; return; }
    const filas = mejoresPorCadena(p);
    const conP = filas.filter((f) => f.precio != null);
    for (const c of cads) {
      const f = filas.find((x) => x.cad === c && x.precio != null);
      if (f) totales[c] += f.precio * it.c; else faltan[c]++;
    }
    if (conP[0]) combinado += conP[0].precio * it.c; else combFaltan++;
    items += `<li class="item"><div class="txt"><div>${esc(p.d)}</div><div class="sub">${conP[0]
      ? `${$$(conP[0].precio)} en ${esc(datos.cadenas[conP[0].cad].nombre)}` : "sin precio cercano"}</div></div>
      <div class="cant"><button data-menos="${k}">−</button><b>${it.c}</b><button data-mas="${k}">+</button></div></li>`;
  });

  const filasTot = cads.map((c) => [c, totales[c], faltan[c]]).sort((a, b) => a[2] - b[2] || a[1] - b[1]);
  cont.innerHTML = `<div class="tarjeta"><b>¿Dónde conviene hacer toda la compra?</b>
    <table class="totales">${filasTot.map(([c, t, f]) =>
      `<tr><td>${esc(datos.cadenas[c].nombre)}${f ? ` <span class="suave">(faltan ${f})</span>` : ""}</td><td>${$$(t)}</td></tr>`).join("")}
    <tr><td>Cada cosa donde está más barata${combFaltan ? ` <span class="suave">(faltan ${combFaltan})</span>` : ""}</td><td>${$$(combinado)}</td></tr></table>
    <p class="suave">Precios de lista, sin promos bancarias.</p></div>
    ${htmlPromosLista(totales, faltan, cads)}
    <ul class="lista">${items}</ul>
    <button class="btn sec" id="btn-vaciar">Vaciar lista</button>`;

  cont.querySelectorAll("[data-mas]").forEach((b) => b.onclick = () => { lista[+b.dataset.mas].c++; guardarLista(); pintarLista(); });
  cont.querySelectorAll("[data-menos]").forEach((b) => b.onclick = () => {
    const k = +b.dataset.menos; if (--lista[k].c <= 0) lista.splice(k, 1); guardarLista(); pintarLista();
  });
  cont.querySelectorAll("[data-borrar]").forEach((b) => b.onclick = () => { lista.splice(+b.dataset.borrar, 1); guardarLista(); pintarLista(); });
  $("#btn-vaciar").onclick = () => { if (confirm("¿Vaciar la lista?")) { lista = []; guardarLista(); pintarLista(); } };
}

// ------------------------------------------------------------------ ajustes / estado
function estado(html) { $("#estado").innerHTML = html; }
function pintarEstado() {
  if (!datos) { estado("Sin precios descargados todavía."); return; }
  const n = cercanas.filter((s) => !s.excluida && cfg.cadenas[s.c]).length;
  estado(`Precios del ${fechaCorta(datos.fecha)} · ${n} sucursales cercanas${navigator.onLine ? "" : " · sin conexión"}`);
}

function pintarAjustes() {
  $("#zona-actual").textContent = cfg.lat == null ? "Todavía no cargaste tu zona." : `Zona guardada: ${cfg.lat}, ${cfg.lon}`;
  $("#radio").value = String(cfg.radio);
  if (!datos) { $("#info-datos").textContent = "Todavía no hay precios descargados."; return; }
  $("#info-datos").textContent = `Precios del ${fechaCorta(datos.fecha)} · ${datos.productos.length.toLocaleString("es-AR")} productos · ${datos.sucursales.length} sucursales en CABA.`;
  $("#cadenas-ajustes").innerHTML = Object.entries(datos.cadenas).map(([k, c]) =>
    `<label><input type="checkbox" data-cad="${k}" ${cfg.cadenas[k] !== false ? "checked" : ""}> ${esc(c.nombre)}</label>`).join("");
  $("#cadenas-ajustes").querySelectorAll("input").forEach((i) => i.onchange = () => { cfg.cadenas[i.dataset.cad] = i.checked; cambioCfg(); });
  $("#medios-ajustes").innerHTML = Object.entries(PROMOS.medios || {}).map(([k, n]) =>
    `<label><input type="checkbox" data-medio="${k}" ${cfg.medios[k] ? "checked" : ""}> ${esc(n)}</label>`).join("");
  $("#medios-ajustes").querySelectorAll("input").forEach((i) => i.onchange = () => { cfg.medios[i.dataset.medio] = i.checked; guardarCfg(); pintarLista(); });
  $("#lista-promos").innerHTML = (PROMOS.promos || []).map((p) =>
    `<li><b>${esc(datos.cadenas[p.cadena]?.nombre || p.cadena)} · ${p.dias.map((d) => DIAS[d]).join(" y ")} · −${p.pct}%</b>${p.oficial ? "" : " ⚠︎"}
     <div class="sub">${esc(p.medios.map((m) => PROMOS.medios[m]).join(" / "))}. ${esc(p.como)}${p.tope ? ` Tope ${$$(p.tope)} por ${esc(p.topePeriodo)}.` : " Sin tope."}${p.minimo ? ` Compra mínima ${$$(p.minimo)}.` : ""}
     Hasta ${fechaCorta(p.hasta)}. <a href="${esc(p.fuente)}" target="_blank" rel="noopener">Ver bases ↗</a></div></li>`).join("");
  $("#links-promos").innerHTML = Object.values(datos.cadenas).map((c) =>
    `<p><a href="${esc(c.web)}" target="_blank" rel="noopener">${esc(c.nombre)} ↗</a></p>`).join("");
  const ul = $("#lista-sucursales");
  ul.innerHTML = cercanas.length ? cercanas.map((s) => `<li class="suc"><input type="checkbox" data-idx="${s.idx}" ${s.excluida ? "" : "checked"}>
      <div><div>${esc(s.b || datos.cadenas[s.c].nombre)} — ${esc(s.dir)}</div><div class="sub">${fmtDist(s.dist)}${s.barrio ? " · " + esc(s.barrio) : ""}</div></div></li>`).join("")
    : `<li class="suave">${cfg.lat == null ? "Cargá tu zona arriba." : "No hay sucursales en ese radio. Probá agrandarlo."}</li>`;
  ul.querySelectorAll("input").forEach((i) => i.onchange = () => {
    const idx = +i.dataset.idx;
    cfg.excluidas = cfg.excluidas.filter((x) => x !== idx);
    if (!i.checked) cfg.excluidas.push(idx);
    cambioCfg(false);
  });
}

function cambioCfg(repintarAjustes = true) {
  guardarCfg(); calcularCercanas(); pintarEstado(); if (repintarAjustes) pintarAjustes(); pintarLista();
}

function guardarZona(texto) {
  // acepta "-34.6011, -58.4108", "34.6011 58.4108", "-34,6011; -58,4108", etc.
  const t = (typeof texto === "string" ? texto : $("#coords").value).trim();
  const nums = (t.match(/-?\d+(?:[.,]\d+)?/g) || []).map((x) => parseFloat(x.replace(",", ".")));
  if (nums.length < 2 || !isFinite(nums[0]) || !isFinite(nums[1])) {
    $("#zona-actual").textContent = "No entendí las coordenadas. Pegá latitud y longitud, ej: -34.6011, -58.4108";
    estado("No entendí las coordenadas. Ej: 34.6011, 58.4108");
    return false;
  }
  // en Argentina ambas son negativas: si vienen sin "-", se corrige
  cfg.lat = -Math.abs(nums[0]); cfg.lon = -Math.abs(nums[1]);
  $("#coords").value = "";
  cambioCfg();
  return true;
}

// ------------------------------------------------------------------ navegación e inicio
document.querySelectorAll("nav button").forEach((b) => b.onclick = () => {
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("activa", x === b));
  document.querySelectorAll(".vista").forEach((v) => v.classList.toggle("activa", v.id === "v-" + b.dataset.vista));
  if (b.dataset.vista !== "escanear") detenerEscaner();
  if (b.dataset.vista === "lista") pintarLista();
  window.scrollTo(0, 0);
});
$("#btn-escanear").onclick = iniciarEscaner;
$("#foto").onchange = (e) => { leerFoto(e.target.files[0]); e.target.value = ""; };
$("#form-codigo").onsubmit = (e) => { e.preventDefault(); detenerEscaner(); mostrarPorCodigo($("#codigo").value); };
let tBuscar; $("#buscar").oninput = (e) => { clearTimeout(tBuscar); tBuscar = setTimeout(() => buscar(e.target.value), 200); };
$("#btn-actualizar").onclick = descargarDatos;
$("#btn-guardar-zona").onclick = () => guardarZona();
$("#coords").onkeydown = (e) => { if (e.key === "Enter") guardarZona(); };
$("#radio").onchange = () => { cfg.radio = parseFloat($("#radio").value); cambioCfg(); };
$("#btn-gps").onclick = () => {
  if (!navigator.geolocation) return estado("Este navegador no permite ubicación.");
  navigator.geolocation.getCurrentPosition((p) => {
    cfg.lat = +p.coords.latitude.toFixed(5); cfg.lon = +p.coords.longitude.toFixed(5); cambioCfg();
  }, () => estado("No pude obtener la ubicación. Cargala a mano."), { enableHighAccuracy: true, timeout: 15000 });
};
window.addEventListener("online", () => { pintarEstado(); chequearNovedades(); });
window.addEventListener("offline", pintarEstado);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
pintarAjustes(); pintarLista();
cargarDatosLocales().then(() => { pintarEstado(); chequearNovedades(); });
