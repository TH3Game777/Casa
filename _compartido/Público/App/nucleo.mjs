// nucleo.mjs — piezas comunes de las apps pequeñas de la casa (Bóveda, Mantenimiento, Despensa).
// Sin dependencias: solo Node. Datos en JSON local con escritura atómica y copias diarias.
// Implementación única compartida por los tres servidores.

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const ZONA = "America/Bogota";

// ---------- Fechas (día local de Bogotá) ----------
export function hoy(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function sumarDias(dia, n) {
  const [y, m, d] = dia.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
export function sumarMeses(dia, n) {
  const [y, m, d] = dia.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, ultimo));
  return t.toISOString().slice(0, 10);
}
export function diasEntre(a, b) {
  const pa = Date.UTC(...a.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
  const pb = Date.UTC(...b.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
  return Math.round((pb - pa) / 86400000);
}
export const esDia = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
export const nuevoId = () => crypto.randomUUID();
export const ahoraISO = () => new Date().toISOString();

// ---------- Almacén JSON ----------
export class Almacen {
  constructor(archivo, inicial) {
    this.archivo = archivo;
    this.dir = path.dirname(archivo);
    fs.mkdirSync(path.join(this.dir, "copias"), { recursive: true });
    if (fs.existsSync(archivo)) {
      this.datos = JSON.parse(fs.readFileSync(archivo, "utf8"));
      for (const [k, v] of Object.entries(inicial)) if (this.datos[k] === undefined) this.datos[k] = structuredClone(v);
    } else {
      this.datos = structuredClone(inicial);
      this.guardar();
    }
  }
  guardar() {
    const tmp = `${this.archivo}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.datos, null, 2));
    fs.renameSync(tmp, this.archivo);
    // Último estado confirmado del día. El respaldo completo exige detener los escritores.
    actualizarCopia(this.archivo);

  }
}

// ---------- Bandejas de salida (Quipu y Billetera) ----------
// salida.json guarda lo que falta entregar a otras apps. Alfred cuenta estas listas (casa.json → cola).
export class Salida {
  constructor(dirDatos) {
    this.alm = new Almacen(path.join(dirDatos, "salida.json"), {
      pendientesQuipu: [],
      pendientesBilletera: [],
      entregados: [],
      avisados: {},
    });
  }
  get d() { return this.alm.datos; }
  // Encola un aviso para Quipu una sola vez por clave (p. ej. "doc:<id>:<fecha>").
  avisarQuipu(clave, aviso) {
    if (this.d.avisados[clave]) return false;
    this.d.avisados[clave] = ahoraISO();
    this.d.pendientesQuipu.push({ id: nuevoId(), clave, creado: ahoraISO(), ...aviso });
    this.alm.guardar();
    return true;
  }
  // Encola un gasto para Billetera (entrega por la cola local).
  gastoBilletera(gasto) {
    const g = { id: nuevoId(), creado: ahoraISO(), moneda: "COP", ...gasto };
    this.d.pendientesBilletera.push(g);
    this.alm.guardar();
    return g;
  }
  quitarGasto(origenId) {
    const antes = this.d.pendientesBilletera.length;
    this.d.pendientesBilletera = this.d.pendientesBilletera.filter((g) => g.origenId !== origenId);
    if (this.d.pendientesBilletera.length !== antes) this.alm.guardar();
  }
  marcarEntregados(lista, ids) {
    const set = new Set(ids);
    const quedan = [];
    for (const x of this.d[lista]) {
      if (set.has(x.id)) this.d.entregados.push({ lista, id: x.id, entregado: ahoraISO() });
      else quedan.push(x);
    }
    this.d[lista] = quedan;
    this.d.entregados = this.d.entregados.slice(-500);
    this.alm.guardar();
  }
}

// Configuración explícita. Nunca se crean datos al lado del código.
import { tomarEscritura } from "./respaldo.mjs";
import { fileURLToPath } from "node:url";
export const VERSION = "2.0.0-pre.1";

function sinEnlaces(ruta, archivo = false) {
  const real = fs.realpathSync.native(ruta);
  const dato = fs.lstatSync(ruta);
  if (path.relative(real, ruta) || dato.isSymbolicLink() ||
      (archivo ? !dato.isFile() || dato.nlink !== 1 : !dato.isDirectory())) {
    throw Error("Ruta privada no válida o redirigida");
  }
  return real;
}
function comprobarArbol(raiz) {
  for (const item of fs.readdirSync(raiz,{withFileTypes:true})) {
    const f = path.join(raiz,item.name);
    if (item.isSymbolicLink() || (!item.isDirectory() && !item.isFile())) throw Error("Elemento no permitido en instalación");
    if (item.isDirectory()) comprobarArbol(f);
    else if (fs.lstatSync(f).nlink !== 1) throw Error("No se aceptan archivos enlazados");
  }
}

export function abrirInstalacion(dir, app, ajustes) {
  const ensayo = Boolean(process.env.CASA_ENSAYO_V2);
  const origen = path.resolve(dir,"../../..");
  if (path.relative(path.resolve(origen,app,"Público/App"),dir) ||
      path.relative(path.join(origen,"_compartido/Público/App/nucleo.mjs"),fileURLToPath(import.meta.url))) {
    throw Error("La aplicación y el núcleo no pertenecen al mismo conjunto");
  }
  const raiz = ensayo ? process.env.CASA_ENSAYO_V2 : origen;
  if (!path.isAbsolute(raiz) || raiz.split(path.sep).some(p=>/^p[uú]blico$/iu.test(p))) throw Error("Raíz privada inválida");
  if (ensayo && (!path.relative(raiz,origen) || !fs.existsSync(path.join(raiz,".ensayo-casa")))) throw Error("Falta el marcador de ensayo");
  const base = sinEnlaces(path.join(raiz,app,"Privado/Instalación"));
  const DATOS = sinEnlaces(path.join(base,"Datos"));
  const AJUSTES = sinEnlaces(path.join(base,"Configuración"));
  const archivo = sinEnlaces(path.join(AJUSTES,"config.json"),true);
  const local = JSON.parse(fs.readFileSync(archivo,"utf8"));
  if (local?.app !== app || local.modo !== (ensayo ? "ensayo" : "activa") ||
      !/^[\w-]{3,64}$/.test(local.instancia || "")) throw Error("Instalación inactiva o configuración incorrecta");
  const cfg = {...ajustes, ...local, quipu:{activo:false,...local.quipu}};
  cfg.quipu.url = "http://127.0.0.1:" + (ensayo ? Number(local.quipu?.puertoEnsayo) : 4171) + "/api/integrations/casa/avisos";
  if (ensayo && cfg.quipu.activo && !(Number.isInteger(local.quipu.puertoEnsayo) && local.quipu.puertoEnsayo >= 1024 &&
      local.quipu.puertoEnsayo <= 65535 && local.quipu.puertoEnsayo !== 4171)) throw Error("Falta el receptor de pruebas");
  cfg.quipu.tokenArchivo = path.join(raiz,"Quipu/Privado/Instalación/Datos/sync.token");
  if (ensayo && cfg.fuentes === "origen" && !fs.existsSync(path.join(raiz,".fuentes-ficticias"))) throw Error("Fuentes sin aislar");
  const liberar = tomarEscritura(base);
  process.once("exit",liberar);
  process.once("SIGTERM",()=>process.exit(0));
  process.once("SIGINT",()=>process.exit(0));
  comprobarArbol(DATOS);
  comprobarArbol(AJUSTES);
  const principales = [app.toLowerCase()+".json","salida.json"].map(f=>fs.existsSync(path.join(DATOS,f)));
  if ((!principales.every(Boolean) && !ensayo) || principales[0] !== principales[1])
    throw Error("Instalación incompleta. Restaura los datos y la cola antes de arrancar");
  return {DATOS, AJUSTES, cfg, RAIZ_V2:raiz, ensayo};
}

// Máximo de 500 avisos por lote según el contrato del receptor.
const envios = new WeakMap();
export function entregarAQuipu(salida, cfg, app) {
  if (!envios.has(salida)) {
    const entrega = enviarLote(salida,cfg.quipu,app).finally(()=>envios.delete(salida));
    envios.set(salida,entrega);
  }
  return envios.get(salida);
}

async function enviarLote(salida,q,app) {
  const lote = salida.d.pendientesQuipu.slice(0,500);
  if (q?.activo !== true || !lote.length) return {enviados:0};
  let token;
  try { token = fs.readFileSync(sinEnlaces(q.tokenArchivo,true),"utf8").trim(); } catch {}
  if (!token) return {enviados:0,error:"Credencial de Quipu no disponible"};
  try {
    const r = await fetch(q.url, {
      method:"POST", headers:{"content-type":"application/json","x-sync-token":token},
      body:JSON.stringify({app,avisos:lote}),signal:AbortSignal.timeout(8000),redirect:"error"
    });
    if (!r.ok) return {enviados:0,error:"Quipu respondió " + r.status};
    const j = await r.json().catch(()=>null);
    if (j?.ok === false || j?.error || !Array.isArray(j?.recibidos)) {
      return {enviados:0,error:"Quipu no confirmó los identificadores"};
    }
    const recibidos = new Set(j.recibidos.filter(id=>typeof id === "string"));
    const pendientes = new Set(salida.d.pendientesQuipu.map(a=>a.id));
    const ids = lote.map(a=>a.id).filter(id=>recibidos.has(id) && pendientes.has(id));
    if (ids.length) salida.marcarEntregados("pendientesQuipu",ids);
    return {enviados:ids.length, ...(ids.length < lote.length ? {error:"Quedan avisos sin confirmar"} : {})};
  } catch { return {enviados:0,error:"No se pudo confirmar la entrega a Quipu"}; }
}

function actualizarCopia(archivo) {
  const dir = path.join(path.dirname(archivo),"copias");
  const base = path.basename(archivo,".json");
  const copia = path.join(dir,base+"-"+hoy()+".json");
  const tmp = copia+"."+nuevoId()+".tmp";
  try {
    fs.copyFileSync(archivo,tmp,fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp,copia);
    const fechas = fs.readdirSync(dir).filter(f=>f.startsWith(base+"-") && /^\d{4}-\d\d-\d\d\.json$/.test(f.slice(base.length+1))).sort();
    for (const vieja of fechas.slice(0,-30)) fs.unlinkSync(path.join(dir,vieja));
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

// ---------- HTTP ----------
const TIPOS = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf",
  ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
};
export const tipoDe = (f) => TIPOS[path.extname(f).toLowerCase()] || "application/octet-stream";

export function json(res, codigo, obj) {
  const cuerpo = JSON.stringify(obj);
  res.writeHead(codigo, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(cuerpo);
}
export class ErrorHttp extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}
export async function leerCuerpo(req, limite = 2 * 1024 * 1024) {
  const partes = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > limite) throw new ErrorHttp(413, "El envío es demasiado grande");
    partes.push(c);
  }
  if (!partes.length) return {};
  try { return JSON.parse(Buffer.concat(partes).toString("utf8")); } catch { throw new ErrorHttp(400, "JSON inválido"); }
}
export const esLocal = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
// La puerta HTTPS es para la red de casa y el tailnet, nunca para internet.
export const esRedLocal = (req) => {
  const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  return esLocal(req) || /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.|fd7a:115c:a1e0:)/.test(ip);
};

function servirEstatico(res, dirPublico, ruta) {
  let rel = decodeURIComponent(ruta);
  if (rel.endsWith("/")) rel += "index.html";
  const f = path.normalize(path.join(dirPublico, rel));
  if (!f.startsWith(dirPublico + path.sep)) return false;
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return false;
  res.writeHead(200, { "content-type": tipoDe(f), "cache-control": "no-cache" });
  fs.createReadStream(f).pipe(res);
  return true;
}

// Certificado de la casa para abrir la app desde el celular (Configuración/local-tls).
// Lo emite _compartido\certificados-casa\crear-certificados.ps1, el mismo para todas las apps.
export function tlsLocal(dirDatos, puerto) {
  const cert = path.join(dirDatos, "local-tls", "server-cert.pem");
  const key = path.join(dirDatos, "local-tls", "server-key.pem");
  return fs.existsSync(cert) && fs.existsSync(key) ? { cert, key, puerto, host: "0.0.0.0" } : null;
}

// rutas: [[metodo, /regex/ o "texto", async (req, res, m, url) => objeto | undefined]]
export function crearServidor({ nombre, host, puerto, dirPublico, rutas, soloLocal = true, tls = null }) {
  const manejador = (permitirRed) => async (req, res) => {
    try {
      if (!permitirRed && soloLocal && !esLocal(req)) throw new ErrorHttp(403, `${nombre} solo atiende en este PC`);
      if (permitirRed && !esRedLocal(req)) throw new ErrorHttp(403, `${nombre} solo atiende en la red de casa`);
      const protocolo = req.socket.encrypted ? "https" : "http";
      const url = new URL(req.url, `${protocolo}://${req.headers.host || "localhost"}`);
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.headers.origin) {
          const propio = `${protocolo}://${req.headers.host || ""}`;
          const mismo = req.headers.origin === propio || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin);
          if (!mismo) throw new ErrorHttp(403, "Origen no permitido");
        }
        for (const [metodo, patron, fn] of rutas) {
          if (metodo !== req.method) continue;
          const m = typeof patron === "string" ? (url.pathname === patron ? [patron] : null) : url.pathname.match(patron);
          if (!m) continue;
          const r = await fn(req, res, m, url);
          if (!res.headersSent) json(res, 200, r ?? { ok: true });
          return;
        }
        throw new ErrorHttp(404, "Ruta no encontrada");
      }
      if (req.method !== "GET" && req.method !== "HEAD") throw new ErrorHttp(405, "Método no permitido");
      if (!servirEstatico(res, dirPublico, url.pathname)) {
        if (!servirEstatico(res, dirPublico, "/")) throw new ErrorHttp(404, "No encontrado");
      }
    } catch (e) {
      const codigo = e.codigo || 500;
      if (codigo === 500) console.error(new Date().toISOString(), e);
      if (!res.headersSent) json(res, codigo, { ok: false, error: e.message });
      else res.end();
    }
  };
  const srv = http.createServer(manejador(false));
  srv.on("error", (e) => {
    if (e.code === "EADDRINUSE") console.error(`${nombre}: el puerto ${puerto} ya está en uso.`);
    else console.error(e);
    process.exit(1);
  });
  srv.listen(puerto, host, () => console.log(`${nombre} en http://${host}:${srv.address().port}/`));
  // Segunda puerta, solo para la red de casa y el celular. Si falla, la del PC sigue en pie.
  if (tls) {
    try {
      const seguro = https.createServer({ cert: fs.readFileSync(tls.cert), key: fs.readFileSync(tls.key) }, manejador(true));
      seguro.on("error", (e) => console.error(`${nombre}: no pude abrir el HTTPS ${tls.puerto}.`, e.code === "EADDRINUSE" ? "El puerto ya está en uso." : e.message));
      seguro.listen(tls.puerto, tls.host || "0.0.0.0", () => console.log(`${nombre} por HTTPS en https://${tls.host || "0.0.0.0"}:${tls.puerto}/`));
    } catch (e) { console.error(`${nombre}: HTTPS no disponible.`, e.message); }
  }
  return srv;
}

// ---------- Validación sencilla ----------
export function texto(v, max = 300) {
  if (v === undefined || v === null) return "";
  return String(v).trim().slice(0, max);
}
export function numero(v, { min = -Infinity, max = Infinity, nulo = true } = {}) {
  if (v === "" || v === undefined || v === null) {
    if (nulo) return null;
    throw new ErrorHttp(400, "Falta un número");
  }
  const n = Number(String(v).replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max) throw new ErrorHttp(400, `Número inválido: ${v}`);
  return n;
}
export function dia(v, { nulo = true } = {}) {
  if (v === "" || v === undefined || v === null) {
    if (nulo) return null;
    throw new ErrorHttp(400, "Falta una fecha");
  }
  if (!esDia(v)) throw new ErrorHttp(400, `Fecha inválida: ${v}`);
  return v;
}
export function cada(ms, fn) {
  const correr = () => Promise.resolve().then(fn).catch((e) => console.error(new Date().toISOString(), e));
  setTimeout(correr, 1500);
  return setInterval(correr, ms);
}


// Las tres rutas financieras tienen un escritor por aplicación. Después de leer
// el cuerpo, validación, mutación y persistencia no ceden el turno a otro POST.
function huellaOperacion(accion, cuerpo) {
  const ordenado = JSON.stringify([accion, cuerpo], (_, valor) => {
    if (!valor || typeof valor !== "object" || Array.isArray(valor)) return valor;
    return Object.fromEntries(Object.keys(valor).sort().map(k => [k, valor[k]]));
  });
  return crypto.createHash("sha256").update(ordenado).digest("hex");
}

// El recibo y el gasto en tránsito quedan en el mismo JSON que el registro.
// Si la aplicación se cierra entre ambos archivos, se retoma el mismo ID.
export function recuperarGastos(alm, salida) {
  const g = alm.datos.gastoEnTransito;
  if (!g) return;
  try {
    const presente = salida.d.pendientesBilletera.some(x => x.id === g.id) ||
      salida.d.entregados.some(x => x.lista === "pendientesBilletera" && x.id === g.id);
    // Al reintentar, el primer guardado pudo fallar con el gasto solo en memoria.
    if (presente) salida.alm.guardar();
    else salida.gastoBilletera(g);
    delete alm.datos.gastoEnTransito;
    alm.guardar();
  } catch {
    alm.datos.gastoEnTransito = g;
    throw new ErrorHttp(503, "Falta completar el guardado del gasto. Reintenta con el mismo identificador.");
  }
}

export function operarUnaVez(alm, salida, accion, cuerpo, ejecutar) {
  const id = cuerpo?.operacionId;
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(id)) {
    throw new ErrorHttp(400, "Falta un operacionId válido. Actualiza la aplicación y vuelve a intentarlo.");
  }
  recuperarGastos(alm, salida);
  const clave = "op:" + id;
  const huella = huellaOperacion(accion, cuerpo);
  const previo = alm.datos.operaciones?.[clave];
  if (previo) {
    if (previo.huella !== huella) throw new ErrorHttp(409, "El identificador ya se usó con otros datos.");
    return previo.registroId;
  }
  const antes = structuredClone(alm.datos);
  let registroId;
  try {
    registroId = ejecutar(gasto => {
      alm.datos.gastoEnTransito = { ...gasto, id: nuevoId(), creado: ahoraISO() };
    });
    // Conservar la referencia incluso si se deshace el registro. No guardar
    // otra copia de los documentos, notas o formularios para deduplicar.
    (alm.datos.operaciones ??= {})[clave] = { huella, registroId };
  } catch (error) {
    alm.datos = antes;
    throw error;
  }
  try {
    alm.guardar();
  } catch {
    // Una copia de seguridad posterior al reemplazo atómico también puede
    // fallar. Contrastar el principal antes de decidir si hay que reintentar.
    try { alm.datos = JSON.parse(fs.readFileSync(alm.archivo, "utf8")); }
    catch { alm.datos = antes; }
    throw new ErrorHttp(503, "No se confirmó el guardado. Reintenta con el mismo identificador.");
  }
  recuperarGastos(alm, salida);
  return registroId;
}
