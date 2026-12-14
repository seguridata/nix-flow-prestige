import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

const proof = { kind: 'NOM151_CONSTANCIA' as const, sha256: 'f'.repeat(64), data: { constancia: 'MA==' } };
const nom151Proof = vi.fn((_resp: Buffer, _hash: Buffer, _id: string) => ({ proof }));
vi.mock('./multilateral/nom151', () => ({ nom151Proof: (...args: [Buffer, Buffer, string]) => nom151Proof(...args) }));

import { MultilateralSignerAdapter } from './multilateral.adapter';
import type { MultilateralClient } from './multilateral/multilateral.client';
import type { MultilateralLedger, RegisteredSignature } from './multilateral/multilateral.ledger';
import type { SignCommand } from './signer-adapter';

const SIGNED_PDF = Buffer.from('%PDF-1.7 firmado por todos');
const CONSTANCIA = Buffer.from([0x30, 0x00]);
const REGISTERED: RegisteredSignature = {
  processId: 'ml-9',
  signatureHash: 'e'.repeat(64),
  pkcs7: 'UDc=',
  certificate: { serialNumber: '01', subject: 's', issuer: 'i', notBefore: 'a', notAfter: 'b' },
};

const client = (finalize = vi.fn(async () => ({ signedPdf: SIGNED_PDF, nom151: CONSTANCIA }))) =>
  ({ isConfigured: () => true, finalize, status: vi.fn(async () => ({ state: 'PENDING' as const })) }) as unknown as MultilateralClient & {
    finalize: typeof finalize;
  };
const ledger = { registered: vi.fn(async () => REGISTERED) } as unknown as MultilateralLedger;
const command = { method: 'MULTILATERAL', signerId: 'maria', signatureRequestId: 'sr-1', tenantId: 't', isLastSigner: true, multilateral: {} } as unknown as SignCommand;

describe('MultilateralSignerAdapter — constancia NOM-151', () => {
  it('el último firmante devuelve la constancia como prueba, ligada al SHA-256 del PDF firmado', async () => {
    const result = await new MultilateralSignerAdapter(client(), ledger).sign(command);
    expect(result.signedPdf?.equals(SIGNED_PDF)).toBe(true);
    expect(result.proofs).toEqual([proof]);
    const [resp, hash, processId] = nom151Proof.mock.calls.at(-1)!;
    expect(resp.equals(CONSTANCIA)).toBe(true);
    expect(hash.equals(createHash('sha256').update(SIGNED_PDF).digest())).toBe(true);
    expect(processId).toBe('ml-9');
  });

  it('reconcile también la devuelve al completar', async () => {
    const r = await new MultilateralSignerAdapter(client(), ledger).reconcile('ml-9', command);
    expect(r).toMatchObject({ status: 'completed', proofs: [proof] });
  });

  it('sin constancia en el cierre, la firma se completa sin prueba', async () => {
    const r = await new MultilateralSignerAdapter(client(vi.fn(async () => ({ signedPdf: SIGNED_PDF }))), ledger).reconcile('ml-9', command);
    expect(r.status).toBe('completed');
    expect(r.proofs).toBeUndefined();
  });
});
