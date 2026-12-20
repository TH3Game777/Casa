// kuxtal.mjs — lee (solo lectura) los menús de Kuxtal para armar la lista de mercado.
// La configuración privada indica dónde leer el estado de Kuxtal. Como su forma puede cambiar,
// aquí se busca de forma tolerante: cualquier objeto con una fecha/día y una lista de ingredientes.
// Si cambias el formato en Kuxtal, ajusta solo este archivo.

import fs from "node:fs";
import { leerLinea } from "./ingredientes.mjs";

const CLAVE_ING = /^(ingredientes?|ingredients?|items|alimentos|foods)$/i;
const CLAVE_FECHA = /^(fecha|date|day|dia|día|dayKey|plannedFor)$/i;
const CLAVE_NOMBRE = /^(nombre|name|titulo|title|alimento|food|label)$/i;
const CLAVE_CANT = /^(cantidad|qty|quantity|amount|grams|gramos|g)$/i;
const CLAVE_UNI = /^(unidad|unit|units)$/i;

function aIngrediente(x) {
  if (typeof x === "string") return leerLinea(x);
  if (x && typeof x === "object") {
    const k = Object.keys(x);
    const nombre = x[k.find((c) => CLAVE_NOMBRE.test(c))];
    if (!nombre) return null;
    const cant = x[k.find((c) => CLAVE_CANT.test(c))];
    const uni = x[k.find((c) => CLAVE_UNI.test(c))];
    const texto = [nombre, cant !== undefined ? `, ${cant} ${uni || (/^(grams|gramos|g)$/i.test(k.find((c) => CLAVE_CANT.test(c)) || "") ? "g" : "")}` : ""].join("");
    return leerLinea(texto) || leerLinea(String(nombre));
  }
  return null;
}

// Recorre el JSON y junta { dia, comida, ingrediente } de lo que parezca un menú.
function recorrer(nodo, contexto, salida, profundidad = 0) {
  if (!nodo || typeof nodo !== "object" || profundidad > 12) return;
  if (Array.isArray(nodo)) { for (const x of nodo) recorrer(x, contexto, salida, profundidad + 1); return; }
  const claves = Object.keys(nodo);
  const kFecha = claves.find((c) => CLAVE_FECHA.test(c) && typeof nodo[c] === "string" && /^\d{4}-\d{2}-\d{2}/.test(nodo[c]));
  const ctx = { ...contexto };
  if (kFecha) ctx.dia = nodo[kFecha].slice(0, 10);
  const kNombre = claves.find((c) => CLAVE_NOMBRE.test(c) && typeof nodo[c] === "string");
  if (kNombre) ctx.comida = nodo[kNombre];
  for (const c of claves) {
    const v = nodo[c];
    if (CLAVE_ING.test(c) && Array.isArray(v)) {
      for (const x of v) {
        const ing = aIngrediente(x);
        if (ing) salida.push({ ...ing, dia: ctx.dia || null, comida: ctx.comida || null });
      }
    } else if (CLAVE_ING.test(c) && typeof v === "string") {
      for (const l of v.split(/\n|;/)) { const ing = leerLinea(l); if (ing) salida.push({ ...ing, dia: ctx.dia || null, comida: ctx.comida || null }); }
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(c)) {
      recorrer(v, { ...ctx, dia: c }, salida, profundidad + 1);
    } else if (typeof v === "object") {
      // Solo se entra en ramas que suenan a menú/plan, o en cualquier rama si ya estamos dentro de una.
      if (ctx.enMenu || /menu|menú|plan|semana|week|meal|comida|receta|recipe/i.test(c)) recorrer(v, { ...ctx, enMenu: true }, salida, profundidad + 1);
    }
  }
}

export function menuDeKuxtal(archivo, desde, hasta) {
  if (!archivo || !fs.existsSync(archivo)) return { ok: false, motivo: "No encuentro el archivo de Kuxtal", archivo, items: [] };
  let datos;
  try { datos = JSON.parse(fs.readFileSync(archivo, "utf8")); } catch (e) { return { ok: false, motivo: `No pude leer Kuxtal: ${e.message}`, archivo, items: [] }; }
  const todos = [];
  recorrer(datos, {}, todos);
  const conFecha = todos.filter((x) => x.dia);
  // Si hay fechas, solo los días pedidos; si el menú no tiene fechas (plantilla semanal), todo.
  const items = conFecha.length ? conFecha.filter((x) => x.dia >= desde && x.dia <= hasta) : todos;
  return { ok: true, archivo, items, encontrados: todos.length, conFecha: conFecha.length };
}
