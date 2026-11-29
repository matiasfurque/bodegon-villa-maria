import { kitchenCodes, kitchenStatePermission, nextKitchenState } from "@/modules/orders/kitchen-workflow";

type KitchenState = { codigo: string; nombre: string };

export function KitchenTransitionButton({ current, states, permissions, startPending, estimateValid, readyBlocked, onTransition }: {
  current: string;
  states: readonly KitchenState[];
  permissions: ReadonlySet<string>;
  startPending: boolean;
  estimateValid: boolean;
  readyBlocked: boolean;
  onTransition: (target: string) => void;
}) {
  const nextCode = nextKitchenState(current);
  if (!nextCode || !permissions.has(kitchenStatePermission(nextCode))) return null;
  const next = states.find((state) => state.codigo === nextCode);
  if (!next) return null;
  const disabled = startPending || (nextCode === kitchenCodes.enPreparacion && !estimateValid)
    || (nextCode === kitchenCodes.listo && readyBlocked);
  return (
    <button className="btn primary kitchen-next" type="button" disabled={disabled} onClick={() => onTransition(nextCode)}>
      Pasar a {next.nombre}
    </button>
  );
}
