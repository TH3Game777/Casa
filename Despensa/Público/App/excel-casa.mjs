// excel-casa.mjs — lee (solo lectura) los libros de la configuración privada:
//   · «Compras Supermercados.xlsx»: facturas e ítems → entran al inventario sin volver a digitarlos.
//   · «Menu Semanal.xlsx», hoja MenuApp: platos por día → lista de mercado (con las recetas de Despensa).
// Nunca se escribe en estos archivos.

import fs from "node:fs";
import { abrirXlsx, fechaExcel } from "./xlsx.mjs";

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const UNI = { gramos: ["g", 1], gramo: ["g", 1], g: ["g", 1], gr: ["g", 1], kg: ["g", 1000], kilo: ["g", 1000], cm3: ["ml", 1], ml: ["ml", 1], litro: ["ml", 1000], l: ["ml", 1000], lt: ["ml", 1000], unidad: ["und", 1], und: ["und", 1], unidades: ["und", 1] };

function indices(cabecera, nombres) {
  const c = cabecera.map(sinTildes);
  const r = {};
  for (const [k, opciones] of Object.entries(nombres)) r[k] = c.findIndex((x) => opciones.includes(x));
  return r;
}

export function leerComprasExcel(ruta) {
  if (!ruta || !fs.existsSync(ruta)) return { ok: false, motivo: "No encuentro el Excel de compras", facturas: [], categorias: [] };
  const x = abrirXlsx(ruta);
  const listas = x.leer("Listas") || [];
  const categorias = listas.slice(1).map((f) => f[0]).filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim());
  const fac = x.leer("Facturas") || [];
  const its = x.leer("Items") || [];
  if (!fac.length || !its.length) return { ok: false, motivo: "El Excel no tiene hojas Facturas e Items", facturas: [], categorias };
  const fi = indices(fac[0], { id: ["id factura"], fecha: ["fecha"], comercio: ["comercio"], total: ["total factura"], billetera: ["id billetera"] });
  const ii = indices(its[0], { id: ["id factura"], nombre: ["nombre de uso personal"], desc: ["descripcion comercial"], cat: ["categoria"], cant: ["cantidad"], vr: ["vr total"], vu: ["vr unitario"], pres: ["presentacion"], uni: ["unidad"] });
  if (fi.id < 0 || fi.fecha < 0 || ii.id < 0 || (ii.nombre < 0 && ii.desc < 0)) {
    return { ok: false, motivo: "Revisa los encabezados de Facturas e Items.", facturas: [], categorias };
  }
  const facturas = new Map();
  for (const f of fac.slice(1)) {
    const id = f[fi.id];
    if (!id) continue;
    facturas.set(String(id), { id: String(id), fecha: fechaExcel(f[fi.fecha]) || (typeof f[fi.fecha] === "string" ? f[fi.fecha].slice(0, 10) : null), comercio: f[fi.comercio] || "", total: typeof f[fi.total] === "number" ? f[fi.total] : null, idBilletera: f[fi.billetera] || null, items: [] });
  }
  for (const f of its.slice(1)) {
    const factura = facturas.get(String(f[ii.id] || ""));
    const nombre = String(f[ii.nombre] || f[ii.desc] || "").trim();
    if (!factura || !nombre) continue;
    const paquetes = typeof f[ii.cant] === "number" ? f[ii.cant] : 1;
    const [unidad, factor] = UNI[sinTildes(f[ii.uni])] || ["und", 1];
    const pres = typeof f[ii.pres] === "number" && unidad !== "und" ? f[ii.pres] * factor : 1;
    const precio = typeof f[ii.vr] === "number" ? f[ii.vr] : typeof f[ii.vu] === "number" ? f[ii.vu] * paquetes : null;
    factura.items.push({ nombre, categoria: f[ii.cat] || null, cantidad: Math.round(paquetes * pres * 100) / 100, unidad, precio });
  }
  return { ok: true, categorias, facturas: [...facturas.values()].filter((f) => f.fecha && f.items.length) };
}

const DIAS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

// Platos de los próximos días según la hoja MenuApp. Devuelve [{ dia, comida, plato }].
export function leerMenuSemanal(ruta, hoja, fechas) {
  if (!ruta || !fs.existsSync(ruta)) return { ok: false, motivo: "No encuentro Menu Semanal.xlsx", platos: [] };
  const x = abrirXlsx(ruta);
  const filas = x.leer(hoja) || [];
  const iCab = filas.findIndex((f) => (f || []).some((v) => sinTildes(v) === "lunes"));
  if (iCab < 0) return { ok: false, motivo: `La hoja ${hoja} no tiene los días de la semana`, platos: [] };
  const colDia = {};
  filas[iCab].forEach((v, i) => { const d = DIAS.indexOf(sinTildes(v)); if (d >= 0) colDia[d] = i; });
  const primeraCol = Math.min(...Object.values(colDia));
  const platos = [];
  let comida = "";
  for (const f of filas.slice(iCab + 1)) {
    if (!f) continue;
    const etiqueta = f.slice(0, primeraCol).filter((v) => typeof v === "string" && v.trim());
    if (etiqueta[0] && f.slice(0, 2).some((v) => typeof v === "string" && v.trim())) comida = String(f.slice(0, primeraCol).find((v) => typeof v === "string" && v.trim()) || comida).trim();
    for (const fecha of fechas) {
      const d = new Date(fecha + "T12:00:00Z").getUTCDay();
      const v = f[colDia[d]];
      if (typeof v !== "string" || !v.trim()) continue;
      for (const plato of v.split(/\s\+\s|\n/).map((s) => s.trim()).filter(Boolean)) platos.push({ dia: fecha, comida, plato });
    }
  }
  // Platos que también están en la hoja del servicio (MenuEnvio): llegan preparados.
  const envio = new Set();
  for (const f of x.leer("MenuEnvio") || []) for (const v of f || []) if (typeof v === "string") for (const p of v.split(/\s\+\s|\n/)) envio.add(sinTildes(p));
  for (const p of platos) p.envio = envio.has(sinTildes(p.plato));
  return { ok: true, platos };
}
