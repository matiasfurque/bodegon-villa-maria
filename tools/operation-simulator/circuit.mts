import type { Locator } from "@playwright/test";
import { shape, type Operator } from "./browser.mts";
import { actionButton, tableCard, tablePanel } from "./operations.mts";

type Circuit = { table: number; product: string; payment: string; estimate: number };
type Checkpoint = (event: { stage: string; table: number; order?: number; account?: number; requestId?: string }) => void;

const positiveId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const showState = (where: Locator, state: string) => where.locator(".status").filter({ hasText: new RegExp("^" + state + "$") }).waitFor();

async function checkedClick(button: Locator) {
  await button.waitFor();
  if (!await button.isEnabled()) throw new Error("La interfaz no habilita la acción esperada.");
  await button.click();
}

/** Prepared for a separately authorized run. The CLI never activates these guards. */
export async function runFirstCircuit(waiter: Operator, cook: Operator, options: Circuit, signal: AbortSignal, log: Checkpoint) {
  if (!waiter.guard.allowOperations || !cook.guard.allowOperations ||
      waiter.guard.origin !== cook.guard.origin || waiter.page === cook.page) {
    throw new Error("El circuito requiere autorización operativa y dos sesiones separadas en el mismo Preview.");
  }
  const { table, product, payment, estimate } = options;
  if (!positiveId(table) || !product.trim() || !payment.trim() || !Number.isInteger(estimate) || estimate < 5 || estimate > 60) {
    throw new Error("Indicá una mesa reservada, un producto, un medio de pago y una estimación de 5 a 60 minutos.");
  }

  const page = waiter.page;
  const card = tableCard(page, table);
  const panel = tablePanel(page, table);
  let order: number | undefined;
  let stage = "verificar mesa";
  const step = (next: string) => {
    signal.throwIfAborted();
    stage = next;
    log({ stage, table, order });
  };

  try {
    step(stage);
    await showState(card, "Libre");
    await checkedClick(card);
    await showState(panel, "Libre");
    await panel.locator(".draft-order-list").waitFor({ state: "hidden" });
    await panel.getByText("No hay pedido en curso para esta mesa.", { exact: true }).waitFor();
    const productButton = panel.locator(".product-option").filter({ has: page.getByText(product, { exact: true }) });
    const tableButton = actionButton(panel, "Ocupar");
    await productButton.waitFor();

    // The UI selected the table by number. Read its internal ID and revision from
    // the dashboard's own GET response, never by guessing that number equals ID.
    const [tables, products, activeOrders] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${waiter.guard.origin}/api/mesas` && r.request().method() === "GET" && r.ok())
        .then((r) => r.json() as Promise<unknown>),
      page.waitForResponse((r) => r.url() === waiter.guard.origin + "/api/products" && r.request().method() === "GET" && r.ok())
        .then((r) => r.json() as Promise<unknown>),
      page.waitForResponse((r) => r.url() === waiter.guard.origin + "/api/pedidos" && r.request().method() === "GET" && r.ok())
        .then((r) => r.json() as Promise<unknown>),
      checkedClick(actionButton(page, "Actualizar")),
    ]);
    if (!Array.isArray(tables)) throw new Error("La lista de mesas no está disponible.");
    const candidate = tables.map(shape).find((row) => row.numero === table);
    if (!candidate || !positiveId(candidate.id) || candidate.estadoCodigo !== "MESA_LIBRE" ||
        candidate.atencionToken !== null || !Number.isSafeInteger(candidate.revision)) throw new Error("La mesa dejó de estar libre.");
    const matches = Array.isArray(products) ? products.map(shape).filter((row) => row.activo === true && row.nombre === product) : [];
    const productId = matches.length === 1 ? matches[0].id : undefined;
    if (!positiveId(productId)) throw new Error("El producto no está disponible de forma inequívoca.");
    const mesaId = candidate.id;
    if (!Array.isArray(activeOrders) || activeOrders.map(shape).some((row) => row.mesaId === mesaId)) {
      throw new Error("No se confirmó que la mesa esté sin pedidos activos.");
    }
    const mesaPath = `/api/mesas/${mesaId}`;


    step("ocupar mesa");
    const occupied = shape(await waiter.guard.once({ method: "PATCH", path: mesaPath, validate: (value) => {
      const p = shape(value);
      return p.estado === "Ocupada" && p.revisionEsperada === candidate.revision && p.atencionTokenEsperado === null;
    } }, () => checkedClick(tableButton)));
    const token = occupied.atencionToken;
    if (occupied.id !== mesaId || occupied.estadoCodigo !== "MESA_OCUPADA" || typeof token !== "string" || !token) {
      throw new Error("No se pudo confirmar la atención abierta por esta sesión.");
    }
    await showState(panel, "Ocupada");
    await panel.locator(".draft-order-list").waitFor({ state: "hidden" });
    await panel.getByText("No hay pedido en curso para esta mesa.", { exact: true }).waitFor();

    step("enviar pedido");
    await checkedClick(productButton);
    if (await panel.getByRole("spinbutton", { name: "Cantidad" }).inputValue() !== "1") throw new Error("La cantidad inicial cambió.");
    await checkedClick(actionButton(panel, "Agregar al pedido"));
    const created = shape(await waiter.guard.once({ method: "POST", path: "/api/pedidos", validate: (value) => {
      const p = shape(value);
      if (p.mesaId !== mesaId || p.atencionToken !== token || typeof p.solicitudId !== "string" ||
          !/^[0-9a-f-]{36}$/i.test(p.solicitudId) || !Array.isArray(p.items) || p.items.length !== 1 ||
          shape(p.items[0]).cantidad !== 1 || shape(p.items[0]).productoId !== productId) return false;
      log({ stage, table, requestId: p.solicitudId });
      return true;
    } }, () => checkedClick(actionButton(panel, "Enviar pedido"))));
    if (!positiveId(created.id) || created.mesaId !== mesaId || created.atencionToken !== token ||
        !Array.isArray(created.items) || created.items.length !== 1 ||
        shape(shape(created.items[0]).producto).nombre !== product || created.estadoCocina !== "Pendiente") {
      throw new Error("El pedido confirmado no coincide con la atención y el producto esperados.");
    }
    const orderId = created.id;
    order = orderId;
    const orderPath = `/api/pedidos/${orderId}`;
    const ticket = cook.page.locator("article.kitchen-ticket").filter({ has: cook.page.getByText(`Pedido #${orderId}`, { exact: true }) });
    const waiterOrder = panel.locator(".card").filter({ has: page.getByText(`Pedido #${orderId}`, { exact: true }) });
    const change = async (operator: Operator, button: Locator, before: Record<string, unknown>, to: string, extra = (_: Record<string, unknown>) => true) => {
      const updated = shape(await operator.guard.once({ method: "PATCH", path: orderPath, validate: (value) => {
        const p = shape(value);
        return p.atencionToken === token && p.estadoCocinaEsperado === before.estadoCocinaCodigo &&
          p.estadoCocina === to && extra(p);
      } }, () => checkedClick(button)));
      if (updated.id !== orderId || updated.atencionToken !== token || updated.estadoCocinaCodigo !== (to === "Entregado" ? "COCINA_ENTREGADO" : to)) {
        throw new Error("No se confirmó el estado solicitado.");
      }
      return updated;
    };

    step("iniciar preparación");
    await showState(ticket, "Pendiente");
    await ticket.getByRole("heading", { name: `Mesa ${table}`, exact: true }).waitFor();
    await ticket.getByText(`1 x ${product}`, { exact: true }).waitFor();
    const estimates = ticket.getByRole("group", { name: `Tiempo estimado del pedido ${orderId}` });
    if ([10, 15, 20, 30].includes(estimate)) await checkedClick(actionButton(estimates, `${estimate} min`));
    else {
      await checkedClick(actionButton(estimates, "Otro"));
      await ticket.getByRole("spinbutton", { name: `Minutos personalizados para pedido ${orderId}` }).fill(String(estimate));
    }
    const preparing = await change(cook, actionButton(ticket, "Pasar a En preparacion"), created,
      "COCINA_EN_PREPARACION", (p) => p.preparacionEstimadaMinutos === estimate);
    if (preparing.preparacionEstimadaMinutos !== estimate) throw new Error("La estimación no quedó confirmada.");

    step("marcar listo");
    await showState(ticket, "En preparacion");
    if (await ticket.getByRole("alert").count()) throw new Error("El contenido de la comanda requiere revisión manual.");
    const ready = await change(cook, actionButton(ticket, "Pasar a Listo"), preparing, "COCINA_LISTO",
      (p) => p.revisionContenidoEsperada === preparing.revisionContenido);
    step("entregar");
    await showState(waiterOrder, "Listo");
    await waiterOrder.getByText("Listo para retirar por cocina", { exact: true }).waitFor();
    await change(waiter, actionButton(waiterOrder, "Marcar entregado"), ready, "Entregado");

    step("cerrar cuenta");
    await showState(waiterOrder, "Entregado");
    if (await panel.locator(".pedido-head").count() !== 1) throw new Error("La atención contiene otros pedidos.");
    await checkedClick(actionButton(panel, "Cerrar cuenta"));
    const dialog = page.getByRole("dialog", { name: "Detalle de cuenta" });
    await dialog.getByText(product, { exact: true }).waitFor();
    if (await dialog.locator("tbody tr").count() !== 1) throw new Error("La cuenta contiene consumos adicionales.");
    await checkedClick(dialog.locator('button[aria-expanded]'));
    await checkedClick(dialog.getByRole("option", { name: payment, exact: true }));
    if (await dialog.getByRole("spinbutton", { name: "Monto recibido" }).count()) {
      const subtotal = Number(shape(created.items[0]).subtotal);
      if (!Number.isFinite(subtotal) || subtotal <= 0) throw new Error("No se pudo obtener el monto de demostración.");
      await dialog.getByRole("spinbutton", { name: "Monto recibido" }).fill(String(subtotal));
    }
    const closed = shape(await waiter.guard.once({ method: "POST", path: "/api/cuentas", validate: (value) => {
      const p = shape(value);
      return p.mesaId === mesaId && p.atencionToken === token && p.metodoPago === payment;
    } }, () => checkedClick(actionButton(dialog, "Confirmar cierre"))));
    if (!positiveId(closed.id) || closed.atencionToken !== token || closed.mesaId !== mesaId || closed.metodoPago !== payment) {
      throw new Error("No se pudo confirmar el cierre.");
    }
    log({ stage: "cuenta confirmada", table, order, account: closed.id });
    await showState(card, "Libre");
    log({ stage: "mesa libre verificada", table, order, account: closed.id });
    return { order: orderId, account: closed.id };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message.split("\n")[0] : "Error de interfaz.";
    throw new Error(`Mesa ${table}${order ? `, pedido #${order}` : ""}, paso "${stage}": ${message} Revisá el estado antes de retomar.`);
  }
}
