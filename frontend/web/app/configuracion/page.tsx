import { redirect } from "next/navigation";

/**
 * Configuración se ve como índice y detalle (ver `ConfigShell`): al entrar se abre la primera sección,
 * Mi seguridad, que todas las personas tienen. El índice queda a la izquierda para cambiar de ajuste.
 */
export default function ConfiguracionPage() {
  redirect("/configuracion/seguridad");
}
