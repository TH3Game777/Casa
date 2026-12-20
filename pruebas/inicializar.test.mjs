import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const apps = ["Mantenimiento", "Despensa", "Boveda"];
const leer = ruta => JSON.parse(fs.readFileSync(ruta, "utf8"));
const privado = (base, app) => path.join(base, app, "Privado");

async function replica(t) {
  const padre = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(padre, "Casa-inicio-"));
  t.after(() => {
    assert.equal(fs.realpathSync.native(base), base);
    assert.equal(path.dirname(base), padre);
    assert.match(path.basename(base), /^Casa-inicio-[a-zA-Z0-9]+$/);
    fs.rmSync(base, { recursive: true });
  });
  const script = path.join(base, "herramientas", "inicializar.mjs");
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(new URL("../herramientas/inicializar.mjs", import.meta.url), script);
  for (const app of [...apps, "_compartido"]) {
    const dir = path.join(base, app, "Público", "App");
    fs.mkdirSync(dir, { recursive: true });
    const archivos = app === "_compartido" ? ["nucleo.mjs", "respaldo.mjs"] : ["server.mjs"];
    for (const nombre of archivos) fs.writeFileSync(path.join(dir, nombre), "");
  }
  const { inicializar } = await import(pathToFileURL(script));
  return { base, inicializar };
}

test("Las tres instalaciones empiezan vacías, sin conexiones externas", async t => {
  const { base, inicializar } = await replica(t);
  inicializar();
  for (const app of apps) {
    const instalacion = path.join(privado(base, app), "Instalación");
    const cfg = leer(path.join(instalacion, "Configuración", "config.json"));
    const datos = path.join(instalacion, "Datos");
    const estado = leer(path.join(datos, app.toLowerCase() + ".json"));
    assert.equal(cfg.app, app);
    assert.equal(cfg.modo, "activa");
    assert.match(cfg.instancia, /^[\w-]{3,64}$/);
    assert.equal(cfg.https, false);
    assert.equal(cfg.quipu.activo, false);
    assert.equal(estado.version, 1);
    assert.deepEqual(estado[{ Mantenimiento: "activos", Despensa: "productos", Boveda: "documentos" }[app]], []);
    assert.deepEqual(leer(path.join(datos, "salida.json")), {
      pendientesQuipu: [], pendientesBilletera: [], entregados: [], avisados: {},
    });
    if (app === "Despensa") {
      const ejemplo = leer(new URL("../Despensa/Público/Ejemplos/config.json.example", import.meta.url));
      assert.equal(ejemplo.fuentes, "local");
      assert.equal(cfg.fuentes, ejemplo.fuentes);
      assert.deepEqual(fs.readdirSync(path.join(datos, "fuentes")), []);
    }
  }
});

test("Repetir el comando preserva los datos y la configuración", async t => {
  const { base, inicializar } = await replica(t);
  inicializar();
  const dir = path.join(privado(base, "Mantenimiento"), "Instalación");
  const archivo = path.join(dir, "Datos", "mantenimiento.json");
  const config = path.join(dir, "Configuración", "config.json");
  const original = leer(config);
  fs.writeFileSync(archivo, JSON.stringify({ activos: ["Ejemplo"] }));
  assert.throws(inicializar, /Ya existe/);
  assert.deepEqual(leer(archivo), { activos: ["Ejemplo"] });
  assert.deepEqual(leer(config), original);
});

test("Una instalación previa de Bóveda detiene el conjunto antes de escribir", async t => {
  const { base, inicializar } = await replica(t);
  fs.mkdirSync(privado(base, "Boveda"));
  assert.throws(inicializar, /Ya existe/);
  assert.equal(fs.existsSync(privado(base, "Mantenimiento")), false);
  assert.equal(fs.existsSync(privado(base, "Despensa")), false);
});

test("Un clon incompleto se rechaza antes de crear Privado", async t => {
  const { base, inicializar } = await replica(t);
  fs.unlinkSync(path.join(base, "Boveda", "Público", "App", "server.mjs"));
  assert.throws(inicializar, { code: "ENOENT" });
  for (const app of apps) assert.equal(fs.existsSync(privado(base, app)), false);
});
