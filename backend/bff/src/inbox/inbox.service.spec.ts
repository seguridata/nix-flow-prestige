/* eslint-disable @typescript-eslint/no-explicit-any */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { InboxService } from './inbox.service';

const expires = new Date('2026-10-08T14:00:00Z');

function request(over: Record<string, unknown> = {}) {
  return {
    id: 'sr1',
    documentId: 'd1',
    status: 'EN_FIRMA',
    order: 'SECUENCIAL',
    methods: ['AUTOGRAFA'],
    requestedByName: 'Ana Ruiz',
    createdAt: new Date('2026-10-06T10:00:00Z'),
    expiresAt: expires,
    signers: [
      { signerId: 'carlos', name: 'Carlos', status: 'PENDIENTE', sortOrder: 1, delegatedTo: null },
      { signerId: 'maria', name: 'María', status: 'FIRMADO', sortOrder: 0, delegatedTo: null },
    ],
    ...over,
  };
}

function svc(requests: unknown[]) {
  const signatureRequests = { listAll: vi.fn(async () => requests) };
  const documents = { findManyByIds: vi.fn(async () => new Map([['d1', { id: 'd1', caseId: 'c1', filename: 'Contrato.pdf' }]])) };
  const cases = { findManyByIds: vi.fn(async () => new Map([['c1', { id: 'c1', title: 'Torre Norte' }]])) };
  return new InboxService(signatureRequests as any, documents as any, cases as any);
}

describe('InboxService: vencimiento y firmantes', () => {
  it('forSigner devuelve expiresAt y los firmantes en orden', async () => {
    const [item] = await svc([request()]).forSigner('carlos', 'T');
    expect(item!.expiresAt).toBe(expires.toISOString());
    expect(item!.signers!.map((s) => s.signerId)).toEqual(['maria', 'carlos']);
    expect(item!.myTurn).toBe(true);
  });

  it('forSigner: sin vencimiento devuelve null, no undefined', async () => {
    const [item] = await svc([request({ expiresAt: null })]).forSigner('carlos', 'T');
    expect(item!.expiresAt).toBeNull();
  });

  it('forRequester devuelve expiresAt', async () => {
    const [item] = await svc([request()]).forRequester('ana', 'T');
    expect(item!.expiresAt).toBe(expires.toISOString());
  });
});

describe('InboxService: a quién le toca (Bandeja)', () => {
  it('quien delegó su firma ya no tiene acción pendiente', async () => {
    const delegated = request({
      order: 'PARALELO',
      signers: [{ signerId: 'carlos', name: 'Carlos', status: 'PENDIENTE', sortOrder: 0, delegatedTo: 'lucia' }],
    });
    const [item] = await svc([delegated]).forSigner('carlos', 'T');
    expect(item!.myTurn).toBe(false);
    expect(item!.myStatus).toBe('DELEGADO');
  });

  it('el delegado sí tiene el turno', async () => {
    const delegated = request({
      signers: [{ signerId: 'carlos', name: 'Carlos', status: 'PENDIENTE', sortOrder: 0, delegatedTo: 'lucia' }],
    });
    const [item] = await svc([delegated]).forSigner('lucia', 'T');
    expect(item!.myTurn).toBe(true);
    expect(item!.myStatus).toBe('PENDIENTE');
  });

  it('quien ya firmó no tiene el turno aunque el sobre siga abierto', async () => {
    const [item] = await svc([request({ order: 'PARALELO' })]).forSigner('maria', 'T');
    expect(item!.myStatus).toBe('FIRMADO');
    expect(item!.myTurn).toBe(false);
  });

  it('secuencial: no me toca si va otro antes', async () => {
    const seq = request({
      signers: [
        { signerId: 'maria', name: 'María', status: 'PENDIENTE', sortOrder: 0, delegatedTo: null },
        { signerId: 'carlos', name: 'Carlos', status: 'PENDIENTE', sortOrder: 1, delegatedTo: null },
      ],
    });
    const [item] = await svc([seq]).forSigner('carlos', 'T');
    expect(item!.myTurn).toBe(false);
  });
});

describe('InboxService: el tenant viaja a TODAS las consultas', () => {
  it('forSigner pasa el tenant a solicitudes, documentos y casos', async () => {
    const signatureRequests = { listAll: vi.fn(async () => [request()]) };
    const documents = { findManyByIds: vi.fn(async () => new Map()) };
    const cases = { findManyByIds: vi.fn(async () => new Map()) };
    await new InboxService(signatureRequests as any, documents as any, cases as any).forSigner('carlos', 'acme');
    expect(signatureRequests.listAll).toHaveBeenCalledWith('carlos', undefined, undefined, undefined, 'acme');
    expect(documents.findManyByIds).toHaveBeenCalledWith(['d1'], 'acme');
    expect(cases.findManyByIds).toHaveBeenCalledWith([], 'acme');
  });

  it('forRequester pasa el tenant a solicitudes, documentos y casos', async () => {
    const signatureRequests = { listAll: vi.fn(async () => [request()]) };
    const documents = { findManyByIds: vi.fn(async () => new Map()) };
    const cases = { findManyByIds: vi.fn(async () => new Map()) };
    await new InboxService(signatureRequests as any, documents as any, cases as any).forRequester('ana', 'acme');
    expect(signatureRequests.listAll).toHaveBeenCalledWith(undefined, undefined, undefined, 'ana', 'acme');
    expect(documents.findManyByIds).toHaveBeenCalledWith(['d1'], 'acme');
  });
});
