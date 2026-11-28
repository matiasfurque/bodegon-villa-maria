import type { Locator, Page } from "@playwright/test";
import { login, shape, type Operator } from "./browser.mts";

export const states = ["Pendiente", "En preparacion", "Listo", "Entregado"] as const;
export const actionButton = (where: Page | Locator, name: string) => where.getByRole("button", { name, exact: true });

export function tableCard(page: Page, number: number) {
  return page.locator("button.table-card").filter({ has: page.getByRole("heading", { name: `Mesa ${number}`, exact: true }) });
}

export function tablePanel(page: Page, number: number) {
  return page.locator(".workspace > .panel").filter({ has: page.getByRole("heading", { name: `Mesa ${number}`, level: 2, exact: true }) });
}

export async function inspectPreview(waiter: Operator, cook: Operator, origin: string, credentials: { waiter: Parameters<typeof login>[2]; cook: Parameters<typeof login>[2] }) {
  const [{ paymentNames, kitchenStates }, sellableCount] = await Promise.all([
    waiter.page.waitForResponse((r) => r.url() === `${origin}/api/catalogs` && r.request().method() === "GET" && r.ok(), { timeout: 25_000 })
      .then(async (response) => {
        const catalog = shape(await response.json());
        if (!Array.isArray(catalog.metodosPago) || !Array.isArray(catalog.cocinaEstados)) throw new Error("Catálogo incompleto.");
        const names = (items: unknown[]) => items.map((item) => shape(item).nombre).filter((name): name is string => typeof name === "string");
        return { paymentNames: names(catalog.metodosPago), kitchenStates: names(catalog.cocinaEstados) };
      }),
    waiter.page.waitForResponse((r) => r.url() === `${origin}/api/products` && r.request().method() === "GET" && r.ok(), { timeout: 25_000 })
      .then(async (response) => {
        const products: unknown = await response.json();
        if (!Array.isArray(products)) throw new Error("Catálogo de productos no disponible.");
        return products.filter((item) => shape(item).activo === true).length;
      }),
    login(waiter, origin, credentials.waiter, "Operaciones"),
    login(cook, origin, credentials.cook, "Cocina"),
  ]);
  const { page } = waiter;
  await page.getByRole("heading", { name: "Mesas", exact: true }).waitFor();
  const free = page.locator("button.table-card").filter({ has: page.locator(".status").filter({ hasText: /^Libre$/ }) });
  await free.first().waitFor({ timeout: 12_000 }).catch(() => {});
  const freeTables = (await free.getByRole("heading", { level: 3 }).allTextContents())
    .map((text) => /^Mesa (\d+)$/.exec(text.trim())).flatMap((match) => match ? [Number(match[1])] : []);
  let products: { name: string; category: string }[] | null = null;
  if (freeTables.length) {
    await tableCard(page, freeTables[0]).click();
    const panel = tablePanel(page, freeTables[0]);
    await panel.getByRole("button", { name: "Enviar pedido", exact: true }).waitFor();
    if (sellableCount > 0) await panel.locator(".product-option").first().waitFor();
    products = await panel.locator(".product-option").evaluateAll((options) => options.map((option) => ({
      name: option.querySelector("span strong")?.textContent?.trim() ?? "",
      category: option.querySelector("small")?.textContent?.trim() ?? "",
    })));
  }
  const board = cook.page.locator(".kitchen-board");
  await board.getByRole("heading", { name: "Cocina", exact: true }).waitFor();
  for (const state of states) {
    await board.locator(".preset-filter").getByRole("button", { name: state, exact: true }).waitFor();
    if (!kitchenStates.includes(state)) throw new Error("Un estado esperado no está en el catálogo.");
  }
  return { freeTables, products, paymentNames, kitchenStates };
}
