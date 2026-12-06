import type { SignatureMethod } from "@/libs/types";

/** Aviso que se muestra al elegir MULTILATERAL en cualquier pantalla que defina el tipo de firma. */
export const MULTILATERAL_WARNING = {
  title: "Firma multilateral",
  body:
    "Todos los firmantes de esta solicitud firmarán con su certificado propio (certificado, llave y contraseña) " +
    "y no se podrán combinar otros métodos de firma. Se quitarán los demás métodos que hayas elegido. ¿Deseas continuar?",
  confirm: "Sí, usar firma multilateral",
  cancel: "Cancelar",
} as const;

export interface MethodToggle {
  methods: SignatureMethod[];
  /** Hay que preguntar al usuario antes de aplicar el cambio; `methods` sigue siendo la lista anterior. */
  needsConfirmation: boolean;
}

/**
 * MULTILATERAL es todo o nada: sola en la solicitud y solo tras confirmar. Quitar un método
 * lo deselecciona; elegir cualquier otro estando MULTILATERAL la reemplaza.
 */
export function toggleMethod(
  current: SignatureMethod[],
  toggled: SignatureMethod,
  multilateralConfirmed: boolean,
): MethodToggle {
  if (current.includes(toggled)) {
    return { methods: current.filter((m) => m !== toggled), needsConfirmation: false };
  }
  if (toggled === "MULTILATERAL") {
    return multilateralConfirmed
      ? { methods: ["MULTILATERAL"], needsConfirmation: false }
      : { methods: current, needsConfirmation: true };
  }
  if (current.includes("MULTILATERAL")) return { methods: [toggled], needsConfirmation: false };
  return { methods: [...current, toggled], needsConfirmation: false };
}
