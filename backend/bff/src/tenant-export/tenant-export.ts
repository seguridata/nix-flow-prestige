import { createHash } from 'node:crypto';

/**
 * Formato del paquete de exportación de un tenant (portabilidad de datos y salida del cliente).
 *
 *   datos/<Modelo>.jsonl         una fila por línea, tal como está en la base (salvo lo redactado)
 *   archivos/<ruta>              documentos, plantillas, capturas y pruebas, ya descifrados
 *   manifest.json                inventario con el sha256 y tamaño de cada archivo del paquete
 *   manifest.sig.json            firma Ed25519 del manifiesto (la misma llave de los expedientes)
 */
export const TENANT_EXPORT_FORMAT = 'prestige-tenant-export/1';

/** Modelos que NO se exportan: retos efímeros sin valor fuera de la plataforma. */
export const SKIPPED_MODELS: Readonly<Record<string, string>> = {
  PasskeyRegistrationChallenge: 'reto efímero de registro de passkey',
  OneTimeLink: 'enlaces de un solo uso (solo el hash del token; caducan)',
  AuditAnchor: 'cabeza global de la bitácora, compartida entre tenants',
};

/**
 * Campos que se reemplazan por `"[redactado]"`: secretos de firma de webhooks, semillas TOTP, hashes de códigos OTP
 * y las llaves envueltas (`enc`) de los objetos cifrados. Los archivos van descifrados en `archivos/`, así que la
 * llave envuelta no le sirve al cliente y solo expondría material de la llave maestra.
 */
export const REDACTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  WebhookSubscription: ['secret', 'previousSecret'],
  SignerOtpChallenge: ['codeHash'],
  TotpEnrollment: ['secretCipher', 'secretEnc'],
  Document: ['enc', 'presentedEnc'],
  DocumentTemplate: ['enc'],
  SignerIdCapture: ['frontEnc', 'backEnc'],
  SignerIdentityVerification: ['resultEnc'],
  VideoSignChallenge: ['videoEnc'],
  SignatureCeremonyProof: ['enc'],
};

/** En estos JSON se quita la clave `enc` de cada referencia `{ key, sha256, size, enc }`. */
export const REDACTED_JSON_ENC: Readonly<Record<string, readonly string[]>> = {
  OnboardingCase: ['ineFront', 'ineBack', 'selfie'],
};

export const REDACTED = '[redactado]';

/** Fila → objeto JSON estable: BigInt como texto, Bytes en base64, fechas ISO. */
export function serializeRow(model: string, row: Record<string, unknown>): Record<string, unknown> {
  const redacted = new Set(REDACTED_FIELDS[model] ?? []);
  const jsonEnc = new Set(REDACTED_JSON_ENC[model] ?? []);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (redacted.has(k)) out[k] = v == null ? null : REDACTED;
    else if (jsonEnc.has(k)) out[k] = stripEnc(v);
    else out[k] = plain(v);
  }
  return out;
}

function stripEnc(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return plain(v);
  const { enc, ...rest } = v as Record<string, unknown>;
  return enc === undefined ? plain(rest) : { ...(plain(rest) as object), enc: REDACTED };
}

function plain(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { base64: Buffer.from(v).toString('base64') };
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

export const sha256Hex = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** Nombre de archivo seguro dentro del ZIP (sin rutas, sin caracteres de control). */
export function safeName(name: string | null | undefined, fallback: string): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  return clean || fallback;
}

export interface ExportedFile {
  path: string;
  sha256: string;
  bytes: number;
}

export interface MissingFile {
  path: string;
  objectKey: string;
  reason: string;
}

export interface TenantExportManifest {
  format: typeof TENANT_EXPORT_FORMAT;
  tenant: { id: string; slug: string; name: string };
  generatedAt: string;
  generatedBy: string;
  includesFiles: boolean;
  counts: Record<string, number>;
  files: ExportedFile[];
  missingFiles: MissingFile[];
  redacted: { fields: Record<string, readonly string[]>; jsonEnc: Record<string, readonly string[]>; skippedModels: Record<string, string> };
}

/** Cómo se acota cada modelo al tenant que se exporta. */
export type ExportScope =
  | { kind: 'tenant-row' }
  | { kind: 'slug' } // tenantId = slug del tenant (datos de negocio)
  | { kind: 'uuid' } // tenantId = uuid (relación con Tenant: membresías, políticas, catálogos)
  | { kind: 'relation'; where: (slug: string) => Record<string, unknown> }
  | { kind: 'by-request-ids' } // hijo de SignatureRequest sin relación declarada
  | { kind: 'skip'; reason: string };

interface DmmfField { name: string; kind: string; type: string; relationFromFields?: readonly string[] }
interface DmmfModel { name: string; fields: readonly DmmfField[] }

const RELATION_SCOPES: Readonly<Record<string, (slug: string) => Record<string, unknown>>> = {
  Signer: (slug) => ({ signatureRequest: { tenantId: slug } }),
  ConsentAcceptance: (slug) => ({ signatureRequest: { tenantId: slug } }),
  WebhookDelivery: (slug) => ({ subscription: { tenantId: slug } }),
};

/**
 * Clasifica un modelo del esquema. Un modelo nuevo sin `tenantId` y sin regla aquí devuelve `undefined`: la prueba
 * de cobertura lo detecta para que alguien decida si se exporta (y cómo) antes de fusionar.
 */
export function exportScope(model: DmmfModel): ExportScope | undefined {
  if (SKIPPED_MODELS[model.name]) return { kind: 'skip', reason: SKIPPED_MODELS[model.name] };
  if (model.name === 'Tenant') return { kind: 'tenant-row' };
  if (model.fields.some((f) => f.name === 'tenantId')) {
    const toTenant = model.fields.some((f) => f.kind === 'object' && f.type === 'Tenant' && f.relationFromFields?.includes('tenantId'));
    return { kind: toTenant ? 'uuid' : 'slug' };
  }
  if (RELATION_SCOPES[model.name]) return { kind: 'relation', where: RELATION_SCOPES[model.name] };
  if (model.name === 'SignatureEventTimestamp') return { kind: 'by-request-ids' };
  return undefined;
}

const EXT: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'application/json': 'json',
};
export const extFor = (mime: string | null | undefined): string => EXT[(mime ?? '').split(';')[0].trim()] ?? 'bin';
