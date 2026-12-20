// Copia conjunta en reposo. El llamador custodia la clave de 32 bytes fuera del archivo.
// No se escribe en Público ni se reemplazan respaldos o instalaciones existentes.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

const APPS = ['Mantenimiento', 'Despensa', 'Boveda'];
const MAGIA = Buffer.from('CASA2-01\n');
const BLOQUE = 256 * 1024;
const MAX_INDICE = 32 * 1024 * 1024;
// Solicitar persistencia al abrir. El modelo de permisos de Node deshabilita fsync por descriptor.
const NUEVO = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_SYNC;
const sha = () => createHash('sha256');
const comprobar = (ok, motivo) => { if (!ok) throw new Error(motivo); };
const instalacion = (raiz, p) => path.join(raiz, p, 'Privado', 'Instalación');
const datos = (raiz, p) => path.join(instalacion(raiz, p), 'Datos');

function privado(p) {
  const r = path.resolve(p);
  const partes = r.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(path.sep);
  comprobar(!partes.includes('publico'), 'No se permite Público');
  return r;
}

function directorio(p) {
  comprobar(fs.lstatSync(p).isDirectory() && !path.relative(p, fs.realpathSync.native(p)), 'Directorio redirigido');
  return p;
}

function destino(p) {
  const r = privado(p);
  const normal = r.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(path.sep).join('/');
  comprobar(!/\/privado\/instalacion\/datos(\/|$)/.test(normal), 'Destino dentro de Datos');
  let padre = r;
  while (!fs.existsSync(padre)) {
    const arriba = path.dirname(padre);
    comprobar(arriba !== padre, 'Destino inaccesible');
    padre = arriba;
  }
  directorio(padre);
  return r;
}

// El bloqueo se comparte con los servidores y nunca se recupera automáticamente por antigüedad.
export function tomarEscritura(dirInstalacion) {
  const carpeta = directorio(privado(dirInstalacion));
  const ruta = path.join(carpeta, '.escritor.lock');
  const marca = randomUUID();
  const fd = fs.openSync(ruta, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, marca);
  } finally {
    fs.closeSync(fd);
  }
  let activo = true;
  return () => {
    if (!activo) return;
    comprobar(fs.lstatSync(ruta).isFile() && fs.readFileSync(ruta, 'utf8') === marca, 'El bloqueo cambió de dueño');
    fs.unlinkSync(ruta);
    activo = false;
  };
}

function conBloqueos(raiz, tarea) {
  const liberar = [];
  try {
    for (const p of APPS) liberar.push(tomarEscritura(instalacion(raiz, p)));
    return tarea();
  } finally {
    const errores = [];
    for (const soltar of liberar.reverse()) {
      try { soltar(); } catch (e) { errores.push(e); }
    }
    if (errores.length) throw new AggregateError(errores, 'Revisar bloqueos del corte');
  }
}

function componente(n) {
  comprobar(typeof n === 'string' && n && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(n)
    && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n), 'Nombre de archivo inválido');
}

function escribir(fd, bytes) {
  for (let i = 0; i < bytes.length;) {
    const n = fs.writeSync(fd, bytes, i, bytes.length - i);
    comprobar(n > 0, 'Escritura incompleta');
    i += n;
  }
}

function recorrerArchivo(ruta, enviar) {
  const h = sha();
  const fd = fs.openSync(ruta, 'r');
  try {
    const bloque = Buffer.allocUnsafe(BLOQUE);
    let bytes = 0;
    for (;;) {
      const n = fs.readSync(fd, bloque, 0, bloque.length);
      if (!n) break;
      const parte = bloque.subarray(0, n);
      h.update(parte);
      if (enviar) enviar(parte);
      bytes += n;
    }
    return { bytes, sha256: h.digest('hex') };
  } finally { fs.closeSync(fd); }
}

// Se conservan las carpetas vacías y las rutas internas de copias, colas y adjuntos.
function inventario(raiz) {
  const entradas = [];
  function anotar(base, ruta) {
    for (const n of fs.readdirSync(base).sort()) {
      componente(n);
      const p = path.join(base, n);
      const stat = fs.lstatSync(p);
      const rel = ruta + '/' + n;
      if (stat.isDirectory()) {
        entradas.push({ ruta: rel });
        anotar(directorio(p), rel);
      } else {
        comprobar(stat.isFile() && stat.nlink === 1, 'Elemento enlazado o no ordinario');
        entradas.push({ ruta: rel, ...recorrerArchivo(p) });
      }
    }
  }
  for (const p of APPS) {
    const d = directorio(datos(raiz, p));
    anotar(d, p);
    for (const n of [p.toLowerCase() + '.json', 'salida.json']) {
      const obj = JSON.parse(fs.readFileSync(path.join(d, n), 'utf8'));
      comprobar(obj && typeof obj === 'object' && !Array.isArray(obj), 'Falta el estado o la cola');
    }
  }
  return entradas;
}

function resultado(archivo, entradas) {
  const porApp = Object.fromEntries(APPS.map(p => [p, 0]));
  let archivos = 0;
  for (const e of entradas) {
    if (e.bytes !== undefined) { archivos++; porApp[e.ruta.split('/')[0]]++; }
  }
  const huella = sha().update(JSON.stringify(entradas)).digest('hex');
  return { archivo, archivos, porApp, huella };
}

function comprobarClave(clave) {
  comprobar(Buffer.isBuffer(clave) && clave.length === 32, 'Se necesita una clave externa de 32 bytes');
}

function cifrar(raiz, archivo, entradas, clave) {
  const indice = Buffer.from(JSON.stringify(entradas));
  comprobar(indice.length <= MAX_INDICE, 'Índice demasiado grande');
  const n = Buffer.alloc(4);
  n.writeUInt32LE(indice.length);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', clave, iv);
  c.setAAD(MAGIA);
  const fd = fs.openSync(archivo, NUEVO, 0o600);
  try {
    const guardar = parte => escribir(fd, c.update(parte));
    escribir(fd, MAGIA);
    escribir(fd, iv);
    guardar(n);
    guardar(indice);
    for (const e of entradas) {
      if (e.bytes === undefined) continue;
      const [p, ...rel] = e.ruta.split('/');
      const v = recorrerArchivo(path.join(datos(raiz, p), ...rel), guardar);
      comprobar(v.bytes === e.bytes && v.sha256 === e.sha256, 'Datos cambiados durante el corte');
    }
    escribir(fd, c.final());
    escribir(fd, c.getAuthTag());
  } finally { fs.closeSync(fd); }
}

// Primero valida la etiqueta GCM de todo el archivo sin extraer ni interpretar contenido.
// Después procesa el índice autenticado y verifica cada SHA-256, con memoria acotada.
function leerCopia(archivo, clave, raizNueva) {
  const fd = fs.openSync(archivo, 'r');
  try {
    const fin = fs.fstatSync(fd).size - 16;
    function leer(pos, n) {
      const b = Buffer.allocUnsafe(n);
      for (let i = 0; i < n;) {
        const leidos = fs.readSync(fd, b, i, n - i, pos + i);
        comprobar(leidos > 0, 'Copia incompleta');
        i += leidos;
      }
      return b;
    }
    const inicio = MAGIA.length + 12;
    comprobar(fin >= inicio + 4 && leer(0, MAGIA.length).equals(MAGIA), 'Formato de respaldo incorrecto');
    const iv = leer(MAGIA.length, 12), tag = leer(fin, 16);
    function lector() {
      const d = createDecipheriv('aes-256-gcm', clave, iv);
      d.setAAD(MAGIA);
      d.setAuthTag(tag);
      let pos = inicio;
      return {
        tomar(n, recibir) {
          comprobar(Number.isSafeInteger(n) && n >= 0 && n <= fin - pos, 'Tamaño inválido');
          const partes = [];
          while (n) {
            const tam = Math.min(n, BLOQUE);
            const parte = d.update(leer(pos, tam));
            if (recibir) recibir(parte);
            else partes.push(parte);
            pos += tam;
            n -= tam;
          }
          if (!recibir) return Buffer.concat(partes);
        },
        terminar() {
          comprobar(pos === fin, 'Tamaño del contenido incorrecto');
          d.final();
        }
      };
    }
    const verificar = lector();
    verificar.tomar(fin - inicio, () => {});
    verificar.terminar();
    const l = lector();
    const n = l.tomar(4).readUInt32LE();
    comprobar(n <= MAX_INDICE, 'Índice demasiado grande');
    const entradas = JSON.parse(l.tomar(n).toString('utf8'));
    comprobar(Array.isArray(entradas), 'Índice inválido');
    const vistas = new Set();
    for (const e of entradas) {
      const [p, ...rel] = e.ruta.split('/');
      comprobar(APPS.includes(p) && rel.length && !vistas.has(e.ruta), 'Ruta fuera de alcance o duplicada');
      rel.forEach(componente);
      vistas.add(e.ruta);
    }
    for (const p of APPS) {
      comprobar(vistas.has(p + '/' + p.toLowerCase() + '.json') && vistas.has(p + '/salida.json'), 'Copia incompleta');
    }
    function extraer() {
      for (const e of entradas) {
        const [p, ...rel] = e.ruta.split('/');
        const ruta = raizNueva && path.join(datos(raizNueva, p), ...rel);
        if (e.bytes === undefined) {
          if (ruta) fs.mkdirSync(ruta, { mode: 0o700 });
          continue;
        }
        const h = sha();
        const out = ruta ? fs.openSync(ruta, NUEVO, 0o600) : null;
        try {
          l.tomar(e.bytes, parte => {
            h.update(parte);
            if (ruta) escribir(out, parte);
          });
          comprobar(h.digest('hex') === e.sha256, 'Un archivo difiere de su huella');
        } finally { if (ruta) fs.closeSync(out); }
      }
      l.terminar();
      const r = resultado(archivo, entradas);
      if (raizNueva) {
        const nuevo = resultado(archivo, inventario(raizNueva));
        comprobar(r.huella === nuevo.huella, 'La restauración difiere del respaldo');
      }
      return r;
    }
    if (!raizNueva) return extraer();
    fs.mkdirSync(raizNueva, { mode: 0o700 });
    for (const p of APPS) fs.mkdirSync(datos(raizNueva, p), { recursive: true, mode: 0o700 });
    return conBloqueos(raizNueva, extraer);
  } finally { fs.closeSync(fd); }
}

export function respaldarConjunto(raizV2, carpetaDestino, clave) {
  comprobarClave(clave);
  const origen = directorio(privado(raizV2));
  const carpeta = destino(carpetaDestino);
  return conBloqueos(origen, () => {
    const entradas = inventario(origen);
    fs.mkdirSync(carpeta, { recursive: true, mode: 0o700 });
    directorio(carpeta);
    const nombre = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.casa2';
    const archivo = path.join(carpeta, nombre);
    cifrar(origen, archivo, entradas, clave);
    const copia = leerCopia(archivo, clave);
    comprobar(copia.huella === resultado(archivo, entradas).huella, 'Inventario de respaldo incorrecto');
    return copia;
  });
}

// La raíz de restauración debe ser nueva y su padre debe existir.
// Configuración, claves TLS y credenciales se aprovisionan aparte.
export function restaurarConjunto(archivo, raizNueva, clave) {
  comprobarClave(clave);
  const raiz = destino(raizNueva);
  comprobar(!fs.existsSync(raiz), 'La restauración exige una carpeta nueva');
  directorio(path.dirname(raiz));
  return leerCopia(archivo, clave, raiz);
}
