import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { TenantExportController } from './tenant-export.controller';
import type { ExportSink, TenantExportService } from './tenant-export.service';
import type { ControlPlaneService } from '../control-plane/control-plane.service';

function fakeRes() {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('error', () => undefined); // destroy(err) emite error; en Express lo maneja el socket
  const headers: Record<string, unknown> = {};
  const res = Object.assign(stream, {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn((k: string, v: unknown) => { headers[k] = v; return res; }),
  });
  const ended = new Promise<void>((resolve) => { stream.on('finish', resolve); stream.on('close', resolve); });
  return { res: res as unknown as Response & PassThrough, body: () => Buffer.concat(chunks), headers, ended };
}

const user = { actorId: 'ana', tenantId: 'acme', roles: ['admin'] } as never;
const cp = { assertOwnTenant: vi.fn(async () => undefined) } as unknown as ControlPlaneService;

describe('GET admin/tenants/:tenant/export', () => {
  it('transmite un ZIP con las piezas que arma el servicio', async () => {
    const exporter = {
      findTenant: vi.fn(async () => ({ id: 'uuid-acme', slug: 'acme', name: 'Acme' })),
      export: vi.fn(async (_t: string, _a: string, sink: ExportSink) => {
        await sink.add('datos/Case.jsonl', Buffer.from('{"id":"c1"}\n'));
        await sink.add('manifest.json', Buffer.from('{}'));
        return {} as never;
      }),
    } as unknown as TenantExportService;
    const { res, body, headers, ended } = fakeRes();
    await new TenantExportController(cp, exporter).export('acme', undefined, user, res);
    await ended;
    const zip = body();
    expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(zip.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true); // fin del directorio central
    expect(zip.includes(Buffer.from('datos/Case.jsonl'))).toBe(true);
    expect(headers['Content-Disposition']).toMatch(/^attachment; filename="prestige-acme-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(headers['Cache-Control']).toBe('no-store');
    expect(exporter.export).toHaveBeenCalledWith('uuid-acme', 'ana', expect.anything(), { files: true });
  });

  it('?archivos=false pide solo datos; un fallo a medias corta la conexión', async () => {
    const exporter = {
      findTenant: vi.fn(async () => ({ id: 'uuid-acme', slug: 'acme', name: 'Acme' })),
      export: vi.fn(async (_t: string, _a: string, sink: ExportSink) => {
        await sink.add('datos/Case.jsonl', Buffer.from('x'));
        throw new Error('se cayó la base');
      }),
    } as unknown as TenantExportService;
    const { res, ended } = fakeRes();
    const destroy = vi.spyOn(res, 'destroy');
    await new TenantExportController(cp, exporter).export('acme', 'false', user, res);
    await ended;
    expect(exporter.export).toHaveBeenCalledWith('uuid-acme', 'ana', expect.anything(), { files: false });
    expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ message: 'se cayó la base' }));
  });

  it('un admin no exporta otro tenant (lo rechaza assertOwnTenant antes de escribir nada)', async () => {
    const deny = { assertOwnTenant: vi.fn(async () => { throw new Error('No puedes administrar un tenant distinto al tuyo'); }) } as unknown as ControlPlaneService;
    const exporter = { findTenant: vi.fn(), export: vi.fn() } as unknown as TenantExportService;
    const { res } = fakeRes();
    await expect(new TenantExportController(deny, exporter).export('otro', undefined, user, res)).rejects.toThrow(/distinto/);
    expect(exporter.export).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
