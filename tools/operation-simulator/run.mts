import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { parseConfig } from "./config.mts";
import { clockTime, planDay } from "./planner.mts";

const { values } = parseArgsSafely();

function parseArgsSafely() {
  try {
    return parseArgs({ options: {
      "dry-run": { type: "boolean" },
      inspect: { type: "boolean" },
      execute: { type: "boolean" },
      config: { type: "string" },
      help: { type: "boolean" },
    } });
  } catch {
    console.error("Argumentos inválidos. Usá --help.");
    process.exit(2);
  }
}

class PlanStopped extends Error {}

async function main() {
  if (values.execute) throw new Error("--execute todavía no está habilitado.");
  if (values.inspect && values["dry-run"]) throw new Error("Elegí --inspect o --dry-run.");
  if (values.help) {
    console.log("npm start -- [--dry-run | --inspect] [--config archivo.json]");
    return;
  }

  const stop = resolve(process.env.BVM_SIM_STOP_FILE ?? "STOP");
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.on("SIGINT", onInterrupt);
  const started = performance.now();
  try {
    const checkStop = () => {
      if (controller.signal.aborted) throw new PlanStopped("Interrumpido por Ctrl+C.");
      if (existsSync(stop)) throw new PlanStopped("Se detectó el archivo STOP.");
    };
    checkStop();
    let input: unknown;
    try {
      input = JSON.parse(await readFile(values.config ?? new URL("./config.example.json", import.meta.url), "utf8"));
    } catch {
      throw new Error("No se pudo leer la configuración como JSON.");
    }
    const config = parseConfig(input, process.env);
    if (values.inspect) {
      const { previewOrigin, resolveSimulatorDeployment, demoCredentials, withPreview, developmentOidcToken, PreviewAccessError } = await import("./browser.mts");
      const { inspectPreview } = await import("./operations.mts");
      const env = process.env;
      if (!env.BVM_SIM_ORIGIN || !env.BVM_SIM_VERIFIED_PREVIEW_ORIGIN) {
        throw new Error("Indicá el origen exacto y verificá primero que ese despliegue utilice Neon Preview.");
      }

      previewOrigin(env.BVM_SIM_ORIGIN, env.BVM_SIM_VERIFIED_PREVIEW_ORIGIN, config.allowedTestOrigins);
      const origin = await resolveSimulatorDeployment(env.BVM_SIM_EXPECTED_COMMIT ?? "");
      const credentials = demoCredentials(env);
      const token = developmentOidcToken(env);
      let stopReason = "";
      const monitor = setInterval(() => {
        if (existsSync(stop)) stopReason = "Se detectó el archivo STOP.";
        else if (performance.now() - started >= config.maxRuntimeSeconds * 1000) {
          stopReason = "Se alcanzó la duración máxima de ejecución.";
        }
        if (stopReason) controller.abort();
      }, 100);
      try {
        checkStop();
        const inventory = await withPreview(origin, token, controller.signal,
          (waiter, cook) => inspectPreview(waiter, cook, origin, credentials));
        checkStop();
        console.log(JSON.stringify(inventory, null, 2));
      } catch (error) {
        if (controller.signal.aborted) throw new PlanStopped(stopReason || "Interrumpido por Ctrl+C.");
        if (error instanceof PreviewAccessError) throw error;
        // Playwright errors may include input values or request details. Keep them out of logs.
        throw new Error("No se pudo completar la inspección. Verificá Chromium, el acceso a Vercel Preview, las credenciales y que el panel tenga los controles esperados.");
      } finally {
        clearInterval(monitor);
      }
      return;
    }
    const plan = await planDay(config, () => {
      checkStop();
      if (performance.now() - started >= config.maxRuntimeSeconds * 1000) {
        throw new PlanStopped("Se alcanzó la duración máxima de ejecución.");
      }
    });
    const lines = [
      `Plan estimado · ${config.timeZone} · semilla ${plan.seed}`,
      ...plan.events.map((event) => `${clockTime(event.minute)} — Mesa virtual ${event.table} · atención ${event.attention} · ${event.label}${event.detail ? ` (${event.detail})` : ""}`),
      `Totales previstos: ${plan.stats.attentions} atenciones, ${plan.stats.products} productos, pico de ${plan.stats.peakTables} mesas ocupadas.`,
      `Llegadas omitidas por capacidad: ${plan.stats.skippedCapacity}; por horario de cierre: ${plan.stats.skippedClosing}.`,
    ];
    process.stdout.write(lines.join("\n") + "\n");
  } finally {
    process.off("SIGINT", onInterrupt);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Error en la planificación.");
  process.exitCode = error instanceof PlanStopped ? 130 : 2;
});
