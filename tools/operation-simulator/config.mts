import { allowedTestOrigin, testOrigin } from "./restaurant.mts";

export type Range = [number, number];
export type Shift = {
  name: string; start: number; end: number; arrivalMinutes: Range;
  categories: string[]; includeProducts: string[]; excludeProducts: string[];
  productWeights: Record<string, number>;
};
export type Config = {
  start: number; end: number; timeZone: string; maxTables: number;
  maxAttentions: number; productsPerOrder: Range; reuseMinutes: Range;
  preparationMinutes: Range; stayMinutes: Range; activity: number;
  seed?: number; maxRuntimeSeconds: number; allowedTestOrigins: string[]; paymentWeights: Record<string, number>; shifts: Shift[];
};

function object(value: unknown, key: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${key}: se esperaba un objeto.`);
  }
  return value as Record<string, unknown>;
}

function number(value: unknown, key: string, min: number, max: number, integer = true): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min ||
      value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${key}: valor fuera de rango (${min}–${max}).`);
  }
  return value;
}

function range(value: unknown, key: string, min: number, max: number): Range {
  if (!Array.isArray(value) || value.length !== 2) throw new Error(`${key}: usá [mínimo, máximo].`);
  const lower = number(value[0], key, min, max);
  return [lower, number(value[1], key, lower, max)];
}

function label(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${key}: texto inválido.`);
  }
  return value.trim();
}

function list(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${key}: se esperaba una lista.`);
  return [...new Set(value.map((item) => label(item, key)))];
}

function weights(value: unknown, key: string, required = false): Record<string, number> {
  const entries = Object.entries(object(value, key)).map(([name, weight]) =>
    [label(name, key), number(weight, key, 0, 1_000_000, false)] as const);
  if (required && !entries.some(([, weight]) => weight > 0)) {
    throw new Error(`${key}: al menos un peso debe ser positivo.`);
  }
  return Object.fromEntries(entries);
}

function time(value: unknown, key: string): number {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error(`${key}: usá HH:MM dentro del mismo día.`);
  }
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function parseConfig(input: unknown, env: NodeJS.ProcessEnv = {}): Config {
  const raw = object(input, "configuración");
  const timeZone = "America/Argentina/Buenos_Aires";
  if (raw.timeZone !== timeZone) throw new Error(`timeZone: usá ${timeZone}.`);
  const start = time(raw.start, "start");
  const end = time(raw.end, "end");
  if (start >= end) throw new Error("El cierre debe ser posterior a la apertura.");
  const allowed = list(raw.allowedTestOrigins, "allowedTestOrigins").map(testOrigin);
  if (env.BVM_SIM_ORIGIN !== undefined) allowedTestOrigin(env.BVM_SIM_ORIGIN, allowed);
  if (!Array.isArray(raw.shifts) || raw.shifts.length === 0) throw new Error("Configurá al menos una franja.");
  const shifts = raw.shifts.map((value) => {
    const shift = object(value, "franja");
    const from = time(shift.start, "shifts.start");
    const to = time(shift.end, "shifts.end");
    if (from >= to) throw new Error("Una franja termina antes de comenzar o tiene duración nula.");
    const includeProducts = list(shift.includeProducts, "includeProducts");
    const excludeProducts = list(shift.excludeProducts, "excludeProducts");
    if (includeProducts.some((name) => excludeProducts.includes(name))) {
      throw new Error("Un producto figura tanto en inclusión como en exclusión.");
    }
    return {
      name: label(shift.name, "shifts.name"), start: from, end: to,
      arrivalMinutes: range(shift.arrivalMinutes, "arrivalMinutes", 1, 240),
      categories: list(shift.categories, "categories"), includeProducts, excludeProducts,
      productWeights: weights(shift.productWeights, "productWeights"),
    };
  }).sort((a, b) => a.start - b.start);
  if (shifts.some((shift, index) => index > 0 && shifts[index - 1].end > shift.start)) {
    throw new Error("Las franjas horarias se superponen.");
  }
  if (!shifts.some((shift) => shift.start < end && shift.end > start)) {
    throw new Error("La jornada no coincide con ninguna franja.");
  }
  const seed = env.BVM_SIM_SEED === undefined ? raw.seed :
    (/^\d+$/.test(env.BVM_SIM_SEED) ? Number(env.BVM_SIM_SEED) : NaN);
  return {
    start, end, timeZone, shifts, allowedTestOrigins: allowed,
    maxTables: number(raw.maxTables, "maxTables", 1, 100),
    maxAttentions: number(raw.maxAttentions, "maxAttentions", 1, 1000),
    productsPerOrder: range(raw.productsPerOrder, "productsPerOrder", 1, 30),
    reuseMinutes: range(raw.reuseMinutes, "reuseMinutes", 0, 120),
    preparationMinutes: range(raw.preparationMinutes, "preparationMinutes", 5, 60),
    stayMinutes: range(raw.stayMinutes, "stayMinutes", 0, 240),
    activity: number(raw.activity, "activity", 0.1, 5, false),
    maxRuntimeSeconds: number(raw.maxRuntimeSeconds, "maxRuntimeSeconds", 1, 3600),
    seed: seed === undefined ? undefined : number(seed, "seed", 0, 0xffffffff),
    paymentWeights: weights(raw.paymentWeights, "paymentWeights", true),
  };
}
