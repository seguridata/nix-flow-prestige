/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BadRequestException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentUploadsService } from './document-uploads.service';
import { documentMaxMb } from './upload-limits';

const ana = { tenantId: 'A', actorId: 'ana', actorName: 'Ana' };
const pdf = (n: number) => Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(n - 5, 7)]);

describe('DocumentUploadsService', () => {
  let root: string;
  let documents: any;
  let svc: DocumentUploadsService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'uploads-spec-'));
    documents = { create: vi.fn(async (p: any) => ({ id: 'doc1', size: p.bytes.length })) };
    svc = new DocumentUploadsService(documents, { root, maxBytes: 25, partBytes: 10 });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('arma el PDF con sus partes y lo da de alta como una subida directa', async () => {
    const bytes = pdf(23);
    const s = await svc.start(ana, { caseId: 'c1', filename: 'grande.pdf', size: bytes.length });
    expect(s).toMatchObject({ partBytes: 10, totalParts: 3, maxBytes: 25 });
    // En desorden: el servidor las pone en su lugar por índice.
    await svc.putPart(ana, s.uploadId, 2, bytes.subarray(20));
    await svc.putPart(ana, s.uploadId, 0, bytes.subarray(0, 10));
    await svc.putPart(ana, s.uploadId, 1, bytes.subarray(10, 20));
    await expect(svc.complete(ana, s.uploadId)).resolves.toEqual({ id: 'doc1', size: 23 });
    const call = documents.create.mock.calls[0][0];
    expect(Buffer.compare(call.bytes, bytes)).toBe(0);
    expect(call).toMatchObject({ caseId: 'c1', filename: 'grande.pdf', tenantId: 'A', actorId: 'ana', actorName: 'Ana' });
    expect(await readdir(root)).toEqual([]);
    // Un segundo «complete» no duplica el documento.
    await expect(svc.complete(ana, s.uploadId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rechaza con 413 y mensaje en español un archivo mayor que el tope', async () => {
    await expect(svc.start(ana, { caseId: 'c1', filename: 'x.pdf', size: 26 })).rejects.toThrow(PayloadTooLargeException);
    await expect(svc.start(ana, { caseId: 'c1', filename: 'x.pdf', size: 26 })).rejects.toThrow(/tamaño máximo permitido/);
  });

  it('no deja completar con partes faltantes ni de tamaño distinto', async () => {
    const s = await svc.start(ana, { caseId: 'c1', filename: 'x.pdf', size: 15 });
    await expect(svc.putPart(ana, s.uploadId, 0, Buffer.alloc(9))).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.putPart(ana, s.uploadId, 2, Buffer.alloc(5))).rejects.toBeInstanceOf(BadRequestException);
    await svc.putPart(ana, s.uploadId, 0, pdf(10));
    await expect(svc.complete(ana, s.uploadId)).rejects.toThrow(/Faltan partes/);
    expect(documents.create).not.toHaveBeenCalled();
  });

  it('otro usuario u otro tenant no ve la subida', async () => {
    const s = await svc.start(ana, { caseId: 'c1', filename: 'x.pdf', size: 5 });
    await expect(svc.putPart({ ...ana, actorId: 'beto' }, s.uploadId, 0, pdf(5))).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.complete({ ...ana, tenantId: 'B' }, s.uploadId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('borra las partes al cancelar', async () => {
    const s = await svc.start(ana, { caseId: 'c1', filename: 'x.pdf', size: 12 });
    await svc.putPart(ana, s.uploadId, 0, pdf(10));
    await svc.abort(ana, s.uploadId);
    expect(await readdir(root)).toEqual([]);
  });
});

describe('documentMaxMb', () => {
  it('lee DOCUMENT_MAX_MB con 25 por defecto y tope de 200', () => {
    expect(documentMaxMb(undefined)).toBe(25);
    expect(documentMaxMb('abc')).toBe(25);
    expect(documentMaxMb('0')).toBe(25);
    expect(documentMaxMb('50')).toBe(50);
    expect(documentMaxMb('999')).toBe(200);
  });
});
