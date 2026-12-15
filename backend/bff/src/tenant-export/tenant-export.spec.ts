import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { exportScope, extFor, REDACTED, safeName, serializeRow } from './tenant-export';
import { fileRefs } from './tenant-export.service';
import { UUID_TENANT_MODELS } from '../prisma/rls';

describe('exportación de tenant: reglas', () => {
  it('todo modelo del esquema tiene regla de alcance (un modelo nuevo obliga a decidir)', () => {
    const sinRegla = Prisma.dmmf.datamodel.models.filter((m) => !exportScope(m)).map((m) => m.name);
    expect(sinRegla).toEqual([]);
  });

  it('membresías, políticas y catálogos se filtran por uuid; los datos de negocio por slug', () => {
    const scope = (name: string) => exportScope(Prisma.dmmf.datamodel.models.find((m) => m.name === name)!)?.kind;
    expect(scope('TenantMembership')).toBe('uuid');
    expect(scope('Policy')).toBe('uuid');
    expect(scope('CatalogEntry')).toBe('uuid');
    expect(scope('Document')).toBe('slug');
    expect(scope('Signer')).toBe('relation');
    expect(scope('SignatureEventTimestamp')).toBe('by-request-ids');
    expect(scope('OneTimeLink')).toBe('skip');
    // RLS usa la misma regla: comparar con el UUID de la petición en estos modelos (CatalogEntry incluido).
    expect([...UUID_TENANT_MODELS].sort()).toEqual(['CatalogEntry', 'Policy', 'TenantMembership']);
  });

  it('redacta secretos y llaves envueltas, y serializa BigInt, Bytes y fechas', () => {
    expect(serializeRow('WebhookSubscription', { id: 'w', secret: 's3cr3t', previousSecret: null, url: 'https://x' })).toEqual({
      id: 'w', secret: REDACTED, previousSecret: null, url: 'https://x',
    });
    expect(serializeRow('TotpEnrollment', { secretCipher: 'c', secretEnc: { iv: 'x' } })).toEqual({ secretCipher: REDACTED, secretEnc: REDACTED });
    expect(serializeRow('OnboardingCase', { ineFront: { key: 'k', sha256: 'h', enc: { dek: 'x' } }, selfie: null })).toEqual({
      ineFront: { key: 'k', sha256: 'h', enc: REDACTED }, selfie: null,
    });
    const when = new Date('2026-12-14T10:00:00Z');
    expect(serializeRow('PasskeyCredential', { counter: 10n, publicKey: Buffer.from([1, 2]), createdAt: when })).toEqual({
      counter: '10', publicKey: { base64: 'AQI=' }, createdAt: '2026-12-14T10:00:00.000Z',
    });
  });

  it('nombres de archivo sin rutas ni caracteres peligrosos', () => {
    expect(safeName('../../etc/passwd', 'x')).toBe('passwd');
    expect(safeName('C:\\a\\contrato "final".pdf', 'x')).toBe('contrato _final_.pdf');
    expect(safeName('...', 'respaldo')).toBe('respaldo');
    expect(extFor('image/jpeg')).toBe('jpg');
    expect(extFor('video/webm;codecs=vp9')).toBe('webm');
    expect(extFor(undefined)).toBe('bin');
  });

  it('referencia los archivos de documentos, capturas y altas; ignora los que no tienen objeto', () => {
    const enc = { alg: 'x' };
    expect(fileRefs('Document', { id: 'd1', filename: 'a.pdf', objectKey: 'docs/t/a', enc, presentedObjectKey: null, presentedEnc: null })
      .map((r) => r.path)).toEqual(['archivos/documentos/d1/original-a.pdf']);
    expect(fileRefs('OnboardingCase', { id: 'o1', ineFront: { key: 'k1', enc }, ineBack: null, selfie: { key: 'k2', enc } })
      .map((r) => r.path)).toEqual(['archivos/altas/o1/ine-frente.bin', 'archivos/altas/o1/selfie.bin']);
    expect(fileRefs('Case', { id: 'c' })).toEqual([]);
  });
});
