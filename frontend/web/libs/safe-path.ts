/**
 * A dónde volver después de entrar: solo rutas de Prestige. «//otro.sitio» y «/\otro.sitio» también empiezan con
 * diagonal, pero el navegador las abre fuera.
 */
export function safePath(path: string | null | undefined): string {
  return path && /^\/(?![/\\])/.test(path) && !/[\t\r\n]/.test(path) ? path : "/";
}
