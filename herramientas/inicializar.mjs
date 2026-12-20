// Primera instalación de Casa. No abre puertos ni lee configuraciones de otras aplicaciones.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const raiz = path.resolve(path.dirname(script), "..");
const estados = {
  Mantenimiento: { version: 1, activos: [], tareas: [], servicios: [], lecturas: [] },
  Despensa: {
    version: 1, productos: [], lista: [], compras: [], movimientos: [],
    menuManual: { texto: "", actualizado: null }, recetas: [], facturasImportadas: {},
  },
  Boveda: { version: 1, documentos: [], papelera: [] },
};
const salida = { pendientesQuipu: [], pendientesBilletera: [], entregados: [], avisados: {} };

function comprobarRuta(ruta, archivo = false) {
  const s = fs.lstatSync(ruta);
  if (s.isSymbolicLink() || path.relative(ruta, fs.realpathSync.native(ruta)) ||
      (archivo ? !s.isFile() : !s.isDirectory())) {
    throw new Error("Casa requiere archivos y carpetas locales sin redirecciones.");
  }
}

function carpeta(padre, nombre) {
  comprobarRuta(padre);
  const ruta = path.join(padre, nombre);
  fs.mkdirSync(ruta, { mode: 0o700 });
  comprobarRuta(ruta);
  return ruta;
}

function guardar(padre, nombre, contenido) {
  comprobarRuta(padre);
  fs.writeFileSync(path.join(padre, nombre), JSON.stringify(contenido, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
}

export function inicializar() {
  if (raiz.split(path.sep).some(p => /^p[uú]blico$/iu.test(p.normalize("NFC")))) {
    throw new Error("Elige una ubicación fuera de cualquier carpeta Público.");
  }
  comprobarRuta(raiz);
  for (const archivo of ["nucleo.mjs", "respaldo.mjs"]) {
    comprobarRuta(path.join(raiz, "_compartido", "Público", "App", archivo), true);
  }
  // Validar las tres antes de crear el primer directorio. lstat también detecta enlaces rotos.
  for (const app of Object.keys(estados)) {
    const base = path.join(raiz, app);
    comprobarRuta(base);
    comprobarRuta(path.join(base, "Público", "App", "server.mjs"), true);
    if (fs.lstatSync(path.join(base, "Privado"), { throwIfNoEntry: false })) {
      throw new Error("Ya existe " + app + "/Privado. Usa un clon limpio para una instalación nueva.");
    }
  }

  const configuraciones = [];
  for (const [app, estado] of Object.entries(estados)) {
    const privado = carpeta(path.join(raiz, app), "Privado");
    const instalacion = carpeta(privado, "Instalación");
    const ajustes = carpeta(instalacion, "Configuración");
    const datos = carpeta(instalacion, "Datos");
    carpeta(datos, "copias");
    if (app === "Despensa") carpeta(datos, "fuentes");
    if (app === "Boveda") {
      carpeta(carpeta(datos, "archivos"), "_retirados");
      carpeta(datos, "emergencias");
    }
    guardar(datos, app.toLowerCase() + ".json", estado);
    guardar(datos, "salida.json", salida);
    configuraciones.push([ajustes, {
      app, instancia: app.toLowerCase() + "-" + randomUUID(), modo: "activa",
      https: false, quipu: { activo: false },
      ...(app === "Despensa" ? { fuentes: "local" } : {}),
    }]);
  }
  for (const [ajustes, config] of configuraciones) guardar(ajustes, "config.json", config);
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    inicializar();
    console.log("Se crearon tres instalaciones locales vacías. Inicia cada servidor por separado.");
  } catch (error) {
    console.error("Instalación detenida.", error.message);
    process.exitCode = 1;
  }
}
