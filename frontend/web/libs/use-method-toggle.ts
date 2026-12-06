import { useState } from "react";

import { toggleMethod } from "@/libs/multilateral-methods";
import type { SignatureMethod } from "@/libs/types";

/**
 * Selección de métodos de firma con el aviso de MULTILATERAL: `toggle` aplica el cambio o abre el aviso, y
 * `warning` son las props de `MultilateralWarningDialog` (aceptar aplica; cancelar o cerrar revierte).
 * Lo comparten Enviar documento, el editor de formatos y Plantillas.
 */
export function useMethodToggle(current: SignatureMethod[], apply: (next: SignatureMethod[]) => void) {
  const [asking, setAsking] = useState(false);

  function toggle(method: SignatureMethod) {
    const result = toggleMethod(current, method, false);
    if (result.needsConfirmation) setAsking(true);
    else apply(result.methods);
  }

  return {
    toggle,
    warning: {
      open: asking,
      onConfirm: () => {
        setAsking(false);
        apply(toggleMethod(current, "MULTILATERAL", true).methods);
      },
      onCancel: () => setAsking(false),
    },
  };
}
