import { describe, expect, it, vi } from 'vitest';
import { IdCaptureService } from './id-capture.service';
import { memoryTable } from './testing/memory-table';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);
const SCOPE = { tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' };

function setup(status = 'PENDIENTE', signerStatus = 'PENDIENTE') {
  const captures = memoryTable();
  let n = 0;
  const storage = {
    putObject: vi.fn(async (o: { filename: string }) => ({ objectKey: `evidence/t1/ine/${o.filename}-${++n}`, enc: { v: 1 }, sha256: String(n).repeat(64).slice(0, 64) })),
    deleteObject: vi.fn(async () => undefined),
  };
  const prisma = {
    signerIdCapture: captures,
    signatureRequest: {
      findFirst: async () => ({ id: 'sr-1', status, requireIdScan: true, signers: [{ signerId: 'maria', delegatedTo: null, status: signerStatus }] }),
    },
  };
  const collab = { audit: vi.fn(async () => ({})) };
  return { svc: new IdCaptureService(prisma as never, storage as never, collab as never), captures, storage, collab };
}

describe('IdCaptureService — INE como evidencia sin validar', () => {
  it('guarda frente y reverso cifrados, marca validated=false y abre el candado', async () => {
    const s = setup();
    await expect(s.svc.assertCaptured({ signerIdCapture: s.captures } as never, SCOPE)).rejects.toMatchObject({ status: 409 });
    const res = await s.svc.capture({ ...SCOPE, front: PNG, back: JPG });
    expect(res.validated).toBe(false);
    expect(s.captures.rows[0]).toMatchObject({ tenantId: 't1', frontMime: 'image/png', backMime: 'image/jpeg', validated: false });
    expect(s.storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'evidence/t1/ine', tenantId: 't1' }));
    expect(s.collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'ID_CAPTURED', payload: expect.objectContaining({ validated: false }) }));
    await expect(s.svc.assertCaptured({ signerIdCapture: s.captures } as never, SCOPE)).resolves.toBeUndefined();
    await expect(s.svc.status(SCOPE)).resolves.toMatchObject({ captured: true, validated: false });
  });

  it('una segunda captura reemplaza la primera y retira los objetos viejos', async () => {
    const s = setup();
    await s.svc.capture({ ...SCOPE, front: PNG, back: JPG });
    const old = { ...s.captures.rows[0] };
    await s.svc.capture({ ...SCOPE, front: JPG, back: PNG });
    expect(s.captures.rows).toHaveLength(1);
    expect(s.storage.deleteObject).toHaveBeenCalledWith(old.frontObjectKey, 't1');
    expect(s.storage.deleteObject).toHaveBeenCalledWith(old.backObjectKey, 't1');
  });

  it('rechaza archivos que no son imagen, faltantes o de quien ya firmó', async () => {
    await expect(setup().svc.capture({ ...SCOPE, front: Buffer.from('%PDF-1.7 x'), back: JPG })).rejects.toMatchObject({ status: 400 });
    await expect(setup().svc.capture({ ...SCOPE, front: PNG })).rejects.toMatchObject({ status: 400 });
    await expect(setup('PENDIENTE', 'FIRMADO').svc.capture({ ...SCOPE, front: PNG, back: JPG })).rejects.toMatchObject({ status: 409 });
    await expect(setup('COMPLETADA').svc.capture({ ...SCOPE, front: PNG, back: JPG })).rejects.toMatchObject({ status: 409 });
    await expect(setup().svc.capture({ ...SCOPE, signerId: 'intruso', front: PNG, back: JPG })).rejects.toMatchObject({ status: 404 });
  });
});
