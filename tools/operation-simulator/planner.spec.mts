import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig } from "./config.mts";
import { chooseWeighted, planDay, seededRandom, shiftAt } from "./planner.mts";

const sample = () => JSON.parse(readFileSync(new URL("./config.example.json", import.meta.url), "utf8"));
const entry = fileURLToPath(new URL("./run.mts", import.meta.url));

test("valida límites, pesos y solapamientos", () => {
  const input = sample();
  expect(parseConfig(input).maxTables).toBe(3);
  expect(() => parseConfig({ ...input, maxTables: 0 })).toThrow("maxTables");
  expect(() => parseConfig({ ...input, paymentWeights: { Efectivo: 0 } })).toThrow("peso");
  expect(() => parseConfig({ ...input, preparationMinutes: [3, 90] })).toThrow("preparationMinutes");
  input.shifts[1].start = "10:59";
  expect(() => parseConfig(input)).toThrow("superponen");
});

test("bloquea Production y orígenes ajenos a la lista", () => {
  const input = sample();
  expect(() => parseConfig(input, { BVM_SIM_ORIGIN: "https://preview.invalid" })).toThrow("lista");
  expect(() => parseConfig({ ...input, allowedTestOrigins: ["https://bodegonvillamaria.com.ar."] })).toThrow("prueba");
  expect(() => parseConfig(input, { BVM_SIM_ORIGIN: "http://localhost:3000/otra-ruta" })).toThrow("ruta");
  expect(parseConfig(input, { BVM_SIM_ORIGIN: "http://localhost:3000", BVM_SIM_SEED: "0" }).seed).toBe(0);
});

test("selecciona la franja correcta en sus límites", () => {
  const { shifts } = parseConfig(sample());
  expect(shiftAt(shifts, 659)?.name).toBe("Desayuno");
  expect(shiftAt(shifts, 660)?.name).toBe("Consumos ligeros");
  expect(shiftAt(shifts, 1320)).toBeUndefined();
});

test("reproduce el plan con la misma semilla y respeta pesos cero", async () => {
  const config = parseConfig(sample());
  expect(await planDay(config)).toEqual(await planDay(config));
  expect(await planDay({ ...config, seed: 2 })).not.toEqual(await planDay(config));
  expect(chooseWeighted({ Efectivo: 0, Transferencia: 5 }, seededRandom(0))).toBe("Transferencia");
});

test("varía la preparación y conserva el intervalo de reutilización", async () => {
  const config = parseConfig(sample());
  const plan = await planDay(config);
  const starts = plan.events.filter((event) => event.label === "Inicio de preparación previsto");
  const durations = starts.map((start) =>
    plan.events.find((event) => event.attention === start.attention && event.label === "Pedido listo previsto")!.minute - start.minute);
  expect(new Set(durations).size).toBeGreaterThan(1);
  expect(durations.every((value) => value >= 10 && value <= 35)).toBeTruthy();
  for (const event of plan.events.filter((item) => item.label === "Nueva atención prevista")) {
    const prior = plan.events.filter((item) =>
      item.table === event.table && item.attention < event.attention && item.label === "Mesa disponible para reutilizar").at(-1);
    if (prior) expect(prior.minute).toBeLessThanOrEqual(event.minute);
  }
});

test("limita mesas ocupadas y número de atenciones", async () => {
  const plan = await planDay(parseConfig({ ...sample(), maxTables: 2, maxAttentions: 4 }));
  let occupied = 0;
  for (const event of plan.events) {
    if (event.label === "Nueva atención prevista") occupied++;
    if (event.label === "Cierre previsto") occupied--;
    expect(occupied).toBeLessThanOrEqual(2);
  }
  expect(occupied).toBe(0);
  expect(plan.stats.attentions).toBe(4);
  expect(plan.stats.peakTables).toBe(2);
});

test("descarta llegadas que no pueden terminar antes del cierre", async () => {
  const config = parseConfig({ ...sample(), end: "09:30", preparationMinutes: [60, 60] });
  const plan = await planDay(config);
  expect(plan.stats.skippedClosing).toBeGreaterThan(0);
  expect(plan.events).toHaveLength(0);
});

test("atiende SIGINT durante el plan y sale sin publicar un cronograma parcial", () => {
  // Emit the process event after the CLI registers its handler, portably on Windows.
  const preload = 'process.on("newListener", name => { if (name === "SIGINT") setImmediate(() => process.emit(name)); });';
  const result = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(preload), entry], { encoding: "utf8", timeout: 5000 });
  expect(result.stderr).toContain("Ctrl+C");
  expect(result.status).toBe(130);
  expect(result.stdout).toBe("");
});

test("respeta STOP y rechaza --execute", () => {
  const cwd = mkdtempSync(join(tmpdir(), "bvm-sim-"));
  try {
    writeFileSync(join(cwd, "STOP"), "");
    const stop = spawnSync(process.execPath, [entry], { cwd, encoding: "utf8", timeout: 5000 });
    expect(stop.status).toBe(130);
    expect(stop.stderr).toContain("STOP");
    const execute = spawnSync(process.execPath, [entry, "--execute"], { cwd, encoding: "utf8", timeout: 5000 });
    expect(execute.status).toBe(2);
    expect(execute.stderr).toContain("no está habilitado");
  } finally {
    rmSync(join(cwd, "STOP"), { force: true });
    rmdirSync(cwd);
  }
});
