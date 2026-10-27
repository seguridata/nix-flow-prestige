import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service';
import { MultilateralLedger } from './multilateral.ledger';

const CERTIFICATE = { serialNumber: '01a2b3', subject: 'CN=María', issuer: 'CN=María', notBefore: 'a', notAfter: 'b' };

function setup(row: unknown = null) {
  const prisma = {
    multilateralSignature: {
      findUnique: vi.fn(async () => row),
      upsert: vi.fn(async () => ({})),
    },
    signatureRequest: { updateMany: vi.fn(async () => ({ count: 1 })) },
  };
  return { prisma, ledger: new MultilateralLedger(prisma as unknown as PrismaService) };
}

describe('MultilateralLedger', () => {
  it('registered devuelve null si el firmante no tiene firma registrada', async () => {
    const { ledger, prisma } = setup(null);
    await expect(ledger.registered('sr-1', 'maria')).resolves.toBeNull();
    expect(prisma.multilateralSignature.findUnique).toHaveBeenCalledWith({
      where: { signatureRequestId_signerId: { signatureRequestId: 'sr-1', signerId: 'maria' } },
    });
  });

  it('registered devuelve proceso, hash, PKCS#7 y certificado de la fila', async () => {
    const { ledger } = setup({
      processId: 'ml-9',
      signatureHash: 'h'.repeat(64),
      pkcs7: 'UDc=',
      certificate: CERTIFICATE,
      signerId: 'maria',
    });
    await expect(ledger.registered('sr-1', 'maria')).resolves.toEqual({
      processId: 'ml-9',
      signatureHash: 'h'.repeat(64),
      pkcs7: 'UDc=',
      certificate: CERTIFICATE,
    });
  });

  it('recordProcess acota por tenant y solo escribe el proceso si la solicitud aún no tiene uno', async () => {
    const { ledger, prisma } = setup();
    await ledger.recordProcess('sr-1', 'seguridata', 'ml-9');
    expect(prisma.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'sr-1', tenantId: 'seguridata', multilateralProcessId: null },
      data: { multilateralProcessId: 'ml-9' },
    });
  });

  it('recordRegistered guarda la firma con upsert que no pisa una fila existente', async () => {
    const { ledger, prisma } = setup();
    await ledger.recordRegistered({
      signatureRequestId: 'sr-1',
      signerId: 'maria',
      processId: 'ml-9',
      signatureHash: 'h'.repeat(64),
      pkcs7: 'UDc=',
      certificate: CERTIFICATE,
    });
    expect(prisma.multilateralSignature.upsert).toHaveBeenCalledWith({
      where: { signatureRequestId_signerId: { signatureRequestId: 'sr-1', signerId: 'maria' } },
      create: {
        signatureRequestId: 'sr-1',
        signerId: 'maria',
        processId: 'ml-9',
        signatureHash: 'h'.repeat(64),
        pkcs7: 'UDc=',
        certificate: CERTIFICATE,
      },
      update: {},
    });
  });
});
