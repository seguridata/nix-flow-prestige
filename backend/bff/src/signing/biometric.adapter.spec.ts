import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { BiometricSignerAdapter, biometricBinding } from './biometric.adapter';
import { buildBiometricEvidencePdf, summarizeVerificamex } from './biometric-evidence';
import type { SignCommand } from './signer-adapter';

vi.mock('./tsa/rfc3161', () => ({ requestTimestamp: vi.fn(async () => null) }));

const cmd = (over: Partial<SignCommand> = {}): SignCommand => ({
  method: 'BIOMETRICA',
  signerId: 'ana@x.mx',
  signerName: 'Ana Pérez',
  documentId: 'doc-1',
  documentTitle: 'Contrato.pdf',
  tenantId: 't',
  signatureRequestId: 'sr-1',
  documentHash: 'a'.repeat(64),
  pdfBytes: Buffer.from('%PDF-1.4'),
  ...over,
});

const row = (provider: string, sha: string) => ({
  id: `${provider}-row`,
  providerRef: `${provider}-ref`,
  decidedAt: new Date('2026-12-18T10:00:00Z'),
  resultSha256: sha,
});

function setup(opts: { ine?: boolean; liveness?: boolean; livenessRequired?: boolean; verificamex?: boolean } = {}) {
  const idv = {
    availability: () => ({
      VERIFICAMEX: opts.verificamex === false ? { configured: false, reason: 'falta VERIFICAMEX_API_KEY' } : { configured: true, reason: null },
      VERIFF: { configured: Boolean(opts.livenessRequired), reason: null },
    }),
    biometricLivenessRequired: () => Boolean(opts.livenessRequired),
    approvedEvidence: vi.fn(async ({ provider }: { provider: string }) => {
      if (provider === 'VERIFICAMEX' && opts.ine !== false) {
        return {
          row: row('VERIFICAMEX', 'b'.repeat(64)),
          result: {
            result: {
              validation: {
                dataOcr: { first_name: 'ANA', curp: 'PEXA900101MDFRRN09' },
                documentInformation: { documentVerifications: [{ name: 'Comprobación Facial', result: 'Ok' }] },
              },
              media: [],
            },
          },
        };
      }
      if (provider === 'VERIFF' && opts.liveness) return { row: row('VERIFF', 'c'.repeat(64)), result: null };
      return null;
    }),
    readMedia: vi.fn(),
  };
  const storage = { putObject: vi.fn(async () => ({ objectKey: 'evidence/t/biometria/x.pdf', enc: { v: 1 }, sha256: 'd'.repeat(64) })) };
  return { adapter: new BiometricSignerAdapter(idv as never, storage as never), idv, storage };
}

describe('BiometricSignerAdapter', () => {
  it('sin Verificamex no está disponible', () => {
    expect(setup({ verificamex: false }).adapter.capabilities()).toMatchObject({ configured: false });
    expect(setup().adapter.capabilities()).toMatchObject({ configured: true });
  });

  it('sin INE aprobada responde 409 INE_VALIDATION_REQUIRED', async () => {
    await expect(setup({ ine: false }).adapter.sign(cmd())).rejects.toMatchObject({ response: { error: 'INE_VALIDATION_REQUIRED' } });
  });

  it('con prueba de vida exigida y sin aprobar responde 409 LIVENESS_REQUIRED', async () => {
    await expect(setup({ livenessRequired: true }).adapter.sign(cmd())).rejects.toMatchObject({ response: { error: 'LIVENESS_REQUIRED' } });
  });

  it('firma: une documento y resultados, guarda la constancia y deja la prueba', async () => {
    const { adapter, storage } = setup({ livenessRequired: true, liveness: true });
    const out = await adapter.sign(cmd());
    const expected = biometricBinding({ documentHash: 'a'.repeat(64), signerId: 'ana@x.mx', ineResultSha256: 'b'.repeat(64), livenessResultSha256: 'c'.repeat(64) });
    expect(out.signatureHash).toBe(expected);
    expect(out.pending).toBeUndefined();
    expect(out.proofs?.[0]).toMatchObject({ kind: 'BIOMETRIC_SIGNATURE', objectKey: 'evidence/t/biometria/x.pdf' });
    expect(out.proofs?.[0].data).toMatchObject({ bindingHash: expected, ine: { validationId: 'VERIFICAMEX-ref' }, liveness: { sessionId: 'VERIFF-ref' } });
    const pdf = (storage.putObject.mock.calls[0] as unknown as [{ bytes: Buffer }])[0].bytes;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('el hash cambia si cambia el documento o el resultado del proveedor', () => {
    const base = { documentHash: 'a'.repeat(64), signerId: 's', ineResultSha256: 'b'.repeat(64), livenessResultSha256: null };
    expect(biometricBinding(base)).not.toBe(biometricBinding({ ...base, documentHash: 'e'.repeat(64) }));
    expect(biometricBinding(base)).not.toBe(biometricBinding({ ...base, ineResultSha256: 'f'.repeat(64) }));
  });
});

describe('constancia biométrica', () => {
  it('resume la lectura de la INE y las revisiones', () => {
    const s = summarizeVerificamex({
      result: {
        validation: { dataOcr: { first_name: 'ANA', curp: 'X', ignored: 'y' }, documentInformation: { documentVerifications: [{ name: 'RENAPO', result: 'Ok' }] } },
        certificatePdfBase64: Buffer.from('%PDF').toString('base64'),
        certificateSha256: 'f'.repeat(64),
      },
    });
    expect(s.ocr).toEqual([
      { label: 'Nombre(s)', value: 'ANA' },
      { label: 'CURP', value: 'X' },
    ]);
    expect(s.checks).toEqual([{ name: 'RENAPO', result: 'Ok' }]);
    expect(s.certificate?.toString()).toBe('%PDF');
  });

  it('copia las páginas del certificado del proveedor al final', async () => {
    const cert = await PDFDocument.create();
    cert.addPage();
    cert.addPage();
    const pdf = await buildBiometricEvidencePdf({
      signerName: 'Ana Pérez Núñez',
      signerId: 'ana',
      documentHash: 'a'.repeat(64),
      signatureRequestId: 'sr',
      signedAt: new Date(),
      bindingRule: 'r',
      bindingHash: 'b'.repeat(64),
      ine: { provider: 'Verificamex', validationId: 'v', decidedAt: null, resultSha256: null, certificateSha256: null, ocr: [], checks: [{ name: 'Comprobación Facial', result: 'Ok' }] },
      liveness: null,
      images: [],
      providerCertificate: Buffer.from(await cert.save()),
    });
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
  });
});
