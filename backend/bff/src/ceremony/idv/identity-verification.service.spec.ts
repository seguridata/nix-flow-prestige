// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { IdentityVerificationService } from './identity-verification.service';
import { veriffHmac } from './veriff.client';
import { memoryTable } from '../testing/memory-table';

const SCOPE = { tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' };
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);

function setup(opts: { veriffMode?: 'api' | 'hosted'; veriffConfigured?: boolean; vmxConfigured?: boolean } = {}) {
  const rows = memoryTable({ updatedAt: new Date(0), createdAt: new Date(), tries: 1, status: 'CREATED' });
  const storage = { putObject: vi.fn(async (o: { filename: string }) => ({ objectKey: `evidence/t1/idv/${o.filename}`, enc: { v: 1 }, sha256: 'f'.repeat(64) })) };
  const collab = { audit: vi.fn(async () => ({})) };
  const veriff = {
    mode: opts.veriffMode ?? 'api',
    problem: opts.veriffConfigured === false ? 'faltan VERIFF_API_KEY' : null,
    createSession: vi.fn(async () => ({ sessionId: 'sess-1', url: opts.veriffMode === 'hosted' ? 'https://flow.veriff.example/s' : null })),
    uploadMedia: vi.fn(async () => undefined),
    submit: vi.fn(async () => undefined),
    decision: vi.fn(async () => null),
    verifyWebhook: vi.fn((raw: Buffer, h: { signature?: string }) =>
      h.signature === veriffHmac(raw, 's') ? { sessionId: 'sess-1', status: 'approved', code: 9001, reason: null, decisionTime: null, raw: {} } : null,
    ),
  };
  const verificamex = {
    problem: opts.vmxConfigured === false ? 'falta VERIFICAMEX_API_KEY' : null,
    validateIne: vi.fn(async () => ({
      uuid: 'vmx-1',
      approved: true,
      message: null,
      failed: [] as string[],
      certificate: Buffer.from('%PDF-1.7'),
      raw: { dataOcr: {} },
    })),
  };
  const prisma = { signerIdentityVerification: rows };
  const svc = new IdentityVerificationService(prisma as never, storage as never, collab as never, veriff as never, verificamex as never);
  return { svc, rows, storage, collab, veriff, verificamex };
}

describe('IdentityVerificationService', () => {
  it('apagado sin credenciales: no se crea la solicitud ni se inicia', async () => {
    const s = setup({ veriffConfigured: false, vmxConfigured: false });
    expect(s.svc.availability().VERIFF).toEqual({ configured: false, reason: 'faltan VERIFF_API_KEY' });
    expect(() => s.svc.assertProviderUsable('VERIFICAMEX')).toThrow(/no está disponible/);
    await expect(s.svc.start({ ...SCOPE, provider: 'VERIFF', signerName: 'María', documentHash: 'h' })).rejects.toMatchObject({ status: 503 });
  });

  it('prueba de vida (modo api): sesión, tomas de la cara, envío y webhook aprobado abren el candado', async () => {
    const s = setup();
    const db = { signerIdentityVerification: s.rows } as never;
    await expect(s.svc.assertApproved(db, { ...SCOPE, provider: 'VERIFF' })).rejects.toMatchObject({ response: { error: 'LIVENESS_REQUIRED' } });

    const started = await s.svc.start({ ...SCOPE, provider: 'VERIFF', signerName: 'María', documentHash: 'h' });
    expect(started).toMatchObject({ status: 'CREATED', needsCapture: true, url: null });
    const call = s.veriff.createSession.mock.calls[0] as unknown as [{ vendorData: string; endUserId: string }];
    expect(call[0].vendorData).toMatch(/^[0-9a-f]{32}$/); // referencia opaca, no ids ni correos
    expect(JSON.stringify(call[0])).not.toContain('maria');

    await expect(s.svc.submitVeriffCapture({ ...SCOPE, faces: [JPG] })).rejects.toThrow(/mínimo 2/);
    const sent = await s.svc.submitVeriffCapture({ ...SCOPE, faces: [JPG, JPG, JPG] });
    expect(sent.status).toBe('SUBMITTED');
    expect(s.veriff.uploadMedia).toHaveBeenCalledTimes(3);
    expect(s.veriff.uploadMedia).toHaveBeenCalledWith('sess-1', 'face', JPG, 'image/jpeg');
    expect(s.veriff.submit).toHaveBeenCalledWith('sess-1');

    const raw = Buffer.from('{"verification":{"id":"sess-1"}}');
    await expect(s.svc.handleVeriffWebhook(raw, { authClient: 'k', signature: 'mala' })).resolves.toBe('rejected');
    await expect(s.svc.handleVeriffWebhook(raw, { authClient: 'k', signature: veriffHmac(raw, 's') })).resolves.toBe('applied');
    expect(s.rows.rows[0]).toMatchObject({ status: 'APPROVED', decisionCode: '9001', resultSha256: 'f'.repeat(64) });
    expect(s.storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'evidence/t1/idv', tenantId: 't1' }));
    expect(s.collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'IDENTITY_VERIFIED' }));
    await expect(s.svc.assertApproved(db, { ...SCOPE, provider: 'VERIFF' })).resolves.toBeUndefined();
    // Otra solicitud u otro proveedor siguen cerrados.
    await expect(s.svc.assertApproved(db, { ...SCOPE, provider: 'VERIFICAMEX' })).rejects.toMatchObject({ response: { error: 'INE_VALIDATION_REQUIRED' } });
    await expect(s.svc.assertApproved(db, { ...SCOPE, signatureRequestId: 'sr-2', provider: 'VERIFF' })).rejects.toMatchObject({ status: 409 });
  });

  it('prueba de vida (modo hosted): devuelve el enlace y no acepta fotos propias', async () => {
    const s = setup({ veriffMode: 'hosted' });
    const started = await s.svc.start({ ...SCOPE, provider: 'VERIFF', signerName: 'María', documentHash: 'h' });
    expect(started).toMatchObject({ status: 'CREATED', needsCapture: false, url: 'https://flow.veriff.example/s', canRetry: true });
    await expect(s.svc.submitVeriffCapture({ ...SCOPE, faces: [JPG, JPG] })).rejects.toThrow(/hosted/);
  });

  it('INE con Verificamex: fotos en nuestra pantalla, una llamada y el veredicto abre el candado', async () => {
    const s = setup();
    const started = await s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'a'.repeat(64) });
    expect(started).toMatchObject({ status: 'CREATED', needsCapture: true, url: null, canRetry: false });
    await expect(s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG })).rejects.toThrow(/selfie/);
    const done = await s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG });
    expect(done.status).toBe('APPROVED');
    expect(s.verificamex.validateIne).toHaveBeenCalledTimes(1);
    expect(s.rows.rows[0]).toMatchObject({ providerRef: 'vmx-1', status: 'APPROVED', decisionCode: 'APPROVED' });
    // Primero la INE (frente, reverso) y la selfie, cifradas para la firma biométrica; al final el resultado.
    const calls = s.storage.putObject.mock.calls as unknown as [{ bytes: Buffer; contentType: string }][];
    expect(calls.slice(0, 3).map((c) => c[0].contentType)).toEqual(['image/jpeg', 'image/jpeg', 'image/jpeg']);
    const result = JSON.parse(calls[3][0].bytes.toString('utf8')).result;
    expect(result.certificatePdfBase64).toBe(Buffer.from('%PDF-1.7').toString('base64'));
    expect(result.media.map((m: { role: string }) => m.role)).toEqual(['ine-frente', 'ine-reverso', 'selfie']);
    expect(s.collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'IDENTITY_VERIFICATION_SUBMITTED', payload: expect.objectContaining({ selfieSha256: expect.any(String) }) }));
    await expect(s.svc.assertApproved({ signerIdentityVerification: s.rows } as never, { ...SCOPE, provider: 'VERIFICAMEX' })).resolves.toBeUndefined();
    // No se vuelve a pagar una validación ya enviada.
    await expect(s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG })).rejects.toMatchObject({ status: 409 });
  });

  it('INE rechazada: se repite hasta 3 intentos; un error del proveedor no gasta intento', async () => {
    const s = setup();
    s.verificamex.validateIne.mockResolvedValue({ uuid: 'vmx-x', approved: false, message: 'Rostro no coincide', failed: ['Comprobación Facial'], certificate: null, raw: {} });
    await s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'h' });
    let v = await s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG });
    expect(v).toMatchObject({ status: 'RESUBMIT', canRetry: true, tries: 1 });
    expect(v.reason).toMatch(/Rostro no coincide.*Comprobación Facial/);

    s.verificamex.validateIne.mockRejectedValueOnce(new Error('Verificamex rechazó el token'));
    await s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'h' });
    v = await s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG });
    expect(v).toMatchObject({ status: 'ERROR', tries: 2, canRetry: true });
    v = await s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'h' });
    expect(v).toMatchObject({ status: 'CREATED', tries: 2 });
    v = await s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG });
    await s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'h' });
    v = await s.svc.submitIneCapture({ ...SCOPE, front: JPG, back: JPG, selfie: JPG });
    expect(v).toMatchObject({ status: 'DECLINED', tries: 3, canRetry: false });
    await expect(s.svc.start({ ...SCOPE, provider: 'VERIFICAMEX', signerName: 'María', documentHash: 'h' })).rejects.toMatchObject({ response: { error: 'INE_TRIES_EXHAUSTED' } });
  });
});
