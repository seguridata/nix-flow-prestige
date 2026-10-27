import { useMemo, useRef } from "react";

/**
 * Guarda un valor fuera del estado de React y de las `variables` de una mutación: `take` lo entrega una sola vez
 * y lo borra. Sirve para material que no debe quedar retenido (llave y contraseña de la firma multilateral):
 * React Query conserva las `variables` de una mutación mientras la página esté montada y después durante su gcTime.
 */
export function useOneShot<T>() {
  const slot = useRef<T | undefined>(undefined);
  return useMemo(
    () => ({
      put(value: T) {
        slot.current = value;
      },
      take(): T | undefined {
        const value = slot.current;
        slot.current = undefined;
        return value;
      },
    }),
    [],
  );
}
