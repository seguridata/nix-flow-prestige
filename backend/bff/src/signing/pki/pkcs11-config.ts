import { ServiceUnavailableException } from '@nestjs/common';

export interface Pkcs11Config {
  modulePath: string;
  slot: number;
  pin: string;
  keyLabel: string;
}

/** Marcador de `PKCS11_KEY_LABEL` que se sustituye por el tenant: una llave (y su certificado) por tenant en el HSM. */
export const TENANT_PLACEHOLDER = '{tenant}';

/**
 * Lee la configuración del HSM. Falta un dato → no hay firma.
 * No inventa módulo, slot, PIN ni etiqueta. Si la etiqueta lleva `{tenant}`, cada tenant firma con su propia llave
 * (`prestige-{tenant}` → `prestige-acme`) y sin tenant no se firma.
 */
export function readPkcs11Config(env: NodeJS.ProcessEnv, tenantId?: string): Pkcs11Config {
  const modulePath = env.PKCS11_MODULE?.trim() ?? '';
  const pin = env.PKCS11_PIN?.trim() ?? '';
  const keyLabel = env.PKCS11_KEY_LABEL?.trim() ?? '';
  const slotRaw = env.PKCS11_SLOT?.trim() ?? '0';
  if (!modulePath) {
    throw new ServiceUnavailableException(
      'Falta PKCS11_MODULE. Sin el módulo del HSM no hay firma, y la llave privada no se exporta.',
    );
  }
  if (!pin) {
    throw new ServiceUnavailableException('Falta PKCS11_PIN. Sin PIN el token no abre sesión.');
  }
  if (!keyLabel) {
    throw new ServiceUnavailableException(
      'Falta PKCS11_KEY_LABEL. Sin etiqueta no se elige la llave del token.',
    );
  }
  if (!/^\d+$/.test(slotRaw)) {
    throw new ServiceUnavailableException('PKCS11_SLOT tiene que ser un entero mayor o igual que 0.');
  }
  if (keyLabel.includes(TENANT_PLACEHOLDER)) {
    const tenant = tenantId?.trim() ?? '';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(tenant)) {
      throw new ServiceUnavailableException(
        'PKCS11_KEY_LABEL es por tenant ({tenant}) y la firma no trae un tenant válido: no se elige la llave de otro.',
      );
    }
    return { modulePath, slot: Number(slotRaw), pin, keyLabel: keyLabel.split(TENANT_PLACEHOLDER).join(tenant) };
  }
  return { modulePath, slot: Number(slotRaw), pin, keyLabel };
}

export function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('[redactado]');
}
