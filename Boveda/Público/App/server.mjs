import { operarUnaVez, recuperarGastos } from "../../../_compartido/Público/App/nucleo.mjs";
// Bóveda de documentos — pasaporte, seguros, garantías, SOAT… y avisos antes de que venzan.
// Datos sensibles: los documentos y adjuntos viven en la instalación privada de este PC.
// Lo que sale hacia otras apps (Quipu, Alfred, Equipo Emergencias) nunca lleva números de documento.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Almacen, Salida, crearServidor, tlsLocal, leerCuerpo, abrirInstalacion, VERSION, entregarAQuipu, ErrorHttp, cada,
  hoy, sumarDias, diasEntre, nuevoId, ahoraISO, texto, dia, numero,
} from "../../../_compartido/Público/App/nucleo.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const { DATOS, AJUSTES, RAIZ_V2, ensayo, cfg } = abrirInstalacion(DIR, "Boveda", {
  
});
const PUERTO = ensayo ? 0 : Number(process.env.BOVEDA_PORT || 4193);
const PUERTO_SEGURO = Number(process.env.BOVEDA_HTTPS_PORT || 4194);
const ARCHIVOS = path.join(DATOS,"archivos");
fs.mkdirSync(ARCHIVOS,{recursive:true});

export const TIPOS = {
  pasaporte: { nombre: "Pasaporte", avisar: 180, icono: "🛂" },
  visa: { nombre: "Visa", avisar: 90, icono: "🌎" },
  cedula: { nombre: "Cédula", avisar: 0, icono: "🪪" },
  licencia: { nombre: "Licencia de conducción", avisar: 60, icono: "🚗" },
  soat: { nombre: "SOAT", avisar: 30, icono: "🛡️" },
  tecnomecanica: { nombre: "Revisión técnico-mecánica", avisar: 30, icono: "🔧" },
  tarjeta_propiedad: { nombre: "Tarjeta de propiedad", avisar: 0, icono: "📇" },
  seguro: { nombre: "Seguro / póliza", avisar: 30, icono: "☂️" },
  salud: { nombre: "Salud (EPS, prepagada)", avisar: 30, icono: "🩺" },
  garantia: { nombre: "Garantía", avisar: 30, icono: "🧾" },
  contrato: { nombre: "Contrato", avisar: 45, icono: "📄" },
  suscripcion: { nombre: "Suscripción / membresía", avisar: 15, icono: "🔁" },
  otro: { nombre: "Otro", avisar: 30, icono: "📁" },
};

const alm = new Almacen(path.join(DATOS, "boveda.json"), { version: 1, documentos: [], papelera: [] });
const salida = new Salida(DATOS);
recuperarGastos(alm, salida);
const D = () => alm.datos;

// ---------- Reglas ----------
function estadoDe(doc, dHoy = hoy()) {
  if (!doc.vencimiento) return { estado: "sin-vencimiento", dias: null };
  const dias = diasEntre(dHoy, doc.vencimiento);
  const avisar = doc.avisarDias ?? TIPOS[doc.tipo]?.avisar ?? 30;
  if (dias < 0) return { estado: "vencido", dias };
  if (dias <= Math.min(7, avisar)) return { estado: "urgente", dias };
  if (dias <= avisar) return { estado: "por-vencer", dias };
  return { estado: "vigente", dias };
}

export function enmascarar(numeroDoc) {
  const s = String(numeroDoc || "").replace(/\s/g, "");
  if (!s) return "";
  return s.length <= 4 ? "•".repeat(s.length) : `•••${s.slice(-4)}`;
}

function limpiarDoc(b, previo = {}) {
  const tipo = TIPOS[b.tipo] ? b.tipo : previo.tipo || "otro";
  const titulo = texto(b.titulo, 120) || TIPOS[tipo].nombre;
  const avisarDias = b.avisarDias === "" || b.avisarDias === undefined ? null : numero(b.avisarDias, { min: 0, max: 730 });
  return {
    ...previo,
    tipo,
    titulo,
    titular: texto(b.titular, 120),
    numero: texto(b.numero, 80),
    entidad: texto(b.entidad, 120),
    telefono: texto(b.telefono, 60),
    referencia: texto(b.referencia, 120), // placa, serial del equipo, n.º de póliza visible…
    expedicion: dia(b.expedicion),
    vencimiento: dia(b.vencimiento),
    avisarDias,
    valor: numero(b.valor, { min: 0 }),
    emergencia: !!b.emergencia,
    notas: texto(b.notas, 3000),
    archivos: previo.archivos || [],
    historial: previo.historial || [],
    creado: previo.creado || ahoraISO(),
    actualizado: ahoraISO(),
  };
}

const vista = (doc) => ({ ...doc, ...estadoDe(doc), tipoNombre: TIPOS[doc.tipo]?.nombre, icono: TIPOS[doc.tipo]?.icono });
const buscar = (id) => {
  const d = D().documentos.find((x) => x.id === id);
  if (!d) throw new ErrorHttp(404, "Documento no encontrado");
  return d;
};

// Avisos para Quipu: al entrar en la ventana de aviso, a 7 días y el día que vence. Sin números de documento.
// Los avisos anteriores podían incluir la referencia en el título. Reconstruirlos
// por ID, sin confiar en el título guardado y sin cambiar la clave de deduplicación.
function tituloAviso(doc, etapa, vence) {
  const nombre = doc ? doc.titulo + (doc.titular ? ` de ${doc.titular}` : "") : "Documento";
  if (etapa === "vencido") return `Venció ${nombre}`;
  if (etapa === "hoy") return `Vence hoy ${nombre}`;
  return vence ? `Renovar ${nombre} — vence el ${vence}` : `Revisar ${nombre}`;
}

function actualizarAvisosPrivados() {
  if (!salida.d.pendientesQuipu.length) return;
  const documentos = new Map(D().documentos.map(d => [d.id, d]));
  const limpios = salida.d.pendientesQuipu.map(({id, clave, creado, fecha, vence, tipo, etapa, origenId}) => ({
    id, clave, creado, titulo: tituloAviso(documentos.get(origenId), etapa, vence),
    fecha, vence, tipo, etapa, origen: "boveda", origenId,
  }));
  if (JSON.stringify(limpios) !== JSON.stringify(salida.d.pendientesQuipu)) {
    salida.d.pendientesQuipu = limpios;
    salida.alm.guardar();
  }
}
actualizarAvisosPrivados();

function revisarAvisos() {
  const dHoy = hoy();
  let nuevos = 0;
  for (const doc of D().documentos) {
    if (!doc.vencimiento) continue;
    const { estado, dias } = estadoDe(doc, dHoy);
    const etapas = [];
    if (estado === "por-vencer" || estado === "urgente") etapas.push("ventana");
    if (dias !== null && dias <= 7 && dias >= 0) etapas.push("semana");
    if (dias === 0) etapas.push("hoy");
    if (estado === "vencido") etapas.push("vencido");
    for (const etapa of etapas) {
      const titulo = tituloAviso(doc, etapa, doc.vencimiento);
      if (salida.avisarQuipu(`doc:${doc.id}:${doc.vencimiento}:${etapa}`, {
        titulo, fecha: dHoy, vence: doc.vencimiento, tipo: doc.tipo, etapa, origen: "boveda", origenId: doc.id,
      })) nuevos++;
    }
  }
  return nuevos;
}

// Semilla para Equipo Emergencias: qué documentos existen, a quién llamar, dónde está el original.
function exportarEmergencias() {
  const carpeta = path.join(DATOS, "emergencias");
  const archivo = path.join(carpeta, "semilla-boveda.json");
  // La carpeta y el archivo son fijos. No seguir un enlace aunque esté dentro de Datos.
  const sinRedireccion = ruta => path.relative(ruta, fs.realpathSync.native(ruta)) === "";
  const bloqueo = () => new ErrorHttp(409, "Verifica la carpeta privada de emergencias y sus archivos.");
  if (!sinRedireccion(DATOS)) throw bloqueo();
  const dir = fs.lstatSync(carpeta, { throwIfNoEntry: false });
  if (!dir) fs.mkdirSync(carpeta);
  else if (!dir.isDirectory() || dir.isSymbolicLink()) throw bloqueo();
  if (!sinRedireccion(carpeta)) throw bloqueo();
  const previo = fs.lstatSync(archivo, { throwIfNoEntry: false });
  if (previo && (!previo.isFile() || previo.nlink !== 1 || !sinRedireccion(archivo))) throw bloqueo();
  const docs = D().documentos.filter((d) => d.emergencia).map((d) => ({
    tipo: TIPOS[d.tipo]?.nombre || d.tipo,
    titulo: d.titulo,
    titular: d.titular,
    entidad: d.entidad,
    telefono: d.telefono,
    numero: enmascarar(d.numero),
    vencimiento: d.vencimiento,
    estado: estadoDe(d).estado,
    tieneCopiaDigital: d.archivos.length > 0,
  }));
  const temporal = path.join(carpeta, `.semilla-${nuevoId()}.tmp`);
  const contenido = JSON.stringify({
    _nota: "Generado por Bóveda. Números enmascarados y sin copias digitales.",
    generado: ahoraISO(),
    documentos: docs,
  }, null, 2);
  fs.writeFileSync(temporal, contenido, { flag: "wx", mode: 0o600 });
  try { fs.renameSync(temporal, archivo); }
  catch {
    try { fs.unlinkSync(temporal); } catch {}
    throw new ErrorHttp(409, "No se pudo reemplazar la semilla privada.");
  }
  return { archivo, documentos: docs.length };
}

// ---------- Archivos adjuntos (escaneos, fotos, PDF) ----------
const nombreSeguro = (n) => texto(n, 120).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "") || "archivo";
const PERMITIDOS = /\.(pdf|png|jpe?g|webp|heic|txt)$/i;

// ---------- Rutas ----------
const rutas = [
  ["GET", "/api/salud", () => ({ ok: true, app: "Bóveda", version: VERSION, instancia: cfg.instancia, ensayo })],
  ["GET", "/api/tipos", () => ({ ok: true, tipos: TIPOS })],
  ["GET", "/api/documentos", () => ({
    ok: true,
    hoy: hoy(),
    documentos: D().documentos.map(vista).sort((a, b) => (a.vencimiento || "9999").localeCompare(b.vencimiento || "9999")),
    papelera: D().papelera.length,
  })],
  ["POST", "/api/documentos", async (req) => {
    const doc = { id: nuevoId(), ...limpiarDoc(await leerCuerpo(req)) };
    D().documentos.push(doc);
    alm.guardar();
    revisarAvisos();
    return { ok: true, documento: vista(doc) };
  }],
  ["PUT", /^\/api\/documentos\/([\w-]+)$/, async (req, _res, m) => {
    const previo = buscar(m[1]);
    const nuevo = limpiarDoc(await leerCuerpo(req), previo);
    Object.assign(previo, nuevo);
    alm.guardar();
    revisarAvisos();
    return { ok: true, documento: vista(previo) };
  }],
  // Renovar: guarda el vencimiento anterior en el historial y pone el nuevo.
  ["POST", /^\/api\/documentos\/([\w-]+)\/renovar$/, async (req, _res, m) => {
    const b = await leerCuerpo(req);
    const registroId = operarUnaVez(alm, salida, "renovar:" + m[1], b, (reservarGasto) => {
      const doc = buscar(m[1]);
      const nuevoVenc = dia(b.vencimiento, { nulo: false });
      doc.historial.push({ vencimientoAnterior: doc.vencimiento, expedicionAnterior: doc.expedicion, renovado: hoy(), valor: numero(b.valor, { min: 0 }) });
      doc.expedicion = dia(b.expedicion) || hoy();
      doc.vencimiento = nuevoVenc;
      if (b.numero) doc.numero = texto(b.numero, 80);
      doc.actualizado = ahoraISO();
      const valor = numero(b.valor, { min: 0 });
      if (valor && b.aBilletera) {
        reservarGasto({ fecha: hoy(), valor, descripcion: `Renovación ${doc.titulo}`, categoria: "Documentos y seguros", origen: "boveda", origenId: `${doc.id}:${nuevoVenc}` });
      }
      return doc.id;
    });
    const actual = D().documentos.find(x => x.id === registroId);
    if (!actual) throw new ErrorHttp(410, "Esta operación ya se registró y se retiró posteriormente.");
    revisarAvisos();
    return { ok: true, operacionId: b.operacionId, documento: vista(actual) };
  }],
  ["DELETE", /^\/api\/documentos\/([\w-]+)$/, (_req, _res, m) => {
    const doc = buscar(m[1]);
    D().documentos = D().documentos.filter((x) => x.id !== doc.id);
    D().papelera.push({ ...doc, borrado: ahoraISO() });
    alm.guardar();
    return { ok: true };
  }],
  ["GET", "/api/papelera", () => ({ ok: true, papelera: D().papelera.map(vista) })],
  ["POST", /^\/api\/papelera\/([\w-]+)\/restaurar$/, (_req, _res, m) => {
    const doc = D().papelera.find((x) => x.id === m[1]);
    if (!doc) throw new ErrorHttp(404, "No está en la papelera");
    D().papelera = D().papelera.filter((x) => x.id !== doc.id);
    delete doc.borrado;
    D().documentos.push(doc);
    alm.guardar();
    return { ok: true };
  }],
  ["POST", /^\/api\/documentos\/([\w-]+)\/archivos$/, async (req, _res, m) => {
    const doc = buscar(m[1]);
    const b = await leerCuerpo(req, 25 * 1024 * 1024);
    const nombre = nombreSeguro(b.nombre);
    if (!PERMITIDOS.test(nombre)) throw new ErrorHttp(400, "Solo PDF, imágenes o texto");
    const datos = Buffer.from(String(b.base64 || "").replace(/^data:[^,]*,/, ""), "base64");
    if (!datos.length) throw new ErrorHttp(400, "Archivo vacío");
    const carpeta = path.join(ARCHIVOS, doc.id);
    fs.mkdirSync(carpeta, { recursive: true });
    let final = nombre, i = 1;
    while (fs.existsSync(path.join(carpeta, final))) final = nombre.replace(/(\.[^.]+)?$/, ` (${i++})$1`);
    fs.writeFileSync(path.join(carpeta, final), datos);
    doc.archivos.push({ nombre: final, bytes: datos.length, subido: ahoraISO() });
    alm.guardar();
    return { ok: true, documento: vista(doc) };
  }],
  ["GET", /^\/api\/documentos\/([\w-]+)\/archivos\/(.+)$/, (_req, res, m) => {
    const doc = buscar(m[1]);
    const nombre = decodeURIComponent(m[2]);
    if (!doc.archivos.some((a) => a.nombre === nombre)) throw new ErrorHttp(404, "Archivo no encontrado");
    const f = path.join(ARCHIVOS, doc.id, nombre);
    const ext = path.extname(f).toLowerCase();
    const tipo = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8" }[ext] || "application/octet-stream";
    res.writeHead(200, { "content-type": tipo, "cache-control": "no-store", "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(nombre)}` });
    fs.createReadStream(f).pipe(res);
  }],
  ["DELETE", /^\/api\/documentos\/([\w-]+)\/archivos\/(.+)$/, (_req, _res, m) => {
    const doc = buscar(m[1]);
    const nombre = decodeURIComponent(m[2]);
    if (!doc.archivos.some((a) => a.nombre === nombre)) throw new ErrorHttp(404, "Archivo no encontrado");
    // No se borra del disco: se mueve a archivos/_retirados (por si fue un error).
    const ret = path.join(ARCHIVOS, "_retirados", doc.id);
    fs.mkdirSync(ret, { recursive: true });
    try { fs.renameSync(path.join(ARCHIVOS, doc.id, nombre), path.join(ret, `${Date.now()}-${nombre}`)); } catch {}
    doc.archivos = doc.archivos.filter((a) => a.nombre !== nombre);
    alm.guardar();
    return { ok: true, documento: vista(doc) };
  }],
  ["POST", "/api/emergencias/exportar", () => ({ ok: true, ...exportarEmergencias() })],

  // ---- Para Alfred: solo conteos y próximos vencimientos, sin números ni notas ----
  ["GET", "/api/alfred/resumen", () => {
    const docs = D().documentos.map(vista);
    const cuenta = (e) => docs.filter((d) => d.estado === e).length;
    return {
      ok: true, app: "Bóveda", hoy: hoy(),
      total: docs.length, vencidos: cuenta("vencido"), urgentes: cuenta("urgente"), porVencer: cuenta("por-vencer"),
      proximos: docs.filter((d) => ["vencido", "urgente", "por-vencer"].includes(d.estado))
        .map((d) => ({ titulo: d.titulo, tipo: d.tipoNombre, titular: d.titular, vence: d.vencimiento, dias: d.dias, estado: d.estado })),
      pendientesQuipu: salida.d.pendientesQuipu.length,
    };
  }],
  // ---- Bandeja de salida (la leen Alfred o el responsable de la entrega) ----
  ["GET", "/api/salida", () => ({ ok: true, pendientesQuipu: salida.d.pendientesQuipu, pendientesBilletera: salida.d.pendientesBilletera })],
  ["POST", "/api/salida/entregados", async (req) => {
    const b = await leerCuerpo(req);
    recuperarGastos(alm, salida);
    if (b.lista !== "pendientesBilletera" || !Array.isArray(b.ids)) throw new ErrorHttp(400, "Solo se confirma la cola de gastos por esta ruta");
    const lista = b.lista;
    salida.marcarEntregados(lista, Array.isArray(b.ids) ? b.ids : []);
    return { ok: true };
  }],
  ["POST", "/api/avisos/revisar", async () => {
    const nuevos = revisarAvisos();
    const envio = await entregarAQuipu(salida, cfg, "boveda");
    return { ok: true, nuevos, ...envio };
  }],
];

crearServidor({ nombre: "Bóveda", host: "127.0.0.1", puerto: PUERTO, dirPublico: path.join(DIR, "public"), rutas, tls: !ensayo && cfg.https === true ? tlsLocal(AJUSTES, PUERTO_SEGURO) : null });

if (!ensayo) cada(60 * 60 * 1000, async () => {
  revisarAvisos();
  const r = await entregarAQuipu(salida, cfg, "boveda");
  if (r.error) console.log(`${ahoraISO()} Quipu: ${r.error} (los avisos siguen en la cola privada)`);
});
