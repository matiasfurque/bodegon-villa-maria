export const kitchenCodes = {
  pendiente: "COCINA_PENDIENTE",
  enPreparacion: "COCINA_EN_PREPARACION",
  listo: "COCINA_LISTO",
  entregado: "COCINA_ENTREGADO",
} as const;

export function nextKitchenState(current: string) {
  switch (current) {
    case kitchenCodes.pendiente: return kitchenCodes.enPreparacion;
    case kitchenCodes.enPreparacion: return kitchenCodes.listo;
    case kitchenCodes.listo: return kitchenCodes.entregado;
    default: return null;
  }
}

export function kitchenStatePermission(target: string) {
  return target === kitchenCodes.entregado ? "operaciones.gestionar" : "cocina.gestionar";
}
