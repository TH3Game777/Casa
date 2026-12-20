# Casa

Tres aplicaciones locales para organizar el mantenimiento, las compras y los vencimientos de documentos. Cada una funciona en su propio puerto. Las tres usan [el mismo núcleo](./_compartido/Público/App/nucleo.mjs) para guardar datos, gestionar avisos y servir la interfaz.

**Versión preliminar 2.0.0-pre.1** · Node.js 22 o posterior · Sin paquetes externos

| Aplicación | Qué puedes hacer | Acceso local |
| --- | --- | --- |
| [Mantenimiento](./Mantenimiento/Público/App/) | Registrar equipos, programar revisiones por fecha o kilometraje y consultar gastos. | [Puerto 4191](http://127.0.0.1:4191/) |
| [Despensa](./Despensa/Público/App/) | Controlar lotes por vencimiento, preparar la lista de compras e importar facturas. | [Puerto 4192](http://127.0.0.1:4192/) |
| [Bóveda](./Boveda/Público/App/) | Organizar documentos, adjuntar copias y revisar próximas renovaciones. | [Puerto 4193](http://127.0.0.1:4193/) |

## Primera instalación

Necesitas Git y Node.js. El conjunto se ha probado en Windows con Node.js 26. Elige una carpeta local sin sincronización automática con servicios de nube.

```sh
git clone https://github.com/TH3Game777/Casa.git
cd Casa
node herramientas/inicializar.mjs
```

El inicializador crea una instalación vacía en la carpeta `Privado` de cada aplicación. Solo debes ejecutarlo una vez. Si ya existe una instalación, se detiene para protegerla. Puedes iniciar una aplicación o varias. Para ejecutar las tres, usa una terminal por línea desde la raíz de Casa.

```sh
node Mantenimiento/Público/App/server.mjs
node Despensa/Público/App/server.mjs
node Boveda/Público/App/server.mjs
```

Abre el enlace de la tabla una vez que el servidor indique que está escuchando. Usa **Ctrl+C** en su terminal para detenerlo. Si el puerto está ocupado, comprueba qué instancia está abierta antes de continuar. No elimines un bloqueo de escritura mientras pueda haber un servidor activo.

## Datos y privacidad

- Los servidores recién instalados escuchan en `127.0.0.1`. HTTPS y el envío de avisos a Quipu quedan desactivados. No se incluyen certificados ni herramientas para emitirlos.
- Las fichas y colas son archivos JSON locales. Bóveda guarda también los adjuntos en el disco. **Los datos de trabajo no están cifrados por la aplicación.** Usa una cuenta y un disco con protección adecuada. Las interfaces locales carecen de inicio de sesión. No las expongas a Internet.
- Los archivos privados, las credenciales y los respaldos se excluyen de Git. Revisa el contenido preparado antes de publicar cambios. Una copia del repositorio no recupera tus registros personales.
- Las operaciones de servicio, compra y renovación incluyen un identificador de reintento. Para enviar formularios, permite el almacenamiento local del navegador y utiliza el acceso local o HTTPS.

## Despensa e integraciones opcionales

La instalación inicial usa `fuentes: local`. Puedes registrar productos y compras a mano. Si faltan fuentes, Despensa lo indicará para evitar que una lista incompleta se interprete como un inventario suficiente.

Para consultar un plan y dos libros locales, colócalos en `Despensa/Privado/Instalación/Datos/fuentes/`.

| Archivo | Uso |
| --- | --- |
| `nutra-state.json` | Plan de comidas e ingredientes de Kuxtal. |
| `Menu Semanal.xlsx` | Hoja `MenuApp` con los días de la semana. |
| `Compras Supermercados.xlsx` | Hojas `Facturas` e `Items` con el identificador de cada factura. |

La integración con Quipu, la bandeja de gastos y la exportación de emergencias se explican en la [guía de instalación y recuperación](./_compartido/Público/Documentación/Instalación.md). Los servicios externos son opcionales y se distribuyen por separado.

## Pruebas

```sh
node --test
```

Las pruebas del repositorio trabajan con datos ficticios en directorios temporales. Cubren la inicialización, la ejecución conjunta y la restauración de un respaldo cifrado. Se pueden ejecutar en un clon limpio antes de crear la instalación privada.

## Actualización y respaldo

Detén las aplicaciones antes de actualizar. Conserva una copia de las tres carpetas privadas y comprueba que se pueda restaurar. Actualiza el repositorio completo para mantener cada servidor y el núcleo en la misma versión. No vuelvas a ejecutar el inicializador sobre datos existentes.

El [módulo de respaldo conjunto](./_compartido/Público/App/respaldo.mjs) cifra los directorios de datos con una clave externa de 32 bytes y comprueba el contenido. Es una biblioteca de uso manual. Conserva la clave, la configuración y los certificados por separado. La restauración exige una carpeta nueva.
