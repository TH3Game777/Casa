# Instalación conjunta de las tres aplicaciones · 2.0.0-pre.1

Cada servidor importa una única implementación desde `_compartido/Público/App/nucleo.mjs`. Mantener las carpetas Mantenimiento, Despensa, Boveda y _compartido bajo la misma raíz. Se requiere Node 20 o posterior. La prueba del conjunto se realiza con Node 26.

La carpeta `Público` contiene exclusivamente código y ejemplos. Instalar `Privado/Instalación` junto a ella. La configuración de cada aplicación vive en `Configuración/config.json` y los datos en `Datos`. La configuración de ejemplo se entrega inactiva. El arranque normal necesita el nombre correcto de aplicación, una instancia, modo `activa`, el JSON principal y la cola `salida.json` ya preparados. Los certificados son opcionales y van en `Configuración/local-tls`. No activar hasta verificar copia, retorno y puertos.

## Integraciones

- Los tres clientes envían `operacionId` en servicios, compras y renovaciones. Reutilizar ese ID y los mismos datos si se interrumpe la respuesta. Una operación nueva lleva otro ID. Los formularios requieren HTTPS o localhost y almacenamiento local disponible.
- Quipu solo se usa con `quipu.activo` habilitado y credencial presente en `Quipu/Privado/Instalación/Datos/sync.token`. Los avisos se conservan hasta la confirmación explícita de cada ID. Los gastos pendientes siguen en la cola local.
- En Despensa, `fuentes` admite `origen` para leer las tres fuentes existentes del directorio Alimentacion junto a la raíz 2.0. Con `local`, configurar `kuxtal.archivo`, `comprasExcel` y `menuExcel.archivo` relativos a `Datos/fuentes` o usar archivos absolutos dentro de Privado. Los valores predeterminados son `nutra-state.json`, `Compras Supermercados.xlsx` y `Menu Semanal.xlsx`. Se usa la hoja MenuApp.
- Bóveda guarda la exportación manual en `Datos/emergencias/semilla-boveda.json`. Conserva los adjuntos y retirados en `Datos/archivos`.

## Recuperación

Los JSON diarios reflejan el último guardado del día. Para respaldar el conjunto, detener los tres servidores y esperar a que liberen sus bloqueos. Si un proceso termina de forma abrupta, verificar la ausencia de escritores antes de retirar cualquier bloqueo residual.

El módulo común `respaldo.mjs` exporta `respaldarConjunto(raizV2, carpetaDestino, clave)` y `restaurarConjunto(archivo, raizNueva, clave)`. Conservar la clave externa de 32 bytes por separado. Se incluyen los tres directorios Datos, sus colas, copias y adjuntos. Preservar por separado la configuración, las credenciales y los certificados. Restaurar en una raíz nueva, verificar la integridad, conciliar las operaciones posteriores y designar un solo escritor por aplicación. La prueba no programa respaldos ni cambia los servicios.
