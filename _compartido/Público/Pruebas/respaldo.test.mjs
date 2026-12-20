// Ejecutar con node --test respaldo.test.mjs. Usa únicamente carpetas nuevas y una clave efímera.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { tomarEscritura, respaldarConjunto, restaurarConjunto } from '../App/respaldo.mjs';

const apps = ['Mantenimiento', 'Despensa', 'Boveda'];
const inst = (raiz, p) => path.join(raiz, p, 'Privado', 'Instalación');
const datos = (raiz, p) => path.join(inst(raiz, p), 'Datos');
const salida = (raiz, p) => path.join(datos(raiz, p), 'salida.json');
const bloqueo = (raiz, p) => path.join(inst(raiz, p), '.escritor.lock');

function ejemplo(t) {
  const padre = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(padre, 'casa-A02-'));
  t.after(() => {
    const real = fs.realpathSync(dir);
    assert.equal(path.dirname(real), padre);
    assert.equal(path.basename(real), path.basename(dir));
    assert.match(path.basename(real), /^casa-A02-[a-zA-Z0-9]+$/);
    fs.rmSync(real, {recursive:true});
  });
  const raiz = path.join(dir, 'Mi estación 2.0');
  const copia = path.join(dir, 'Cortes');
  const vuelta = path.join(dir, 'Restauración A');
  const clave = randomBytes(32);
  for (const p of apps) {
    const d = datos(raiz,p);
    fs.mkdirSync(path.join(d, 'copias'), {recursive:true});
    fs.mkdirSync(path.join(d, 'vacío'));
    fs.writeFileSync(path.join(d, p.toLowerCase() + '.json'), '{"cambio":"última operación de prueba"}');
    fs.writeFileSync(salida(raiz, p), '{"pendientesQuipu":[{"id":"A02"}]}');
    fs.writeFileSync(path.join(d, 'copias', 'primera.json'), '{}');
  }
  const adjunto = path.join(datos(raiz,'Boveda'), 'archivos', '_retirados', 'Ámbito A', 'a.bin');
  fs.mkdirSync(path.dirname(adjunto), {recursive:true});
  fs.writeFileSync(adjunto, randomBytes(731111));
  return { raiz, copia, vuelta, clave, adjunto };
}

test('Corte conjunto actualizado, verificado y sin sobrescribir ni mezclar datos', t => {
  const { raiz, copia, vuelta, clave, adjunto } = ejemplo(t);
  const inicial = respaldarConjunto(raiz, copia, clave);
  assert.equal(inicial.archivos,10);
  assert.deepEqual(inicial.porApp, {Mantenimiento:3, Despensa:3, Boveda:4});
  const b = fs.readFileSync(inicial.archivo);
  assert.ok(!b.includes('última operación de prueba') && !b.includes('archivos/_retirados'));
  fs.writeFileSync(salida(raiz, 'Despensa'), '{"pendientesQuipu":[{"id":"A03"}]}');
  const nuevo = respaldarConjunto(raiz, copia, clave);
  assert.notEqual(inicial.huella, nuevo.huella);
  assert.notEqual(inicial.archivo, nuevo.archivo);
  assert.deepEqual(fs.readFileSync(inicial.archivo), b);
  assert.deepEqual(restaurarConjunto(nuevo.archivo, vuelta, clave), nuevo);
  assert.deepEqual(fs.readFileSync(adjunto.replace(raiz, vuelta)), fs.readFileSync(adjunto));
  for (const p of apps) {
    assert.ok(fs.statSync(path.join(datos(vuelta,p),'vacío')).isDirectory());
    assert.deepEqual(fs.readFileSync(salida(vuelta,p)), fs.readFileSync(salida(raiz,p)));
    assert.ok(!fs.existsSync(bloqueo(raiz,p)) && !fs.existsSync(bloqueo(vuelta,p)));
  }
  assert.throws(() => restaurarConjunto(inicial.archivo, vuelta, clave), /carpeta nueva/);
  assert.match(fs.readFileSync(salida(vuelta,'Despensa'),'utf8'), /A03/);
});

test('Bloqueo ajeno impide el corte, libera los anteriores y respeta sustituciones', t => {
  const { raiz, copia, clave } = ejemplo(t);
  const dir = inst(raiz,'Boveda');
  const liberar = tomarEscritura(dir);
  assert.throws(() => tomarEscritura(dir), {code:'EEXIST'});
  assert.throws(() => respaldarConjunto(raiz, copia, clave), {code:'EEXIST'});
  assert.deepEqual(apps.map(p => fs.existsSync(bloqueo(raiz,p))),[false,false,true]);
  assert.ok(!fs.existsSync(copia));
  liberar();
  liberar();
  const segundo = tomarEscritura(dir);
  fs.writeFileSync(bloqueo(raiz,'Boveda'), 'nuevo');
  assert.throws(segundo, /dueño/);
  assert.equal(fs.readFileSync(bloqueo(raiz,'Boveda'),'utf8'),'nuevo');
});

test('Daño o clave equivocada impiden extraer archivos', t => {
  const { raiz, copia, vuelta, clave } = ejemplo(t);
  const r = respaldarConjunto(raiz, copia, clave);
  assert.throws(() => restaurarConjunto(r.archivo, vuelta, randomBytes(32)));
  assert.ok(!fs.existsSync(vuelta));
  const datos = fs.readFileSync(r.archivo);
  datos[datos.length-100] ^= 1;
  const muestra = path.join(copia,'dañada.casa2');
  fs.writeFileSync(muestra,datos,{flag:'wx'});
  assert.throws(() => restaurarConjunto(muestra, vuelta, clave));
  assert.ok(!fs.existsSync(vuelta));
});

test('Sin copia en Público ni en los datos de una app, ni corte sin una cola', t => {
  const { raiz, copia, clave } = ejemplo(t);
  assert.throws(() => respaldarConjunto(raiz, path.join(raiz,'Boveda','Público'), clave), /Público/);
  assert.throws(() => respaldarConjunto(raiz, path.join(datos(raiz,'Despensa'),'copia'), clave), /Datos/);
  fs.renameSync(salida(raiz,'Despensa'),salida(raiz,'Despensa')+'.fuera');
  assert.throws(() => respaldarConjunto(raiz, copia, clave));
  assert.ok(!fs.existsSync(copia));
  assert.ok(apps.every(p => !fs.existsSync(bloqueo(raiz,p))));
});
