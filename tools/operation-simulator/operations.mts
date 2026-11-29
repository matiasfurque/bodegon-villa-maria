import type { Locator, Page } from "@playwright/test";
import { login, PreviewAccessError, shape, type Operator } from "./browser.mts";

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
  const [waiterTabs, cookTabs] = await Promise.all(
    [page, cook.page].map(async (rolePage) =>
      (await rolePage.locator(".tabs").getByRole("button").allTextContents()).map((tab) => tab.trim())),
  );
  if (waiterTabs.length !== 1 || waiterTabs[0] !== "Operaciones") {
    throw new PreviewAccessError("Empleado tiene un conjunto inesperado de pestañas.");
  }
  if (cookTabs.length !== 1 || cookTabs[0] !== "Cocina") {
    throw new PreviewAccessError("Cocinero tiene un conjunto inesperado de pestañas.");
  }
  await page.getByRole("heading", { name: "Mesas", exact: true }).waitFor();
  const free = page.locator("button.table-card").filter({ has: page.locator(".status").filter({ hasText: /^Libre$/ }) });
  await free.first().waitFor({ timeout: 12_000 }).catch(() => {});
  const tables = await page.locator("button.table-card").evaluateAll((cards) => cards.map((card) => ({
    number: Number(card.querySelector("h3")?.textContent?.trim().match(/^Mesa (\d+)$/)?.[1]),
    status: card.querySelector(".status")?.textContent?.trim() ?? "",
  })));
  if (tables.some((table) => !Number.isSafeInteger(table.number) || !table.status)) {
    throw new Error("No se pudo interpretar el estado de una mesa.");
  }
  const freeTables = tables.filter((table) => table.status === "Libre").map((table) => table.number);
  let products: { name: string; category: string }[] | null = null;
  let waiterControls: { name: string; enabled: boolean }[] = [];
  if (freeTables.length) {
    await tableCard(page, freeTables[0]).click();
    const panel = tablePanel(page, freeTables[0]);
    await panel.getByRole("button", { name: "Enviar pedido", exact: true }).waitFor();
    waiterControls = await panel.getByRole("button", { name: /^(Ocupar|Liberar|Cerrar cuenta|Baja|Enviar pedido)$/ }).evaluateAll(
      (buttons) => buttons.map((button) => ({ name: button.textContent!.trim(), enabled: !(button as HTMLButtonElement).disabled })),
    );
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
  const readTickets = () => board.locator("article.kitchen-ticket").evaluateAll((cards) => cards.map((card) => ({
    order: card.querySelector(".kitchen-ticket-head .auth-eyebrow")?.textContent?.trim() ?? "",
    status: card.querySelector(".kitchen-ticket-head .status")?.textContent?.trim() ?? "",
    availableActions: Array.from(card.querySelectorAll<HTMLButtonElement>(".kitchen-actions button, button.kitchen-next"))
      .filter((button) => !button.disabled).map((button) => button.textContent?.trim() ?? "").filter(Boolean),
  })));
  const tickets = await readTickets();
  const filters = board.locator(".preset-filter");
  await filters.getByRole("button", { name: "Entregado", exact: true }).click();
  await filters.locator("button.active").filter({ hasText: /^Entregado$/ }).waitFor();
  const deliveredTickets = await readTickets();
  if (deliveredTickets.some((ticket) => ticket.status !== "Entregado")) throw new Error("El filtro Entregado mostró otro estado.");
  if (deliveredTickets.some((ticket) => ticket.availableActions.length > 0)) {
    throw new Error("Una comanda entregada todavía ofrece transiciones de cocina.");
  }
  return {
    waiterTabs, cookTabs, tables, freeTables, products, sellableCount, waiterControls,
    productPickerMatchesCatalog: products === null ? null : products.length === sellableCount,
    paymentNames, kitchenStates, tickets, deliveredTickets,
  };
}
