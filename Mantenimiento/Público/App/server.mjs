import { operarUnaVez, recuperarGastos } from "../../../_compartido/Público/App/nucleo.mjs";
// Mantenimiento — casa, vehículo y equipos: qué toca, cuándo fue el último servicio y cuánto costó.
// Avisa a Quipu antes del próximo servicio y deja los costos listos para Billetera.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Almacen, Salida, crearServidor, tlsLocal, leerCuerpo, abrirInstalacion, VERSION, entregarAQuipu, ErrorHttp, cada,
  hoy, sumarDias, sumarMeses, diasEntre, nuevoId, ahoraISO, texto, dia, numero,
} from "../../../_compartido/Público/App/nucleo.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const { DATOS, AJUSTES, RAIZ_V2, ensayo, cfg } = abrirInstalacion(DIR, "Mantenimiento", {
  avisarDias: 14, avisarKm: 500
});
const PUERTO = ensayo ? 0 : Number(process.env.MANTENIMIENTO_PORT || 4191);
const PUERTO_SEGURO = Number(process.env.MANTENIMIENTO_HTTPS_PORT || 4196);

export const CATEGORIAS = {
  vehiculo: { nombre: "Vehículo", icono: "🚗" },
  moto: { nombre: "Moto", icono: "🏍️" },
  casa: { nombre: "Casa", icono: "🏠" },
  equipo: { nombre: "Equipo", icono: "🔌" },
  otro: { nombre: "Otro", icono: "🧰" },
};

// Sugerencias para empezar rápido. Se pueden editar después.
export const PLANTILLAS = {
  vehiculo: [
    { nombre: "Cambio de aceite y filtro", cadaMeses: 6, cadaKm: 5000 },
    { nombre: "Rotación y revisión de llantas", cadaMeses: 6, cadaKm: 10000 },
    { nombre: "Revisión de frenos", cadaMeses: 12, cadaKm: 20000 },
    { nombre: "Filtro de aire", cadaMeses: 12, cadaKm: 15000 },
    { nombre: "Alineación y balanceo", cadaMeses: 12, cadaKm: 10000 },
    { nombre: "Líquido de frenos", cadaMeses: 24, cadaKm: null },
    { nombre: "Batería (revisión)", cadaMeses: 12, cadaKm: null },
  ],
  moto: [
    { nombre: "Cambio de aceite", cadaMeses: 4, cadaKm: 3000 },
    { nombre: "Kit de arrastre (cadena)", cadaMeses: 6, cadaKm: 5000 },
    { nombre: "Revisión de frenos", cadaMeses: 6, cadaKm: 6000 },
    { nombre: "Filtro de aire", cadaMeses: 12, cadaKm: 8000 },
  ],
  casa: [
    { nombre: "Cambio de filtro de agua", cadaMeses: 6, cadaKm: null },
    { nombre: "Fumigación", cadaMeses: 6, cadaKm: null },
    { nombre: "Revisión de gas", cadaMeses: 12, cadaKm: null },
    { nombre: "Limpieza de tanque", cadaMeses: 6, cadaKm: null },
    { nombre: "Pilas de detectores de humo", cadaMeses: 12, cadaKm: null },
  ],
  equipo: [
    { nombre: "Limpieza interna y pasta térmica (PC)", cadaMeses: 12, cadaKm: null },
    { nombre: "Filtro del aire acondicionado", cadaMeses: 3, cadaKm: null },
    { nombre: "Descalcificar cafetera", cadaMeses: 2, cadaKm: null },
    { nombre: "Limpieza de lavadora", cadaMeses: 1, cadaKm: null },
  ],
  otro: [],
};

const alm = new Almacen(path.join(DATOS, "mantenimiento.json"), { version: 1, activos: [], tareas: [], servicios: [], lecturas: [] });
const salida = new Salida(DATOS);
recuperarGastos(alm, salida);
const D = () => alm.datos;

const buscar = (lista, id, que) => {
  const x = D()[lista].find((y) => y.id === id);
  if (!x) throw new ErrorHttp(404, `${que} no encontrado`);
  return x;
};

// ---------- Kilometraje ----------
// Ritmo de uso (km por día) según las lecturas de los últimos ~180 días.
function ritmoKm(activoId) {
  const ls = D().lecturas.filter((l) => l.activoId === activoId).sort((a, b) => a.fecha.localeCompare(b.fecha));
  if (ls.length < 2) return null;
  const ultima = ls.at(-1);
  const desde = ls.find((l) => diasEntre(l.fecha, ultima.fecha) <= 180) || ls[0];
  const dias = diasEntre(desde.fecha, ultima.fecha);
  if (dias < 7 || ultima.km <= desde.km) return null;
  return (ultima.km - desde.km) / dias;
}
function kmActual(activoId) {
  const ls = D().lecturas.filter((l) => l.activoId === activoId).sort((a, b) => a.fecha.localeCompare(b.fecha) || a.km - b.km);
  return ls.length ? ls.at(-1) : null;
}
function anotarKm(activoId, km, fecha) {
  if (km === null || km === undefined) return;
  D().lecturas.push({ id: nuevoId(), activoId, km, fecha: fecha || hoy() });
}

// ---------- Próximo servicio ----------
export function proximo(tarea, dHoy = hoy()) {
  const lectura = kmActual(tarea.activoId);
  const ritmo = ritmoKm(tarea.activoId);
  const avisarDias = tarea.avisarDias ?? cfg.avisarDias;
  const avisarKm = tarea.avisarKm ?? cfg.avisarKm;
  let fechaPorTiempo = null, kmProximo = null, fechaPorKm = null, kmFaltan = null;
  if (tarea.cadaMeses && tarea.ultimaFecha) fechaPorTiempo = sumarMeses(tarea.ultimaFecha, tarea.cadaMeses);
  if (tarea.cadaDias && tarea.ultimaFecha) fechaPorTiempo = sumarDias(tarea.ultimaFecha, tarea.cadaDias);
  if (tarea.cadaKm && tarea.ultimoKm !== null && tarea.ultimoKm !== undefined) {
    kmProximo = tarea.ultimoKm + tarea.cadaKm;
    if (lectura) {
      kmFaltan = kmProximo - lectura.km;
      if (ritmo) fechaPorKm = sumarDias(lectura.fecha, Math.max(0, Math.round(kmFaltan / ritmo)));
    }
  }
  const fechas = [fechaPorTiempo, fechaPorKm].filter(Boolean).sort();
  const fecha = fechas[0] || null;
  const dias = fecha ? diasEntre(dHoy, fecha) : null;
  let estado = "al-dia";
  if (!tarea.ultimaFecha && tarea.ultimoKm == null) estado = "sin-registro";
  else if ((dias !== null && dias < 0) || (kmFaltan !== null && kmFaltan < 0)) estado = "vencida";
  else if ((dias !== null && dias <= avisarDias) || (kmFaltan !== null && kmFaltan <= avisarKm)) estado = "pronto";
  const motivo = fecha === fechaPorKm && fechaPorKm ? "km" : "tiempo";
  return { fecha, dias, kmProximo, kmFaltan, estado, motivo, estimadoPorKm: !!fechaPorKm && fecha === fechaPorKm };
}

const vistaTarea = (t) => ({ ...t, proximo: proximo(t) });
function vistaActivo(a) {
  const tareas = D().tareas.filter((t) => t.activoId === a.id && t.activa !== false).map(vistaTarea);
  const lectura = kmActual(a.id);
  const gasto12m = D().servicios.filter((s) => s.activoId === a.id && s.fecha >= sumarMeses(hoy(), -12)).reduce((s, x) => s + (x.costo || 0), 0);
  return {
    ...a, ...CATEGORIAS[a.categoria] && { categoriaNombre: CATEGORIAS[a.categoria].nombre, icono: CATEGORIAS[a.categoria].icono },
    km: lectura?.km ?? null, kmFecha: lectura?.fecha ?? null, kmPorDia: ritmoKm(a.id),
    tareas, gasto12m,
    vencidas: tareas.filter((t) => t.proximo.estado === "vencida").length,
    pronto: tareas.filter((t) => t.proximo.estado === "pronto").length,
  };
}

function limpiarActivo(b, previo = {}) {
  const categoria = CATEGORIAS[b.categoria] ? b.categoria : previo.categoria || "otro";
  const nombre = texto(b.nombre, 100);
  if (!nombre) throw new ErrorHttp(400, "Ponle un nombre");
  return {
    ...previo, categoria, nombre,
    detalle: texto(b.detalle, 200), referencia: texto(b.referencia, 60), ubicacion: texto(b.ubicacion, 100),
    compra: dia(b.compra), notas: texto(b.notas, 3000), archivado: !!b.archivado,
    creado: previo.creado || ahoraISO(), actualizado: ahoraISO(),
  };
}
function limpiarTarea(b, previo = {}) {
  const nombre = texto(b.nombre, 120);
  if (!nombre) throw new ErrorHttp(400, "La tarea necesita un nombre");
  const t = {
    ...previo, nombre,
    activoId: previo.activoId || texto(b.activoId, 60),
    cadaMeses: numero(b.cadaMeses, { min: 0, max: 240 }) || null,
    cadaDias: numero(b.cadaDias, { min: 0, max: 3650 }) || null,
    cadaKm: numero(b.cadaKm, { min: 0, max: 1e6 }) || null,
    ultimaFecha: dia(b.ultimaFecha) ?? previo.ultimaFecha ?? null,
    ultimoKm: numero(b.ultimoKm, { min: 0 }) ?? previo.ultimoKm ?? null,
    avisarDias: numero(b.avisarDias, { min: 0, max: 365 }),
    avisarKm: numero(b.avisarKm, { min: 0, max: 1e5 }),
    notas: texto(b.notas, 2000), activa: b.activa !== false,
    creado: previo.creado || ahoraISO(), actualizado: ahoraISO(),
  };
  if (!t.cadaMeses && !t.cadaDias && !t.cadaKm) throw new ErrorHttp(400, "Indica cada cuántos meses o kilómetros");
  buscar("activos", t.activoId, "Activo");
  return t;
}

// ---------- Avisos ----------
function revisarAvisos() {
  let nuevos = 0;
  for (const t of D().tareas) {
    if (t.activa === false) continue;
    const a = D().activos.find((x) => x.id === t.activoId);
    if (!a || a.archivado) continue;
    const p = proximo(t);
    if (p.estado !== "pronto" && p.estado !== "vencida") continue;
    const marca = `${t.ultimaFecha || ""}|${t.ultimoKm ?? ""}`;
    const cuando = [p.fecha ? `hacia el ${p.fecha}` : "", p.kmFaltan !== null ? (p.kmFaltan < 0 ? `pasado por ${-p.kmFaltan} km` : `faltan ${p.kmFaltan} km`) : ""].filter(Boolean).join(", ");
    const titulo = `${p.estado === "vencida" ? "Atrasado" : "Toca pronto"}: ${t.nombre} — ${a.nombre}${cuando ? ` (${cuando})` : ""}`;
    if (salida.avisarQuipu(`tarea:${t.id}:${marca}:${p.estado}`, {
      titulo, fecha: hoy(), vence: p.fecha, etapa: p.estado, origen: "mantenimiento", origenId: t.id, activo: a.nombre,
    })) nuevos++;
  }
  return nuevos;
}

// ---------- Rutas ----------
const rutas = [
  ["GET", "/api/salud", () => ({ ok: true, app: "Mantenimiento", version: VERSION, instancia: cfg.instancia, ensayo })],
  ["GET", "/api/catalogo", () => ({ ok: true, categorias: CATEGORIAS, plantillas: PLANTILLAS })],
  ["GET", "/api/todo", () => {
    const activos = D().activos.map(vistaActivo);
    const proximas = activos.filter((a) => !a.archivado).flatMap((a) => a.tareas.map((t) => ({ ...t, activo: a.nombre, icono: a.icono })))
      .sort((x, y) => {
        const orden = { vencida: 0, pronto: 1, "sin-registro": 2, "al-dia": 3 };
        return orden[x.proximo.estado] - orden[y.proximo.estado] || (x.proximo.fecha || "9999").localeCompare(y.proximo.fecha || "9999");
      });
    const servicios = [...D().servicios].sort((a, b) => b.fecha.localeCompare(a.fecha)).map((s) => ({
      ...s, activo: D().activos.find((a) => a.id === s.activoId)?.nombre || "—",
      tareasNombres: s.tareaIds.map((id) => D().tareas.find((t) => t.id === id)?.nombre).filter(Boolean),
    }));
    return { ok: true, hoy: hoy(), activos, proximas, servicios };
  }],
  ["POST", "/api/activos", async (req) => {
    const b = await leerCuerpo(req);
    const a = { id: nuevoId(), ...limpiarActivo(b) };
    D().activos.push(a);
    anotarKm(a.id, numero(b.km, { min: 0 }), hoy());
    // Plantillas elegidas al crear el activo.
    for (const nombre of Array.isArray(b.plantillas) ? b.plantillas : []) {
      const p = (PLANTILLAS[a.categoria] || []).find((x) => x.nombre === nombre);
      if (p) D().tareas.push({ id: nuevoId(), activoId: a.id, ...p, ultimaFecha: null, ultimoKm: null, avisarDias: null, avisarKm: null, notas: "", activa: true, creado: ahoraISO() });
    }
    alm.guardar();
    return { ok: true, activo: vistaActivo(a) };
  }],
  ["PUT", /^\/api\/activos\/([\w-]+)$/, async (req, _res, m) => {
    const a = buscar("activos", m[1], "Activo");
    Object.assign(a, limpiarActivo(await leerCuerpo(req), a));
    alm.guardar();
    return { ok: true, activo: vistaActivo(a) };
  }],
  ["POST", /^\/api\/activos\/([\w-]+)\/km$/, async (req, _res, m) => {
    const a = buscar("activos", m[1], "Activo");
    const b = await leerCuerpo(req);
    const km = numero(b.km, { min: 0, nulo: false });
    const ultimo = kmActual(a.id);
    if (ultimo && km < ultimo.km && !b.forzar) throw new ErrorHttp(400, `Es menos que la última lectura (${ultimo.km} km)`);
    anotarKm(a.id, km, dia(b.fecha) || hoy());
    alm.guardar();
    revisarAvisos();
    return { ok: true, activo: vistaActivo(a) };
  }],
  ["POST", "/api/tareas", async (req) => {
    const t = { id: nuevoId(), ...limpiarTarea(await leerCuerpo(req)) };
    D().tareas.push(t);
    alm.guardar();
    revisarAvisos();
    return { ok: true, tarea: vistaTarea(t) };
  }],
  ["PUT", /^\/api\/tareas\/([\w-]+)$/, async (req, _res, m) => {
    const t = buscar("tareas", m[1], "Tarea");
    Object.assign(t, limpiarTarea(await leerCuerpo(req), t));
    alm.guardar();
    revisarAvisos();
    return { ok: true, tarea: vistaTarea(t) };
  }],
  ["DELETE", /^\/api\/tareas\/([\w-]+)$/, (_req, _res, m) => {
    const t = buscar("tareas", m[1], "Tarea");
    t.activa = false; // se conserva para el historial
    alm.guardar();
    return { ok: true };
  }],
  // Registrar un servicio hecho: actualiza las tareas, el kilometraje y manda el costo a Billetera.
  ["POST", "/api/servicios", async (req) => {
    const b = await leerCuerpo(req);
    const registroId = operarUnaVez(alm, salida, "servicio", b, (reservarGasto) => {
      const a = buscar("activos", texto(b.activoId, 60), "Activo");
      const fecha = dia(b.fecha) || hoy();
      const km = numero(b.km, { min: 0 });
      const tareaIds = (Array.isArray(b.tareaIds) ? b.tareaIds : []).filter((id) => D().tareas.some((t) => t.id === id && t.activoId === a.id));
      const s = {
        id: nuevoId(), activoId: a.id, fecha, km, tareaIds,
        descripcion: texto(b.descripcion, 200), costo: numero(b.costo, { min: 0 }), proveedor: texto(b.proveedor, 120),
        notas: texto(b.notas, 2000), aBilletera: !!b.aBilletera, creado: ahoraISO(),
      };
      if (!tareaIds.length && !s.descripcion) throw new ErrorHttp(400, "Elige qué se hizo o escribe una descripción");
      D().servicios.push(s);
      for (const id of tareaIds) {
        const t = D().tareas.find((x) => x.id === id);
        if (!t.ultimaFecha || fecha >= t.ultimaFecha) { t.ultimaFecha = fecha; if (km !== null) t.ultimoKm = km; }
      }
      anotarKm(a.id, km, fecha);
      if (s.aBilletera && s.costo) {
        const que = s.descripcion || tareaIds.map((id) => D().tareas.find((t) => t.id === id).nombre).join(", ");
        reservarGasto({ fecha, valor: s.costo, descripcion: `${que} — ${a.nombre}`, categoria: `Mantenimiento · ${CATEGORIAS[a.categoria].nombre}`, comercio: s.proveedor, origen: "mantenimiento", origenId: s.id });
      }
      return s.id;
    });
    const actual = D().servicios.find(x => x.id === registroId);
    if (!actual) throw new ErrorHttp(410, "Esta operación ya se registró y se retiró posteriormente.");
    revisarAvisos();
    return { ok: true, operacionId: b.operacionId, servicio: actual };
  }],
  ["DELETE", /^\/api\/servicios\/([\w-]+)$/, (_req, _res, m) => {
    recuperarGastos(alm, salida);
    const s = buscar("servicios", m[1], "Servicio");
    D().servicios = D().servicios.filter((x) => x.id !== s.id);
    salida.quitarGasto(s.id); // si aún no se había pasado a Billetera
    // Recalcular la última vez de cada tarea afectada.
    for (const id of s.tareaIds) {
      const t = D().tareas.find((x) => x.id === id);
      const resto = D().servicios.filter((x) => x.tareaIds.includes(id)).sort((x, y) => y.fecha.localeCompare(x.fecha));
      t.ultimaFecha = resto[0]?.fecha ?? null;
      t.ultimoKm = resto[0]?.km ?? null;
    }
    alm.guardar();
    return { ok: true };
  }],

  ["GET", "/api/alfred/resumen", () => {
    const activos = D().activos.filter((a) => !a.archivado).map(vistaActivo);
    const tareas = activos.flatMap((a) => a.tareas.map((t) => ({ tarea: t.nombre, activo: a.nombre, ...t.proximo })));
    const mes = hoy().slice(0, 7);
    return {
      ok: true, app: "Mantenimiento", hoy: hoy(),
      activos: activos.length,
      vencidas: tareas.filter((t) => t.estado === "vencida"),
      pronto: tareas.filter((t) => t.estado === "pronto"),
      gastoMes: D().servicios.filter((s) => s.fecha.startsWith(mes)).reduce((x, s) => x + (s.costo || 0), 0),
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
  ["POST", "/api/avisos/revisar", async () => ({ ok: true, nuevos: revisarAvisos(), ...(await entregarAQuipu(salida, cfg, "mantenimiento")) })],
];

crearServidor({ nombre: "Mantenimiento", host: "127.0.0.1", puerto: PUERTO, dirPublico: path.join(DIR, "public"), rutas, tls: !ensayo && cfg.https === true ? tlsLocal(AJUSTES, PUERTO_SEGURO) : null });

if (!ensayo) cada(60 * 60 * 1000, async () => {
  revisarAvisos();
  const r = await entregarAQuipu(salida, cfg, "mantenimiento");
  if (r.error) console.log(`${ahoraISO()} Quipu: ${r.error} (los avisos siguen en la cola privada)`);
});
