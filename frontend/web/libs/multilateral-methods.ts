import type { SignatureMethod } from "@/libs/types";

/**
 * Métodos que no se combinan con la firma avanzada (MULTILATERAL): dejan una firma PAdES en el PDF, y el PDF final
 * que entrega el servicio de firma avanzada las invalida y no admite otras después. El BFF valida lo mismo.
 */
export const MULTILATERAL_INCOMPATIBLE: readonly SignatureMethod[] = ["DIGITAL", "CERTIFICADO_UNICO"];

/** Aviso que se muestra al elegir MULTILATERAL en cualquier pantalla que defina el tipo de firma. */
export const MULTILATERAL_WARNING = {
  title: "Firma avanzada",
  body:
    "Quien firme con firma avanzada usará su certificado propio (certificado, llave y contraseña). Se combina con los " +
    "otros métodos excepto la firma digital y el certificado de un solo uso, que se quitarán si los elegiste. Las " +
    "autógrafas deben estamparse antes de que alguien inicie la firma avanzada. ¿Deseas continuar?",
  confirm: "Sí, usar firma avanzada",
  cancel: "Cancelar",
} as const;

export interface MethodToggle {
  methods: SignatureMethod[];
  /** Hay que preguntar al usuario antes de aplicar el cambio; `methods` sigue siendo la lista anterior. */
  needsConfirmation: boolean;
}

/**
 * MULTILATERAL se elige solo tras confirmar y quita los métodos PAdES; elegir un método PAdES estando MULTILATERAL la
 * quita. Lo demás se combina libremente. Quitar un método lo deselecciona.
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
      ? { methods: [...current.filter((m) => !MULTILATERAL_INCOMPATIBLE.includes(m)), "MULTILATERAL"], needsConfirmation: false }
      : { methods: current, needsConfirmation: true };
  }
  if (MULTILATERAL_INCOMPATIBLE.includes(toggled)) {
    return { methods: [...current.filter((m) => m !== "MULTILATERAL"), toggled], needsConfirmation: false };
  }
  return { methods: [...current, toggled], needsConfirmation: false };
}
