/** URL pública del verificador (QR del PDF): `${PUBLIC_WEB_URL}/verificar/<código>`. `null` si no hay web pública. */
export function verificationUrl(code: string): string | null {
  const base = process.env.PUBLIC_WEB_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/verificar/${code}` : null;
}
