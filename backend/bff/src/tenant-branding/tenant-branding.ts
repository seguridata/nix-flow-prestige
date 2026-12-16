import { BadRequestException } from '@nestjs/common';

/** Clave de `Policy` con la marca del tenant. Sin fila: la marca de Prestige. */
export const TENANT_BRANDING_KEY = 'tenant.branding';

export interface TenantBranding {
  /** Nombre que ve el firmante (portal y correos). */
  displayName: string;
  /** Color principal (encabezado y botones), `#RRGGBB`. */
  primaryColor: string;
  /** Color de acento, `#RRGGBB`. */
  accentColor: string;
  /** Logo como data URL PNG, JPEG o WebP (sin SVG: puede llevar script). Solo portal; los correos no cargan imágenes. */
  logoDataUrl?: string;
  /** Correo de contacto que se muestra al firmante. */
  supportEmail?: string;
  /** `tenant` si el tenant definió su marca; `default` si es la de Prestige. */
  source: 'tenant' | 'default';
}

export const DEFAULT_BRANDING: TenantBranding = {
  displayName: 'Prestige',
  primaryColor: '#191919',
  accentColor: '#84BD00',
  source: 'default',
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
/** Tamaño máximo del logo ya decodificado. */
export const MAX_LOGO_BYTES = 100 * 1024;
const FIELDS = ['displayName', 'primaryColor', 'accentColor', 'logoDataUrl', 'supportEmail'] as const;

/** Firmas de archivo: el contenido debe ser de verdad el tipo que declara la data URL. */
function sniff(kind: string, bytes: Buffer): boolean {
  if (kind === 'png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (kind === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

/** Valida y normaliza el valor de la política. Lanza 400 con el campo que falla. */
export function parseTenantBranding(value: unknown): Omit<TenantBranding, 'source'> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('tenant.branding debe ser un objeto');
  }
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (!(FIELDS as readonly string[]).includes(key)) throw new BadRequestException(`tenant.branding: campo desconocido ${key}`);
  }
  const name = typeof v.displayName === 'string' ? v.displayName.trim() : '';
  if (!name || name.length > 60 || /[\r\n<>]/.test(name)) {
    throw new BadRequestException('tenant.branding.displayName: de 1 a 60 caracteres, sin saltos de línea ni < >');
  }
  const color = (key: 'primaryColor' | 'accentColor') => {
    const c = v[key] ?? DEFAULT_BRANDING[key];
    if (typeof c !== 'string' || !HEX.test(c)) throw new BadRequestException(`tenant.branding.${key}: usa #RRGGBB`);
    return c.toUpperCase();
  };
  const out: Omit<TenantBranding, 'source'> = { displayName: name, primaryColor: color('primaryColor'), accentColor: color('accentColor') };
  if (v.logoDataUrl !== undefined && v.logoDataUrl !== null) {
    const m = typeof v.logoDataUrl === 'string' ? LOGO.exec(v.logoDataUrl) : null;
    if (!m) throw new BadRequestException('tenant.branding.logoDataUrl: data URL PNG, JPEG o WebP en base64');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > MAX_LOGO_BYTES) throw new BadRequestException(`tenant.branding.logoDataUrl: máximo ${MAX_LOGO_BYTES / 1024} KB`);
    if (!sniff(m[1], bytes)) throw new BadRequestException('tenant.branding.logoDataUrl: el contenido no es la imagen que declara');
    out.logoDataUrl = v.logoDataUrl as string;
  }
  if (v.supportEmail !== undefined && v.supportEmail !== null) {
    if (typeof v.supportEmail !== 'string' || v.supportEmail.length > 254 || !EMAIL.test(v.supportEmail)) {
      throw new BadRequestException('tenant.branding.supportEmail: correo inválido');
    }
    out.supportEmail = v.supportEmail;
  }
  return out;
}
