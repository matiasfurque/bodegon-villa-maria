# Simulador de operaciones de Bodegón Villa María

La primera versión genera un cronograma estimado con mesas virtuales. El plan se calcula en segundos y usa la hora local de Buenos Aires. No abre un navegador, inicia sesión, consulta una API ni requiere credenciales. Playwright también ofrece una inspección autenticada de Preview mediante el modo explícito --inspect. Una vez instalado, el planificador funciona localmente sin Codex.

## Instalación y uso

Desde la raíz del worktree, con Node.js 24 o superior:

```powershell
cd tools/operation-simulator
npm ci
npm start -- --dry-run
npm run typecheck
npm test
```

El planificador y los tests unitarios no necesitan instalar navegadores de Playwright. Para editar parámetros, copiá `config.example.json` y usá `npm start -- --dry-run --config ruta/al/archivo.json`. Sin `--config`, toma el ejemplo que acompaña al programa. Sin argumentos, usa el modo de planificación. `--execute` se rechaza.

## Configuración

- `start` y `end` son horas HH:MM del mismo día. La zona es `America/Argentina/Buenos_Aires`. Se permiten huecos entre franjas y se recortan las franjas al horario de la jornada.
- `maxTables` y `maxAttentions` limitan capacidad y volumen. Por ejemplo, el archivo incluye 3 mesas y hasta 30 atenciones.
- `productsPerOrder`, `reuseMinutes`, `preparationMinutes` y `stayMinutes` son rangos inclusivos. El intervalo de reutilización corre luego del cierre y el de permanencia desde la entrega.
- Cada franja tiene su intervalo de llegadas. `activity` mayor que 1 acorta esos intervalos y un valor menor los alarga. Si no hay mesa disponible, se omite la llegada. Se omiten también las atenciones que no terminarían antes del cierre. Una disponibilidad posterior al cierre queda fuera de la salida.
- `paymentWeights` contiene nombres de medios de demostración y pesos relativos. Cero excluye una opción. Los nombres deben contrastarse con los medios habilitados antes de automatizar.
- Las categorías, inclusiones, exclusiones y pesos por nombre de producto se validan y quedan disponibles para el futuro lector del catálogo vendible. El plan actual calcula cantidades, sin inventar nombres ni identificadores de productos.
- `seed` permite repetir el plan. Si se omite, la salida informa la semilla generada. `BVM_SIM_SEED` permite sobrescribirla.
- `allowedTestOrigins` admite orígenes exactos, sin rutas, fragmentos, parámetros ni credenciales. `BVM_SIM_ORIGIN` permite comprobar un candidato contra la lista. Se bloquean los dominios productivos conocidos incluso si aparecen en la lista. El planificador no se conecta a ese origen.

## Parada

Usá Ctrl+C o creá un archivo vacío `STOP` en el directorio desde donde ejecutás el comando. Quitalo antes de volver a empezar. `maxRuntimeSeconds` limita el tiempo de cálculo. Una interrupción devuelve código 130 y no imprime un resultado parcial. La configuración inválida devuelve código 2.

Para una futura ejecución sobre Preview, la parada ordenada dejaría de abrir mesas, esperaría dentro de un plazo por las confirmaciones en curso, cerraría los contextos y el navegador y registraría las atenciones pendientes. Antes de habilitarla hay que verificar el aislamiento de Preview del lado del servidor, bloquear navegaciones y redirecciones fuera del origen autorizado y comprobar cada respuesta incierta en el panel antes de reintentar.

## Inspección en Vercel Preview

Verificá la configuración de Preview de la rama feature/operation-simulator en Vercel y confirmá que su `DATABASE_URL` efectiva apunte al proyecto Neon de prueba y a `bvm_preview`. El alcance Preview de una variable no demuestra el destino de su valor. La confirmación de este paso se hace fuera del simulador.

El lanzador configura el alias autorizado de la rama, obtiene el commit del worktree y reserva 90 segundos para la inspección en navegador.

Inyectá las credenciales ficticias `BVM_SIM_WAITER_USER`, `BVM_SIM_WAITER_PASSWORD`, `BVM_SIM_COOK_USER` y `BVM_SIM_COOK_PASSWORD` en el entorno del proceso mediante tu gestor local de secretos. Conservá esos valores fuera del JSON, el historial de comandos y Git.

En la raíz del proyecto enlazado a Vercel, comprobá la sesión con `npx vercel whoami`. Si falta, ejecutá `npx vercel login`. El lanzador para PowerShell 7.2 o superior verifica el enlace, pide las contraseñas en avisos enmascarados si faltan y usa una carpeta temporal fuera del repositorio:

~~~powershell
$root = (Get-Location).Path  # Ejecutar desde el repositorio enlazado a Vercel.
$sim = Join-Path $root '.worktrees\operation-simulator\tools\operation-simulator'
& (Join-Path $sim 'inspect-preview.ps1') -LinkedRoot $root
~~~

El lanzador ejecuta `vercel env run --environment=preview --git-branch=feature/operation-simulator -- node ... --inspect` con un enlace temporal, separado de los `.env` locales. Vercel omite los secretos remotos y entrega un OIDC de Development para autenticar el proceso local ante Trusted Sources. El simulador usa solo HTTP sobre el origen exacto del despliegue verificado. No usa Prisma ni abre una conexión PostgreSQL. El encabezado OIDC se agrega únicamente después de verificar el origen. Evitá ejecutar con trazas de red o depuración de Playwright.

Antes del login, el inspector consulta el alias fijo de la rama mediante la CLI autenticada de Vercel. Comprueba equipo, proyecto, repositorio, rama, commit local, entorno Preview y estado READY. El navegador queda fijado al host inmutable devuelto, aunque luego cambie el alias. El lanzador no publica cambios y el archivo `STOP` se sigue buscando en el directorio del simulador.


El programa abre dos contextos independientes. La única solicitud POST permitida por contexto es su inicio de sesión con el formulario. Luego visita Operaciones y Cocina. Lista mesas que el panel muestra libres, lee los nombres y categorías del selector vendible y consulta los estados y medios de pago en la respuesta de catálogo que el propio panel carga. Si no hay mesa libre, el selector de productos no se inspecciona. Las redirecciones se bloquean, incluso si permanecen en el mismo origen. Si Vercel rechaza el OIDC, el proceso detiene la inspección y cierra ambos contextos.

Para repetir la prueba con navegador contra el servidor ficticio incluido, configurá `BVM_SIM_BROWSER_TEST=1` y ejecutá `npm test`. Usa Chromium instalado mediante Playwright o el canal de Chromium indicado en `BVM_SIM_TEST_CHANNEL`, por ejemplo `msedge`.

## Primer circuito de demostración (pendiente de autorización)

`circuit.mts` prepara una sola atención con una mesa reservada, un producto del selector, una estimación y un medio de pago habilitado. Valida el estado de la mesa y la revisión de la comanda, limita cada solicitud de escritura prevista a un solo envío y registra los identificadores de mesa, pedido y cuenta para reconciliar un resultado incierto. Un cambio de contenido o una respuesta incierta detiene el recorrido. El cierre usa el formulario interno de la aplicación.

El CLI sigue rechazando `--execute`. Para autorizar la primera ejecución hay que confirmar el aislamiento del despliegue, completar la inspección en vivo, reservar una mesa que nadie más use y habilitar un punto de entrada explícito para una sola atención. La reserva es operativa y no constituye un bloqueo de aplicación contra un tercero que use las mismas credenciales.

## Recuperar las cuentas ficticias de Preview

La aplicación cuenta con recuperación por correo y edición administrativa de usuarios. Las cuentas `empleado` y `cocinero` de `bvm_preview` no tienen correo, y la Preview del simulador no tiene servicio de correo configurado. El seed general carga catálogos y usuarios con claves de ejemplo y conserva las claves de usuarios existentes, por lo que no sirve para rotar estas dos cuentas.

Con autorización expresa, el procedimiento propuesto es verificar el proyecto Neon `summer-king-65422922`, la rama `br-mute-surf-b6o5vdg8`, el endpoint directo esperado y la base devuelta por `current_database()`. Después, en una transacción verificar exactamente las dos cuentas activas y sus roles, generar claves únicas y fuertes, aplicar el PBKDF2 de la aplicación a cada una y actualizar solo sus dos `passwordHash`. Si algún control falla o la cantidad de filas cambia, revertir. Las claves se usan en memoria para la inspección o se entregan por un mecanismo local protegido. Las dos cuentas de demostración ya tienen credenciales protegidas mediante DPAPI. Una nueva rotación requiere autorización específica.
