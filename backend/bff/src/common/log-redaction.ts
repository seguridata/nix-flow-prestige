/**
 * Rutas que pino debe ocultar en cualquier log. Cabeceras con credenciales y el
 * material de la firma MULTILATERAL (llave, contraseña y certificado). Hoy ningún
 * log registra cuerpos de petición; esto protege contra un cambio futuro.
 */
export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-prestige-worker-token"]',
  'req.body.multilateralPrivateKey',
  'req.body.multilateralPassword',
  'req.body.multilateralCertificate',
  '*.multilateralPrivateKey',
  '*.multilateralPassword',
  '*.multilateralCertificate',
];
