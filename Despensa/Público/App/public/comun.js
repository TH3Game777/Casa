// comun.js — utilidades del navegador compartidas por Bóveda, Mantenimiento y Despensa.

const operacionesEnCurso = new Map();

function hexadecimal(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function enviarOperacion(ruta, opciones, serializado) {
  // Nunca persistir el cuerpo del formulario en el navegador. Leer y reservar
  // la clave antes de enviar, incluso si la conexión se pierde al responder.
  if (!globalThis.crypto?.subtle) throw new Error("Para guardar usa HTTPS o la dirección local de este PC.");
  const bytes = new TextEncoder().encode(serializado);
  const clave = "casa:pendiente:" + hexadecimal(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  let operacionId;
  try {
    operacionId = localStorage.getItem(clave);
    if (!operacionId) {
      operacionId = hexadecimal(crypto.getRandomValues(new Uint8Array(16)));
      localStorage.setItem(clave, operacionId);
    }
  } catch {
    throw new Error("Habilita el almacenamiento local para poder reintentar este registro sin duplicarlo.");
  }
  const j = await solicitar(ruta, { ...opciones, body: { ...opciones.body, operacionId } });
  if (j.ok !== true || j.operacionId !== operacionId) {
    throw new Error("El servidor no confirmó la operación. Reintenta sin cambiar los datos.");
  }
  if (localStorage.getItem(clave) === operacionId) localStorage.removeItem(clave);
  return j;
}

export async function api(ruta, opciones = {}) {
  const protege = opciones.body && (opciones.method || "POST") === "POST" &&
    /^\/api\/(servicios|compras|documentos\/[\w-]+\/renovar)$/.test(ruta);
  if (!protege || opciones.body.operacionId) return solicitar(ruta, opciones);
  const serializado = JSON.stringify([ruta, opciones.body]);
  if (!operacionesEnCurso.has(serializado)) {
    const solicitud = enviarOperacion(ruta, opciones, serializado)
      .finally(() => operacionesEnCurso.delete(serializado));
    operacionesEnCurso.set(serializado, solicitud);
  }
  return operacionesEnCurso.get(serializado);
}

async function solicitar(ruta, opciones = {}) {
  const r = await fetch(ruta, {
    method: opciones.method || (opciones.body ? "POST" : "GET"),
    headers: opciones.body ? { "content-type": "application/json" } : {},
    body: opciones.body ? JSON.stringify(opciones.body) : undefined,
  });
  const j = await r.json().catch(() => ({ ok: false, error: `Respuesta inválida (${r.status})` }));
  if (!r.ok || j.ok === false) throw new Error(j.error || `Error ${r.status}`);
  return j;
}

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
export function fecha(d) {
  if (!d) return "—";
  const [y, m, dd] = d.split("-").map(Number);
  return `${dd} ${MESES[m - 1]} ${y}`;
}
export function hoy() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
export function diasHasta(d) {
  if (!d) return null;
  const a = Date.parse(hoy() + "T00:00:00Z"), b = Date.parse(d + "T00:00:00Z");
  return Math.round((b - a) / 86400000);
}
export function cuando(dias) {
  if (dias === null || dias === undefined) return "";
  if (dias === 0) return "hoy";
  if (dias === 1) return "mañana";
  if (dias === -1) return "ayer";
  if (dias < 0) return `hace ${-dias} días`;
  if (dias < 60) return `en ${dias} días`;
  const meses = Math.round(dias / 30.4);
  return meses < 24 ? `en ${meses} meses` : `en ${Math.round(dias / 365)} años`;
}
export const pesos = (n) => (n === null || n === undefined || n === "" ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n));
export const num = (n) => (n === null || n === undefined ? "—" : new Intl.NumberFormat("es-CO").format(n));

let temporizador;
export function aviso(texto) {
  let el = $("#aviso");
  if (!el) { el = document.createElement("div"); el.id = "aviso"; document.body.append(el); }
  el.textContent = texto;
  el.classList.add("ver");
  clearTimeout(temporizador);
  temporizador = setTimeout(() => el.classList.remove("ver"), 3200);
}

// Lee un formulario a objeto; los checkbox dan true/false.
export function datosDe(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    o[el.name] = el.type === "checkbox" ? el.checked : el.value;
  }
  return o;
}
export function llenar(form, obj = {}) {
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === "checkbox") el.checked = !!obj[el.name];
    else el.value = obj[el.name] ?? el.dataset.defecto ?? "";
  }
}

export function pestanas(onCambio) {
  const botones = $$("nav.pestanas button");
  const mostrar = (id) => {
    for (const b of botones) b.setAttribute("aria-selected", String(b.dataset.vista === id));
    for (const s of $$("section.vista")) s.classList.toggle("oculto", s.id !== id);
    try { localStorage.setItem(`${location.port}-vista`, id); } catch {}
    onCambio?.(id);
  };
  for (const b of botones) b.addEventListener("click", () => mostrar(b.dataset.vista));
  let inicial = botones[0]?.dataset.vista;
  try { const g = localStorage.getItem(`${location.port}-vista`); if (g && botones.some((b) => b.dataset.vista === g)) inicial = g; } catch {}
  mostrar(inicial);
  return mostrar;
}

export function semaforo(dias, alertaDesde = 30) {
  if (dias === null || dias === undefined) return "";
  if (dias < 0) return "mal";
  if (dias <= Math.min(7, alertaDesde)) return "mal";
  if (dias <= alertaDesde) return "alerta";
  return "bien";
}
