import { operarUnaVez, recuperarGastos } from "../../../_compartido/Público/App/nucleo.mjs";
import fsFuentes from "node:fs";
// Despensa — inventario de la casa, vencimientos y lista de mercado según los menús de Kuxtal.
// Las compras van a Billetera (bandeja de salida) y los vencimientos cercanos a Quipu.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Almacen, Salida, crearServidor, tlsLocal, leerCuerpo, abrirInstalacion, VERSION, entregarAQuipu, ErrorHttp, cada,
  hoy, sumarDias, diasEntre, nuevoId, ahoraISO, texto, dia, numero,
} from "../../../_compartido/Público/App/nucleo.mjs";
import { leerLinea, agrupar, coincide, clave } from "./ingredientes.mjs";
import { menuDeKuxtal } from "./kuxtal.mjs";
import { leerComprasExcel, leerMenuSemanal } from "./excel-casa.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const { DATOS, AJUSTES, RAIZ_V2, ensayo, cfg } = abrirInstalacion(DIR, "Despensa", {
  kuxtal: { archivo: "nutra-state.json" }, comprasExcel: "Compras Supermercados.xlsx",
  menuExcel: { archivo: "Menu Semanal.xlsx", hoja: "MenuApp" }, avisarDias: 3, diasDeMenu: 7
});
const PUERTO = ensayo ? 0 : Number(process.env.DESPENSA_PORT || 4192);
const PUERTO_SEGURO = Number(process.env.DESPENSA_HTTPS_PORT || 4197);

// Mismas categorías que «Compras Supermercados.xlsx» (hoja Listas); si el Excel trae otras, se suman al arrancar.
export const CATEGORIAS = ["Despensa", "Café y bebidas", "Frutas y verduras", "Carnes y pescado", "Lácteos y huevos", "Panadería", "Snacks y dulces", "Congelados", "Suplementos", "Aseo hogar", "Aromas y bienestar", "Cuidado personal", "Droguería", "Ferretería", "Mascotas", "Comida preparada", "Otros"];
export const UBICACIONES = ["Nevera", "Congelador", "Alacena", "Frutero", "Baño", "Lavadero", "Otro"];
export const UNIDADES = ["und", "g", "ml", "paquete", "lata", "tajada", "bolsa", "caja"];

const alm = new Almacen(path.join(DATOS, "despensa.json"), {
  version: 1, productos: [], lista: [], compras: [], movimientos: [], menuManual: { texto: "", actualizado: null },
  recetas: [], facturasImportadas: {},
});
const salida = new Salida(DATOS);
recuperarGastos(alm, salida);
const D = () => alm.datos;

const buscar = (id) => {
  const p = D().productos.find((x) => x.id === id);
  if (!p) throw new ErrorHttp(404, "Producto no encontrado");
  return p;
};
const total = (p) => Math.round(p.lotes.reduce((s, l) => s + (l.cantidad || 0), 0) * 100) / 100;
const proxVence = (p) => p.lotes.filter((l) => l.vence && l.cantidad > 0).map((l) => l.vence).sort()[0] || null;

function vista(p, dHoy = hoy()) {
  const cantidad = total(p);
  const vence = proxVence(p);
  const dias = vence ? diasEntre(dHoy, vence) : null;
  let estado = "ok";
  if (dias !== null && dias < 0) estado = "vencido";
  else if (dias !== null && dias <= cfg.avisarDias) estado = "por-vencer";
  else if (p.minimo !== null && cantidad <= p.minimo) estado = cantidad === 0 ? "agotado" : "bajo";
  else if (cantidad === 0) estado = "agotado";
  return { ...p, cantidad, vence, dias, estado };
}

function limpiarProducto(b, previo = {}) {
  const nombre = texto(b.nombre, 100);
  if (!nombre) throw new ErrorHttp(400, "Ponle un nombre");
  const repetido = D().productos.find((x) => x.id !== previo.id && clave(x.nombre) === clave(nombre));
  if (repetido) throw new ErrorHttp(409, `Ya existe «${repetido.nombre}»`);
  return {
    ...previo, nombre,
    alias: (Array.isArray(b.alias) ? b.alias : String(b.alias || "").split(",")).map((a) => texto(a, 60)).filter(Boolean),
    categoria: CATEGORIAS.includes(b.categoria) ? b.categoria : previo.categoria || "Otros",
    ubicacion: UBICACIONES.includes(b.ubicacion) ? b.ubicacion : previo.ubicacion || "Alacena",
    unidad: UNIDADES.includes(b.unidad) ? b.unidad : previo.unidad || "und",
    minimo: numero(b.minimo, { min: 0 }),
    duraDias: numero(b.duraDias, { min: 0, max: 3650 }), // vida típica, para sugerir el vencimiento al comprar
    precioRef: numero(b.precioRef, { min: 0 }),
    notas: texto(b.notas, 1000),
    lotes: previo.lotes || [],
    creado: previo.creado || ahoraISO(), actualizado: ahoraISO(),
  };
}

function mover(p, tipo, cantidad, extra = {}) {
  D().movimientos.push({ id: nuevoId(), productoId: p.id, nombre: p.nombre, tipo, cantidad, unidad: p.unidad, fecha: hoy(), ...extra });
  if (D().movimientos.length > 3000) D().movimientos = D().movimientos.slice(-3000);
}

function agregarLote(p, cantidad, vence, compraId = null) {
  if (!(cantidad > 0)) return;
  const v = vence || (p.duraDias ? sumarDias(hoy(), p.duraDias) : null);
  p.lotes.push({ id: nuevoId(), cantidad, vence: v, entrada: hoy(), compraId });
}

// Saca cantidad empezando por el lote que vence primero.
function sacar(p, cantidad) {
  let falta = cantidad;
  p.lotes.sort((a, b) => (a.vence || "9999").localeCompare(b.vence || "9999"));
  for (const l of p.lotes) {
    if (falta <= 0) break;
    const usa = Math.min(l.cantidad, falta);
    l.cantidad = Math.round((l.cantidad - usa) * 100) / 100;
    falta -= usa;
  }
  p.lotes = p.lotes.filter((l) => l.cantidad > 0);
  return cantidad - Math.max(0, falta);
}

// ---------- Lista de mercado ----------
const receta = (plato) => D().recetas.find((r) => r.clave === clave(plato));

// Ingredientes de los próximos días. Fuentes, en orden: planes de Kuxtal con ingredientes,
// platos de «Menu Semanal.xlsx» (se convierten con las recetas de Despensa) y el menú pegado a mano.
// Cada ruta relativa parte de la zona de fuentes de la instalación.
function fuentePrivada(valor, original) {
  // El acceso a la instalación anterior siempre es explícito y de solo lectura.
  const origen = cfg.fuentes === "origen";
  if (origen) valor = original;
  if (typeof valor !== "string" || !valor.trim() || /^[\\/]{2}/.test(valor)) throw Error("Ruta de fuente inválida");
  const raiz = origen ? path.resolve(RAIZ_V2, "../Alimentacion") : path.join(DATOS, "fuentes");
  const archivo = path.resolve(raiz, valor);
  const partes = archivo.split(path.sep).map(s => s.normalize("NFC").toLowerCase());
  const rel = path.relative(raiz, archivo);
  if (partes.includes("público") || partes.includes("publico") || path.extname(archivo).toLowerCase() !== path.extname(original) ||
      (path.isAbsolute(valor) ? !partes.includes("privado") : path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep))) {
    throw Error("La fuente debe ser privada");
  }
  const info = fsFuentes.lstatSync(archivo, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || path.relative(archivo, fsFuentes.realpathSync.native(archivo)) !== "") throw Error("Fuente redirigida");
  return archivo;
}

function menuItems() {
  const desde = hoy(), hasta = sumarDias(desde, cfg.diasDeMenu - 1);
  const fechas = Array.from({ length: cfg.diasDeMenu }, (_, i) => sumarDias(desde, i));
  const items = [], fuentes = [], sinReceta = new Map();
  let k;
  try { k = menuDeKuxtal(fuentePrivada(cfg.kuxtal?.archivo ?? "nutra-state.json", "data/nutra-state.json"), desde, hasta); }
  catch { k = { ok: false }; }
  if (!k.ok) k = { ok: false, motivo: "No se pudo leer el plan de Kuxtal.", encontrados: 0, items: [] };
  if (k.ok && k.items.length) { items.push(...k.items); fuentes.push("Kuxtal"); }
  let semanal = { ok: false, platos: [] };
  try {
    semanal = leerMenuSemanal(fuentePrivada(cfg.menuExcel?.archivo ?? "Menu Semanal.xlsx", "Menu Semanal.xlsx"), cfg.menuExcel?.hoja ?? "MenuApp", fechas);
  } catch { semanal = { ok: false }; }
  if (!semanal.ok) semanal = { ok: false, motivo: "No se pudo leer el libro del menú semanal.", platos: [] };
  if (semanal.ok && semanal.platos.length) {
    fuentes.push("Menu Semanal.xlsx");
    for (const p of semanal.platos) {
      const r = receta(p.plato);
      if (!r) {
        const s = sinReceta.get(clave(p.plato)) || { plato: p.plato, comida: p.comida, dias: [], envio: !!p.envio };
        s.dias.push(p.dia);
        sinReceta.set(clave(p.plato), s);
        continue;
      }
      if (r.sinCompra) continue;
      for (const l of r.ingredientes.split(/\n/)) { const ing = leerLinea(l); if (ing) items.push({ ...ing, dia: p.dia, comida: p.comida }); }
    }
  }
  const manual = D().menuManual.texto.split(/\n/).map(leerLinea).filter(Boolean);
  if (manual.length) { items.push(...manual); fuentes.push("menú pegado a mano"); }
  return {
    fuente: fuentes.join(" + ") || null, desde, hasta, items,
    sinReceta: [...sinReceta.values()],
    detalle: { kuxtal: { ok: k.ok, motivo: k.motivo, encontrados: k.encontrados }, menuSemanal: { ok: semanal.ok, motivo: semanal.motivo, platos: semanal.platos.length } },
  };
}

// ---------- Compras desde «Compras Supermercados.xlsx» ----------
// Cada factura nueva del Excel entra una sola vez al inventario. No se manda a Billetera:
// esas facturas ya tienen su propia columna «ID Billetera» en el Excel.
let ultimaSync = { cuando: null, nuevas: 0, error: null };
function sincronizarComprasExcel() {
  let r;
  try { r = leerComprasExcel(fuentePrivada(cfg.comprasExcel ?? "Compras Supermercados.xlsx", "Compras Supermercados.xlsx")); }
  catch { r = { ok: false, motivo: "No se pudo leer el libro de compras. Revisa la ruta privada y el formato." }; }
  for (const c of r.categorias || []) if (!CATEGORIAS.includes(c)) CATEGORIAS.splice(CATEGORIAS.length - 1, 0, c);
  if (!r.ok) { ultimaSync = { cuando: ahoraISO(), nuevas: 0, error: r.motivo }; return ultimaSync; }
  let nuevas = 0;
  for (const f of r.facturas) {
    if (D().facturasImportadas[f.id]) continue;
    const compra = { id: nuevoId(), fecha: f.fecha, tienda: f.comercio, items: [], total: f.total, aBilletera: false, origen: "excel", facturaExcel: f.id, creado: ahoraISO() };
    for (const it of f.items) {
      let p = D().productos.find((x) => clave(x.nombre) === clave(it.nombre) || (x.alias || []).some((a) => clave(a) === clave(it.nombre)));
      if (!p) {
        p = { id: nuevoId(), ...limpiarProducto({ nombre: it.nombre, unidad: it.unidad, categoria: CATEGORIAS.includes(it.categoria) ? it.categoria : "Otros", ubicacion: /aseo|ferreter|cuidado|droguer|aroma/i.test(it.categoria || "") ? "Lavadero" : "Alacena" }) };
        D().productos.push(p);
      }
      agregarLote(p, it.cantidad, null, compra.id);
      mover(p, "compra", it.cantidad, { compraId: compra.id });
      if (it.precio && it.cantidad) p.precioRef = Math.round(it.precio / it.cantidad * 100) / 100;
      compra.items.push({ productoId: p.id, nombre: p.nombre, cantidad: it.cantidad, unidad: p.unidad, precio: it.precio, vence: p.lotes.at(-1)?.vence || null });
    }
    D().compras.push(compra);
    D().facturasImportadas[f.id] = ahoraISO();
    nuevas++;
  }
  if (nuevas) alm.guardar();
  ultimaSync = { cuando: ahoraISO(), nuevas, error: null };
  return ultimaSync;
}

function armarLista() {
  const productos = D().productos.map((p) => vista(p));
  const m = menuItems();
  const necesarios = agrupar(m.items);
  const delMenu = necesarios.map((n) => {
    const p = productos.find((x) => coincide(x, n.clave));
    let falta = true, tengo = null;
    if (p) {
      tengo = p.cantidad;
      if (n.cantidad !== null && p.unidad === n.unidad) falta = p.cantidad < n.cantidad;
      else falta = p.cantidad <= 0;
    }
    return { nombre: n.nombre, clave: n.clave, cantidad: n.cantidad, unidad: n.unidad, veces: n.veces, dias: n.dias, productoId: p?.id || null, tengo, unidadProducto: p?.unidad || null, falta };
  });
  const bajos = productos.filter((p) => p.minimo !== null && p.cantidad <= p.minimo)
    .map((p) => ({ productoId: p.id, nombre: p.nombre, tengo: p.cantidad, minimo: p.minimo, unidad: p.unidad, categoria: p.categoria }));
  return {
    menu: { incompleto: !m.detalle.kuxtal.ok || !m.detalle.menuSemanal.ok, fuente: m.fuente, desde: m.desde, hasta: m.hasta, faltan: delMenu.filter((x) => x.falta), cubiertos: delMenu.filter((x) => !x.falta), sinReceta: m.sinReceta, detalle: m.detalle },
    bajos,
    manual: D().lista,
  };
}

// ---------- Avisos ----------
function revisarAvisos() {
  let nuevos = 0;
  for (const p of D().productos) {
    for (const l of p.lotes) {
      if (!l.vence || l.cantidad <= 0) continue;
      const dias = diasEntre(hoy(), l.vence);
      if (dias > cfg.avisarDias || dias < -1) continue;
      const titulo = dias < 0 ? `Se venció: ${p.nombre} (${p.ubicacion})` : dias === 0 ? `Usa hoy: ${p.nombre} (vence hoy, ${p.ubicacion})` : `Usa pronto: ${p.nombre} — vence el ${l.vence} (${p.ubicacion})`;
      if (salida.avisarQuipu(`lote:${l.id}:${dias < 0 ? "vencido" : "pronto"}`, { titulo, fecha: hoy(), vence: l.vence, origen: "despensa", origenId: p.id })) nuevos++;
    }
  }
  return nuevos;
}

// ---------- Rutas ----------
const rutas = [
  ["GET", "/api/salud", () => ({ ok: true, app: "Despensa", version: VERSION, instancia: cfg.instancia, ensayo })],
  ["GET", "/api/catalogo", () => ({ ok: true, categorias: CATEGORIAS, ubicaciones: UBICACIONES, unidades: UNIDADES, avisarDias: cfg.avisarDias })],
  ["GET", "/api/productos", () => ({ ok: true, hoy: hoy(), productos: D().productos.map((p) => vista(p)).sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) })],
  ["POST", "/api/productos", async (req) => {
    const b = await leerCuerpo(req);
    const p = { id: nuevoId(), ...limpiarProducto(b) };
    const cant = numero(b.cantidad, { min: 0 });
    if (cant) { agregarLote(p, cant, dia(b.vence)); mover(p, "inicial", cant); }
    D().productos.push(p);
    alm.guardar();
    revisarAvisos();
    return { ok: true, producto: vista(p) };
  }],
  ["PUT", /^\/api\/productos\/([\w-]+)$/, async (req, _res, m) => {
    const p = buscar(m[1]);
    Object.assign(p, limpiarProducto(await leerCuerpo(req), p));
    alm.guardar();
    return { ok: true, producto: vista(p) };
  }],
  ["DELETE", /^\/api\/productos\/([\w-]+)$/, (_req, _res, m) => {
    const p = buscar(m[1]);
    D().productos = D().productos.filter((x) => x.id !== p.id);
    mover(p, "eliminado", total(p));
    alm.guardar();
    return { ok: true };
  }],
  // Mover existencias: tipo = agregar | usar | botar | ajustar (deja la cantidad exacta).
  ["POST", /^\/api\/productos\/([\w-]+)\/mover$/, async (req, _res, m) => {
    const p = buscar(m[1]);
    const b = await leerCuerpo(req);
    const tipo = ["agregar", "usar", "botar", "ajustar"].includes(b.tipo) ? b.tipo : null;
    if (!tipo) throw new ErrorHttp(400, "Movimiento inválido");
    const cant = numero(b.cantidad, { min: 0, nulo: false });
    if (tipo === "agregar") { agregarLote(p, cant, dia(b.vence)); mover(p, "agregar", cant); }
    if (tipo === "usar" || tipo === "botar") mover(p, tipo, sacar(p, cant), tipo === "botar" ? { motivo: texto(b.motivo, 120) } : {});
    if (tipo === "ajustar") {
      const actual = total(p);
      if (cant < actual) sacar(p, actual - cant); else agregarLote(p, cant - actual, dia(b.vence));
      mover(p, "ajustar", cant - actual);
    }
    p.actualizado = ahoraISO();
    alm.guardar();
    revisarAvisos();
    return { ok: true, producto: vista(p) };
  }],

  // Compra: suma al inventario (crea productos nuevos si hace falta), tacha la lista y manda el total a Billetera.
  ["POST", "/api/compras", async (req) => {
    const b = await leerCuerpo(req);
    const registroId = operarUnaVez(alm, salida, "compra", b, (reservarGasto) => {
      const fecha = dia(b.fecha) || hoy();
      const items = Array.isArray(b.items) ? b.items : [];
      if (!items.length) throw new ErrorHttp(400, "La compra no tiene productos");
      const compra = { id: nuevoId(), fecha, tienda: texto(b.tienda, 100), items: [], total: null, aBilletera: !!b.aBilletera, creado: ahoraISO() };
      for (const it of items) {
        const cant = numero(it.cantidad, { min: 0 }) ?? 1;
        let p = it.productoId ? D().productos.find((x) => x.id === it.productoId) : D().productos.find((x) => clave(x.nombre) === clave(it.nombre));
        if (!p) {
          const nombre = texto(it.nombre, 100);
          if (!nombre) continue;
          p = { id: nuevoId(), ...limpiarProducto({ nombre, unidad: it.unidad, categoria: it.categoria, ubicacion: it.ubicacion }) };
          D().productos.push(p);
        }
        const precio = numero(it.precio, { min: 0 });
        agregarLote(p, cant, dia(it.vence), compra.id);
        mover(p, "compra", cant, { compraId: compra.id });
        if (precio && cant) p.precioRef = Math.round(precio / cant * 100) / 100;
        compra.items.push({ productoId: p.id, nombre: p.nombre, cantidad: cant, unidad: p.unidad, precio, vence: p.lotes.at(-1)?.vence || null });
        // Tachar de la lista manual lo que se compró.
        for (const l of D().lista) if (!l.hecho && (l.productoId === p.id || clave(l.nombre) === clave(p.nombre))) l.hecho = ahoraISO();
      }
      const suma = compra.items.reduce((s, x) => s + (x.precio || 0), 0);
      compra.total = numero(b.total, { min: 0 }) ?? (suma || null);
      D().compras.push(compra);
      if (compra.aBilletera && compra.total) {
        reservarGasto({ fecha, valor: compra.total, descripcion: `Mercado${compra.tienda ? ` en ${compra.tienda}` : ""} (${compra.items.length} productos)`, categoria: "Mercado", comercio: compra.tienda, origen: "despensa", origenId: compra.id });
      }
      return compra.id;
    });
    const actual = D().compras.find(x => x.id === registroId);
    if (!actual) throw new ErrorHttp(410, "Esta operación ya se registró y se retiró posteriormente.");
    revisarAvisos();
    return { ok: true, operacionId: b.operacionId, compra: actual };
  }],
  ["GET", "/api/compras", () => ({ ok: true, compras: [...D().compras].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado.localeCompare(a.creado)) })],
  ["DELETE", /^\/api\/compras\/([\w-]+)$/, (_req, _res, m) => {
    recuperarGastos(alm, salida);
    const c = D().compras.find((x) => x.id === m[1]);
    if (!c) throw new ErrorHttp(404, "Compra no encontrada");
    // Quita del inventario lo que esa compra metió (si aún está) y el gasto pendiente.
    for (const p of D().productos) p.lotes = p.lotes.filter((l) => l.compraId !== c.id);
    D().compras = D().compras.filter((x) => x.id !== c.id);
    salida.quitarGasto(c.id);
    // Una factura del Excel deshecha no se vuelve a importar (queda en facturasImportadas).
    alm.guardar();
    return { ok: true };
  }],

  ["GET", "/api/lista", () => ({ ok: true, hoy: hoy(), ...armarLista() })],
  ["POST", "/api/lista", async (req) => {
    const b = await leerCuerpo(req);
    const nombre = texto(b.nombre, 100);
    if (!nombre) throw new ErrorHttp(400, "¿Qué hay que comprar?");
    const p = D().productos.find((x) => clave(x.nombre) === clave(nombre));
    D().lista.push({ id: nuevoId(), nombre, cantidad: numero(b.cantidad, { min: 0 }), unidad: texto(b.unidad, 20), productoId: p?.id || null, origen: texto(b.origen, 30) || "manual", hecho: null, creado: ahoraISO() });
    alm.guardar();
    return { ok: true };
  }],
  ["PUT", /^\/api\/lista\/([\w-]+)$/, async (req, _res, m) => {
    const l = D().lista.find((x) => x.id === m[1]);
    if (!l) throw new ErrorHttp(404, "No está en la lista");
    const b = await leerCuerpo(req);
    if ("hecho" in b) l.hecho = b.hecho ? ahoraISO() : null;
    alm.guardar();
    return { ok: true };
  }],
  ["POST", "/api/lista/limpiar", () => {
    D().lista = D().lista.filter((l) => !l.hecho);
    alm.guardar();
    return { ok: true };
  }],
  ["PUT", "/api/menu-manual", async (req) => {
    const b = await leerCuerpo(req, 200 * 1024);
    D().menuManual = { texto: texto(b.texto, 100000), actualizado: ahoraISO() };
    alm.guardar();
    return { ok: true, lineas: D().menuManual.texto.split(/\n/).map(leerLinea).filter(Boolean).length };
  }],
  ["GET", "/api/menu-manual", () => ({ ok: true, ...D().menuManual })],
  ["GET", "/api/recetas", () => ({ ok: true, recetas: [...D().recetas].sort((a, b) => a.plato.localeCompare(b.plato, "es")) })],
  // Guardar receta: { plato, ingredientes (una línea por ingrediente), sinCompra (viene preparado / se compra hecho) }
  ["POST", "/api/recetas", async (req) => {
    const b = await leerCuerpo(req);
    const plato = texto(b.plato, 120);
    if (!plato) throw new ErrorHttp(400, "Falta el nombre del plato");
    const datos = { plato, clave: clave(plato), ingredientes: texto(b.ingredientes, 4000), sinCompra: !!b.sinCompra, actualizado: ahoraISO() };
    const previa = D().recetas.find((r) => r.clave === datos.clave || r.id === b.id);
    if (previa) Object.assign(previa, datos); else D().recetas.push({ id: nuevoId(), ...datos });
    alm.guardar();
    return { ok: true, lineas: datos.ingredientes.split(/\n/).map(leerLinea).filter(Boolean).length };
  }],
  ["DELETE", /^\/api\/recetas\/([\w-]+)$/, (_req, _res, m) => {
    D().recetas = D().recetas.filter((r) => r.id !== m[1]);
    alm.guardar();
    return { ok: true };
  }],
  ["POST", "/api/compras/sincronizar-excel", (_req, res) => {
    const resultado = sincronizarComprasExcel();
    if (!resultado.error) return { ok: true, ...resultado };
    res.writeHead(422, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: false, ...resultado }));
  }],
  ["GET", "/api/compras/sincronizar-excel", () => ({ ok: !ultimaSync.error, ...ultimaSync })],
  ["GET", "/api/estadisticas", () => {
    const desde = sumarDias(hoy(), -30);
    const mov = D().movimientos.filter((x) => x.fecha >= desde);
    const botados = mov.filter((x) => x.tipo === "botar");
    const gasto = D().compras.filter((c) => c.fecha >= desde).reduce((s, c) => s + (c.total || 0), 0);
    return { ok: true, gasto30: gasto, compras30: D().compras.filter((c) => c.fecha >= desde).length, botados30: botados };
  }],

  // Para la pantalla de la cocina (Tezcatl): lo que vence en 3 días o ya venció, y platos de las recetas que lo usan.
  ["GET", "/api/cocina", () => {
    const dHoy = hoy();
    const pronto = D().productos.map((p) => vista(p, dHoy)).filter((p) => p.cantidad > 0 && p.dias !== null && p.dias <= 3)
      .sort((a, b) => a.dias - b.dias).slice(0, 8);
    const sugerencias = [];
    for (const r of D().recetas) {
      if (r.sinCompra) continue;
      const claves = String(r.ingredientes || "").split(/\n/).map(leerLinea).filter(Boolean).map((i) => clave(i.nombre));
      const usa = pronto.filter((p) => claves.some((c) => coincide(p, c))).map((p) => p.nombre);
      if (usa.length) sugerencias.push({ plato: r.plato, usa });
    }
    sugerencias.sort((a, b) => b.usa.length - a.usa.length);
    return { ok: true, hoy: dHoy, porVencer: pronto.map((p) => ({ nombre: p.nombre, dias: p.dias, vence: p.vence, cantidad: p.cantidad, unidad: p.unidad, estado: p.estado })), sugerencias: sugerencias.slice(0, 3) };
  }],
  ["GET", "/api/alfred/resumen", () => {
    const ps = D().productos.map((p) => vista(p));
    const l = armarLista();
    return {
      ok: true, app: "Despensa", hoy: hoy(),
      productos: ps.length,
      porVencer: ps.filter((p) => p.estado === "por-vencer").map((p) => ({ nombre: p.nombre, vence: p.vence, dias: p.dias, ubicacion: p.ubicacion })),
      vencidos: ps.filter((p) => p.estado === "vencido").map((p) => p.nombre),
      bajos: l.bajos.map((x) => x.nombre),
      faltanParaMenu: l.menu.faltan.map((x) => x.nombre), fuenteMenu: l.menu.fuente, menuIncompleto: l.menu.incompleto, errorCompras: ultimaSync.error,
      listaPendiente: D().lista.filter((x) => !x.hecho).map((x) => x.nombre),
      pendientesQuipu: salida.d.pendientesQuipu.length, pendientesBilletera: salida.d.pendientesBilletera.length,
    };
  }],
  ["GET", "/api/salida", () => ({ ok: true, pendientesQuipu: salida.d.pendientesQuipu, pendientesBilletera: salida.d.pendientesBilletera })],
  ["POST", "/api/salida/entregados", async (req) => {
    const b = await leerCuerpo(req);
    recuperarGastos(alm, salida);
    if (b.lista !== "pendientesBilletera" || !Array.isArray(b.ids)) throw new ErrorHttp(400, "Solo se confirma la cola de gastos por esta ruta");
    const lista = b.lista;
    salida.marcarEntregados(lista, Array.isArray(b.ids) ? b.ids : []);
    return { ok: true };
  }],
  ["POST", "/api/avisos/revisar", async () => ({ ok: true, nuevos: revisarAvisos(), ...(await entregarAQuipu(salida, cfg, "despensa")) })],
];

crearServidor({ nombre: "Despensa", host: "127.0.0.1", puerto: PUERTO, dirPublico: path.join(DIR, "public"), rutas, tls: !ensayo && cfg.https === true ? tlsLocal(AJUSTES, PUERTO_SEGURO) : null });

if (!ensayo) cada(60 * 60 * 1000, async () => {
  sincronizarComprasExcel();
  revisarAvisos();
  const r = await entregarAQuipu(salida, cfg, "despensa");
  if (r.error) console.log(`${ahoraISO()} Quipu: ${r.error} (los avisos siguen en la cola privada)`);
});
