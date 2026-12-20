// ingredientes.mjs — entender líneas de ingredientes como las de los menús de Kuxtal / Menu.xlsx:
//   "Avena en hojuelas, 48 g"   "Quinoa cocida: 100 g"   "3 huevos de gallina crudos (150 g aprox.)"
//   "Leche descremada , 100 ml" "Papa criolla cocida: 180 g (5 medianas)"   "½ aguacate mediano (60 g)"

const FRACCIONES = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅕": 0.2, "⅛": 0.125 };
const UNIDADES = {
  g: "g", gr: "g", grs: "g", gramos: "g", gramo: "g", kg: "kg", kilo: "kg", kilos: "kg",
  ml: "ml", cc: "ml", l: "l", lt: "l", litro: "l", litros: "l",
  und: "und", uds: "und", ud: "und", unidad: "und", unidades: "und", u: "und",
  tajada: "tajada", tajadas: "tajada", lata: "lata", latas: "lata", taza: "taza", tazas: "taza",
  cucharada: "cda", cucharadas: "cda", cda: "cda", cdta: "cdta", cucharadita: "cdta",
};
// Palabras que describen la preparación y no cambian qué hay que comprar.
const RUIDO = /\b(cocid[oa]s?|crud[oa]s?|picad[oa]s?|rallad[oa]s?|desgranad[oa]|al vapor|asad[oa]s?|fresc[oa]s?|natural|regular|cualquier variedad|en agua|magra?|con piel|aprox\.?|mediana?s?|pequeñ[oa]s?|grandes?|semi-gruesas?|delgadas?|de gallina|de vaca|de leche|colombiana|para desmechar|arco[ií]ris)\b/gi;

export function normalizar(nombre) {
  return String(nombre || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, " ")
    .replace(RUIDO, " ")
    .replace(/[^a-zñ ]+/g, " ")
    .replace(/\b(de|del|la|el|los|las|y|con|en|a)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
// Clave para comparar: sin plurales simples.
export function clave(nombre) {
  return normalizar(nombre).split(" ").map((w) => (w.length > 4 && w.endsWith("es") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).join(" ");
}

function aNumero(s) {
  if (!s) return null;
  s = s.trim();
  let total = 0, hay = false;
  const m = s.match(/^(\d+(?:[.,]\d+)?)?\s*([½⅓⅔¼¾⅕⅛])?$/);
  if (!m) return null;
  if (m[1]) { total += Number(m[1].replace(",", ".")); hay = true; }
  if (m[2]) { total += FRACCIONES[m[2]]; hay = true; }
  return hay ? total : null;
}

// Devuelve { nombre, clave, cantidad, unidad, texto } o null si la línea no parece un ingrediente.
export function leerLinea(linea) {
  let t = String(linea || "").replace(/\s+/g, " ").trim().replace(/^[-•*·]\s*/, "");
  if (!t || t.length > 120) return null;
  t = t.replace(/^(jugo|zumo) de\s+/i, "");
  if (/^\d+\.\s/.test(t) || /[.:]\s*$/.test(t) && t.split(" ").length > 8) return null; // pasos de preparación
  let cantidad = null, unidad = null, nombre = t;
  const NUM = "(\\d+(?:[.,]\\d+)?\\s*[½⅓⅔¼¾⅕⅛]?|[½⅓⅔¼¾⅕⅛])";
  const UNI = "([a-zA-Záéíóú]+\\.?)";
  // 1) "Nombre , 100 ml" / "Nombre: 100 g" / "Nombre 160 gr"
  let m = t.match(new RegExp(`^(.+?)\\s*[,:]?\\s+${NUM}\\s*${UNI}?\\b(.*)$`));
  if (m && !/^\d/.test(m[1])) {
    nombre = m[1];
    cantidad = aNumero(m[2]);
    unidad = UNIDADES[(m[3] || "").toLowerCase().replace(".", "")] || null;
    if (!unidad && m[3]) nombre = m[1]; // "Huevos 3uds" ya cubierto; palabra desconocida se ignora
    if (unidad === null && m[3] === undefined) unidad = "und";
  } else {
    // 2) "3 huevos (150 g)" / "½ aguacate mediano (60 g)" / "1 arepa colombiana (80 g)"
    m = t.match(new RegExp(`^${NUM}\\s*${UNI}?\\s+(?:de\\s+)?(.+)$`));
    if (m) {
      const u = UNIDADES[(m[2] || "").toLowerCase().replace(".", "")];
      cantidad = aNumero(m[1]);
      if (u) { unidad = u; nombre = m[3]; } else { unidad = "und"; nombre = `${m[2] || ""} ${m[3]}`; }
      // "3 huevos (150 g)": se compra por unidades, así que se conserva el conteo.
    } else if ((m = t.match(/^([^(]+?)\s*\((\d+(?:[.,]\d+)?)\s*(g|gr|ml)\b[^)]*\)\s*$/i))) {
      // 3) "Aguacate (30 g)"
      nombre = m[1]; cantidad = Number(m[2].replace(",", ".")); unidad = UNIDADES[m[3].toLowerCase()];
    } else {
      // 4) "Huevos 3uds"
      m = t.match(/^(.+?)\s+(\d+)\s*(uds?|und|unidades?)$/i);
      if (m) { nombre = m[1]; cantidad = Number(m[2]); unidad = "und"; }
    }
  }
  if (unidad === "kg") { cantidad = cantidad !== null ? cantidad * 1000 : null; unidad = "g"; }
  if (unidad === "l") { cantidad = cantidad !== null ? cantidad * 1000 : null; unidad = "ml"; }
  nombre = nombre.replace(/\(.*?\)/g, "").replace(/[,:;]+$/, "").replace(/^(jugo de|zumo de)\s+\d*\s*/i, "").trim();
  const k = clave(nombre);
  if (!k || k.length < 2) return null;
  return { nombre: nombre.charAt(0).toUpperCase() + nombre.slice(1), clave: k, cantidad, unidad, texto: t };
}

// Suma líneas repetidas (misma clave y unidad).
export function agrupar(items) {
  const mapa = new Map();
  for (const it of items) {
    if (!it) continue;
    const k = `${it.clave}|${it.unidad || ""}`;
    const prev = mapa.get(k);
    if (prev) {
      prev.cantidad = prev.cantidad !== null && it.cantidad !== null ? prev.cantidad + it.cantidad : prev.cantidad ?? it.cantidad;
      prev.veces += 1;
      if (it.dia && !prev.dias.includes(it.dia)) prev.dias.push(it.dia);
    } else {
      mapa.set(k, { ...it, veces: 1, dias: it.dia ? [it.dia] : [] });
    }
  }
  return [...mapa.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

// ¿Este producto de la despensa corresponde al ingrediente? Compara claves y alias.
export function coincide(producto, claveIng) {
  const claves = [clave(producto.nombre), ...(producto.alias || []).map(clave)].filter(Boolean);
  return claves.some((c) => c === claveIng || (c.length >= 4 && (claveIng.startsWith(c + " ") || claveIng === c)) || (claveIng.length >= 4 && c.startsWith(claveIng + " ")));
}
