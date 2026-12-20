// xlsx.mjs — lector mínimo de Excel (.xlsx) sin dependencias, solo para leer celdas como texto o número.
// Un .xlsx es un ZIP con XML adentro; aquí se lee el índice del ZIP y se descomprime con zlib.

import fs from "node:fs";
import zlib from "node:zlib";

function leerZip(buf) {
  let fin = buf.length - 22;
  while (fin >= 0 && buf.readUInt32LE(fin) !== 0x06054b50) fin--;
  if (fin < 0) throw new Error("No parece un archivo .xlsx");
  const total = buf.readUInt16LE(fin + 10);
  let p = buf.readUInt32LE(fin + 16);
  const archivos = new Map();
  for (let i = 0; i < total; i++) {
    const metodo = buf.readUInt16LE(p + 10);
    const tam = buf.readUInt32LE(p + 20);
    const nLen = buf.readUInt16LE(p + 28), eLen = buf.readUInt16LE(p + 30), cLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString("utf8", p + 46, p + 46 + nLen);
    archivos.set(nombre, () => {
      const inicio = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const datos = buf.subarray(inicio, inicio + tam);
      return (metodo === 8 ? zlib.inflateRawSync(datos) : datos).toString("utf8");
    });
    p += 46 + nLen + eLen + cLen;
  }
  return archivos;
}

const desXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
const textoDe = (xml) => desXml([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
function columna(ref) {
  let n = 0;
  for (const c of ref.replace(/\d+/g, "")) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

// Devuelve { hojas: [nombres], leer(nombre) → filas (arreglos de valores, null si vacío) }
export function abrirXlsx(ruta) {
  const zip = leerZip(fs.readFileSync(ruta));
  const leerArchivo = (n) => (zip.has(n) ? zip.get(n)() : null);
  const compartidos = [];
  const ss = leerArchivo("xl/sharedStrings.xml");
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) compartidos.push(textoDe(m[1]));
  const libro = leerArchivo("xl/workbook.xml") || "";
  const rels = leerArchivo("xl/_rels/workbook.xml.rels") || "";
  const destino = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [m[0].match(/Id="([^"]+)"/)?.[1], m[0].match(/Target="([^"]+)"/)?.[1]]));
  const hojas = [...libro.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    nombre: desXml(m[0].match(/name="([^"]*)"/)[1]),
    archivo: "xl/" + String(destino.get(m[0].match(/r:id="([^"]+)"/)?.[1]) || "").replace(/^\/?xl\//, ""),
  }));
  return {
    hojas: hojas.map((h) => h.nombre),
    leer(nombre) {
      const h = hojas.find((x) => x.nombre === nombre);
      if (!h) return null;
      const xml = leerArchivo(h.archivo);
      if (!xml) return null;
      const filas = [];
      for (const fm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const r = Number(fm[0].match(/\br="(\d+)"/)?.[1] || filas.length + 1) - 1;
        const fila = [];
        for (const cm of (fm[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = cm[1].match(/\br="([A-Z]+\d+)"/)?.[1];
          const tipo = cm[1].match(/\bt="([^"]+)"/)?.[1];
          const cuerpo = cm[2] || "";
          let v = cuerpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          if (tipo === "s") v = compartidos[Number(v)];
          else if (tipo === "inlineStr") v = textoDe(cuerpo);
          else if (tipo === "str" || tipo === "e") v = v === undefined ? undefined : desXml(v);
          else if (v !== undefined) v = Number(v);
          if (v === undefined || v === "") continue;
          fila[ref ? columna(ref) : fila.length] = v;
        }
        filas[r] = fila;
      }
      return Array.from(filas, (f) => Array.from(f || [], (x) => x ?? null));
    },
  };
}

// Fecha de Excel (número de días desde 1899-12-30) a AAAA-MM-DD.
export const fechaExcel = (n) => (typeof n === "number" ? new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000).toISOString().slice(0, 10) : null);
