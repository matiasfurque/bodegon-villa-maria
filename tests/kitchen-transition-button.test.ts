import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KitchenTransitionButton } from "@/app/dashboard/kitchen-transition-button";
import { kitchenCodes as codes } from "@/modules/orders/kitchen-workflow";

const kitchen = "cocina.gestionar";
const floor = "operaciones.gestionar";
const states = [
  { codigo: codes.entregado, nombre: "Entregado" },
  { codigo: codes.listo, nombre: "Listo" },
  { codigo: codes.pendiente, nombre: "Pendiente" },
  { codigo: codes.enPreparacion, nombre: "En preparacion" },
];

function render(current: string, permissions: string[], options = {}) {
  return renderToStaticMarkup(createElement(KitchenTransitionButton, {
    current, states, permissions: new Set(permissions), startPending: false,
    estimateValid: true, readyBlocked: false, onTransition: () => {}, ...options,
  }));
}

describe("acciones visibles de la comanda", () => {
  it.each([[kitchen], [floor], [kitchen, floor], []].map((permissions) => ({ permissions })))(
    "oculta todas las transiciones de Entregado para $permissions", ({ permissions }) => {
      expect(render(codes.entregado, permissions)).toBe("");
    });

  it("ofrece únicamente el próximo paso permitido, incluso con el catálogo desordenado", () => {
    for (const [from, to] of [[codes.pendiente, "En preparacion"], [codes.enPreparacion, "Listo"]]) {
      const html = render(from, [kitchen]);
      expect(html.match(/<button\b/g)).toHaveLength(1);
      expect(html).toContain("Pasar a " + to);
      expect(render(from, [floor])).toBe("");
    }
    expect(render(codes.listo, [kitchen])).toBe("");
    expect(render(codes.listo, [kitchen, floor])).toContain("Pasar a Entregado");
    expect(render("estado desconocido", [kitchen, floor])).toBe("");
  });

  it("mantiene los controles de estimación, confirmación y revisión del contenido", () => {
    expect(render(codes.pendiente, [kitchen], { estimateValid: false })).toContain("disabled");
    expect(render(codes.pendiente, [kitchen], { startPending: true })).toContain("disabled");
    expect(render(codes.enPreparacion, [kitchen], { readyBlocked: true })).toContain("disabled");
    expect(render(codes.enPreparacion, [kitchen])).not.toContain("disabled");
  });
});
