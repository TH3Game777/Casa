// Ejecutar con node --test pruebas/conjunto.test.mjs desde la raíz de Casa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hoy, sumarDias, VERSION } from "../_compartido/Público/App/nucleo.mjs";

const raiz = fileURLToPath(new URL("../", import.meta.url));
const apps = ["Mantenimiento", "Despensa", "Boveda"];
const instalacion = (dir, app) => path.join(dir, app, "Privado", "Instalación");
const fecha = dias => sumarDias(hoy(), dias);

function preparar(dir) {
  fs.writeFileSync(path.join(dir, ".ensayo-casa"), "prueba");
  for (const app of apps) {
    const base = instalacion(dir, app);
    fs.mkdirSync(path.join(base, "Datos"), { recursive: true });
    fs.mkdirSync(path.join(base, "Configuración"));
    const cfg = {
      app, modo: "ensayo", instancia: "prueba-" + app,
      fuentes: "local", https: false, quipu: { activo: false },
    };
    fs.writeFileSync(path.join(base, "Configuración", "config.json"), JSON.stringify(cfg));
  }
}

// El cierre de stdin permite liberar los bloqueos de escritura también en Windows.
const iniciar = [
  "process.stdin.resume()",
  "process.stdin.once('end', () => process.exit(0))",
  "await import(process.argv[1])",
].join(";\n");

async function abrir(dir, app, procesos) {
  const archivo = path.join(raiz, app, "Público", "App", "server.mjs");
  const env = { CASA_ENSAYO_V2: dir };
  for (const k of ["SystemRoot", "WINDIR"]) if (process.env[k]) env[k] = process.env[k];
  const hijo = spawn(process.execPath, ["--input-type=module", "-e", iniciar, pathToFileURL(archivo).href], {
    cwd: dir, env, stdio: "pipe", windowsHide: true,
  });
  const fin = new Promise(resolve => hijo.once("close", resolve));
  let errores = "";
  hijo.stderr.setEncoding("utf8").on("data", texto => { errores += texto; });
  procesos.push(async () => {
    const limite = setTimeout(() => hijo.kill(), 5000);
    try {
      hijo.stdin.end();
      assert.equal(await fin, 0, app + " no se cerró correctamente. " + errores);
    } finally { clearTimeout(limite); }
  });

  const url = await new Promise((resolve, reject) => {
    const limite = setTimeout(() => reject(Error("Sin respuesta de " + app)), 15000);
    let texto = "";
    hijo.once("error", reject);
    hijo.stdout.setEncoding("utf8").on("data", fragmento => {
      texto += fragmento;
      const m = texto.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(limite);
        resolve("http://127.0.0.1:" + m[1]);
      }
    });
    fin.then(() => {
      clearTimeout(limite);
      reject(Error("No se pudo abrir " + app + ". " + errores));
    });
  });
  async function api(ruta, datos, esperado = 200) {
    const r = await fetch(url + ruta, {
      method: datos ? "POST" : "GET",
      headers: datos ? { "content-type": "application/json" } : {},
      body: datos ? JSON.stringify(datos) : undefined,
      redirect: "error", signal: AbortSignal.timeout(6000),
    });
    assert.equal(r.status, esperado, app + " " + ruta);
    return r.headers.get("content-type")?.includes("application/json") ? r.json() : r.text();
  }
  const salud = await api("/api/salud");
  assert.equal(salud.ensayo, true);
  assert.equal(salud.instancia, "prueba-" + app);
  assert.equal(salud.version, VERSION);
  assert.match(await api("/"), /<html/i);
  return api;
}

async function ejecutar(dir, probar) {
  const procesos = [];
  try {
    const servidores = [];
    for (const app of apps) servidores.push(await abrir(dir, app, procesos));
    await probar(...servidores);
  } finally {
    await Promise.all(procesos.map(cerrar => cerrar()));
  }
}

async function confirmarReintento(api, ruta, cuerpo) {
  await api(ruta, cuerpo, 400);
  const operacion = { ...cuerpo, operacionId: "ensayo-1" };
  const respuestas = await Promise.all([api(ruta, operacion), api(ruta, operacion)]);
  assert.deepEqual(respuestas[0], respuestas[1]);
  await api(ruta, { ...operacion, aBilletera: false }, 409);
  const cola = await api("/api/salida");
  assert.equal(cola.pendientesBilletera.length, 1);
  assert.ok(cola.pendientesQuipu.length > 0);
  assert.equal((await api("/api/avisos/revisar", {})).enviados, 0);
  assert.deepEqual((await api("/api/salida")).pendientesQuipu, cola.pendientesQuipu);
  return async cliente => {
    await cliente(ruta, operacion);
    assert.deepEqual((await cliente("/api/salida")).pendientesBilletera, cola.pendientesBilletera);
  };
}

test("Conjunto local con datos ficticios", async t => {
  const padre = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(padre, "casa-conjunto-"));
  t.after(() => {
    assert.equal(fs.realpathSync(dir), dir);
    assert.equal(path.dirname(dir), padre);
    assert.match(path.basename(dir), /^casa-conjunto-[a-zA-Z0-9]+$/);
    fs.rmSync(dir, { recursive: true, maxRetries: 3 });
  });
  preparar(dir);
  let servicio, compra, renovacion, rutaDoc;
  await ejecutar(dir, async (m, d, b) => {
    await t.test("Mantenimiento actualiza el servicio y el kilometraje una sola vez", async () => {
      const { activo } = await m("/api/activos", { nombre: "Vehículo de prueba", categoria: "vehiculo", km: 1200 });
      const { tarea } = await m("/api/tareas", {
        activoId: activo.id, nombre: "Revisión", cadaDias: 30, ultimaFecha: fecha(-31),
      });
      servicio = await confirmarReintento(m, "/api/servicios", {
        activoId: activo.id, tareaIds: [tarea.id], costo: 10, km: 1300, aBilletera: true,
      });
      const estado = await m("/api/todo");
      assert.equal(estado.servicios.length, 1);
      assert.equal(estado.activos[0].km, 1300);
    });
    await t.test("Despensa detecta fuentes ausentes y consume primero el lote próximo a vencer", async () => {
      assert.equal((await d("/api/compras/sincronizar-excel", {}, 422)).ok, false);
      assert.equal((await d("/api/lista")).menu.incompleto, true);
      const { producto } = await d("/api/productos", { nombre: "Leche", cantidad: 2, vence: fecha(1) });
      const tarde = fecha(20);
      compra = await confirmarReintento(d, "/api/compras", {
        items: [{ productoId: producto.id, cantidad: 4, vence: tarde }], total: 12, aBilletera: true,
      });
      const uso = await d("/api/productos/" + producto.id + "/mover", { tipo: "usar", cantidad: 2 });
      assert.equal(uso.producto.cantidad, 4);
      assert.equal(uso.producto.vence, tarde);
    });
    await t.test("Bóveda omite identificadores en avisos y protege el destino de exportación", async () => {
      const { documento } = await b("/api/documentos", {
        tipo: "soat", titulo: "Póliza ficticia", numero: "EJEMPLO-9876", emergencia: true,
        referencia: "REF-FICTICIA", notas: "NOTA-DE-PRUEBA", vencimiento: fecha(14),
      });
      rutaDoc = "/api/documentos/" + documento.id;
      await b(rutaDoc + "/archivos", { nombre: "prueba.txt", base64: Buffer.from("Texto de ensayo").toString("base64") });
      const avisos = (await b("/api/salida")).pendientesQuipu;
      assert.ok(avisos.length);
      const resumen = await b("/api/alfred/resumen");
      assert.doesNotMatch(JSON.stringify({ avisos, resumen }), /EJEMPLO-9876|REF-FICTICIA|NOTA-DE-PRUEBA|prueba\.txt/);
      const semilla = await b("/api/emergencias/exportar", {});
      const destino = path.join(instalacion(dir, "Boveda"), "Datos", "emergencias", "semilla-boveda.json");
      assert.equal(semilla.archivo, destino);
      assert.equal(JSON.parse(fs.readFileSync(destino, "utf8")).documentos[0].numero, "•••9876");
      renovacion = await confirmarReintento(b, rutaDoc + "/renovar", {
        vencimiento: fecha(380), valor: 15, aBilletera: true,
      });
    });
  });
  await t.test("Reiniciar y repetir conserva registros, gastos y adjuntos", async () => {
    await ejecutar(dir, async (m, d, b) => {
      await Promise.all([servicio(m), compra(d), renovacion(b)]);
      assert.equal((await m("/api/todo")).servicios.length, 1);
      assert.equal((await d("/api/compras")).compras.length, 1);
      assert.equal((await d("/api/productos")).productos[0].cantidad, 4);
      assert.equal((await b("/api/documentos")).documentos[0].historial.length, 1);
      assert.equal(await b(rutaDoc + "/archivos/prueba.txt"), "Texto de ensayo");
    });
  });
});
