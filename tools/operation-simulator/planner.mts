import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { Config, Range, Shift } from "./config.mts";

export function seededRandom(seed: number) {
  // Mulberry32 accepts the full uint32 range, including zero.
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function shiftAt(shifts: Shift[], minute: number) {
  return shifts.find((shift) => shift.start <= minute && minute < shift.end);
}

export function chooseWeighted(weights: Record<string, number>, random: () => number): string {
  const entries = Object.entries(weights).filter(([, weight]) => weight > 0);
  let remaining = random() * entries.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [name, weight] of entries) {
    if (remaining < weight) return name;
    remaining -= weight;
  }
  const last = entries.at(-1);
  if (!last) throw new Error("No hay opciones con peso positivo.");
  return last[0];
}

const labels = ["Nueva atención prevista", "Mesa seleccionada", "Envío de pedido previsto",
  "Inicio de preparación previsto", "Pedido listo previsto", "Entrega prevista",
  "Cierre previsto", "Mesa disponible para reutilizar"] as const;

type PlanEvent = { minute: number; table: number; attention: number; label: typeof labels[number]; detail?: string };
type StopCheck = () => void;

export async function planDay(config: Config, checkStop: StopCheck = () => {}) {
  const seed = config.seed ?? randomBytes(4).readUInt32LE();
  const random = seededRandom(seed);
  const sample = ([min, max]: Range) => min + Math.floor(random() * (max - min + 1));
  const available = Array<number>(config.maxTables).fill(config.start);
  const events: PlanEvent[] = [];
  const stats = { attentions: 0, products: 0, skippedCapacity: 0, skippedClosing: 0, peakTables: 0 };
  const occupied = Array<number>(config.maxTables).fill(config.start);

  for (const shift of config.shifts) {
    const end = Math.min(config.end, shift.end);
    let arrival = Math.max(config.start, shift.start);
    const interval = () => Math.max(1, Math.round(sample(shift.arrivalMinutes) / config.activity));
    while (stats.attentions < config.maxAttentions) {
      arrival += interval();
      if (arrival >= end) break;
      await setImmediate();
      checkStop();
      const options = available.flatMap((minute, index) => minute <= arrival ? [index] : []);
      if (options.length === 0) {
        stats.skippedCapacity++;
        continue;
      }
      const table = options[sample([0, options.length - 1])];
      const selected = arrival + sample([0, 2]);
      const send = selected + sample([2, 8]);
      const prep = send + sample([1, 5]);
      const ready = prep + sample(config.preparationMinutes);
      const delivered = ready + sample([1, 6]);
      const close = delivered + sample(config.stayMinutes);
      if (close > config.end) {
        stats.skippedClosing++;
        continue;
      }

      const reuse = close + sample(config.reuseMinutes);
      occupied[table] = close;
      available[table] = reuse;
      stats.peakTables = Math.max(stats.peakTables, occupied.filter((until) => until > arrival).length);
      const attention = ++stats.attentions;
      const products = sample(config.productsPerOrder);
      stats.products += products;
      const payment = chooseWeighted(config.paymentWeights, random);
      [arrival, selected, send, prep, ready, delivered, close, reuse].forEach((minute, index) => {
        if (minute > config.end) return;
        const detail = index === 0 ? shift.name :
          index === 2 ? `Cantidad prevista: ${products}; selección de catálogo pendiente` :
          index === 6 ? payment : undefined;
        events.push({ minute, table: table + 1, attention, label: labels[index], detail });
      });
    }
  }
  checkStop();
  return { seed, stats, events: events.sort((a, b) => a.minute - b.minute) };
}

export function clockTime(minute: number): string {
  return [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");
}
