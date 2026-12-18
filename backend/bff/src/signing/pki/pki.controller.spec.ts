import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { checkRevocation } from '../revocation/ocsp';
import { ensureCaChain, issueLeaf, loadCaChain } from './ca';
import { IssuedCertificatesService } from './issued-certificates.service';
import { PkiController } from './pki.controller';

vi.mock('jose', () => ({ createRemoteJWKSet: vi.fn(() => ({})), jwtVerify: vi.fn(async () => { throw new Error('sin token'); }) }));

const statuses = new Map<string, 'good' | 'revoked'>();
const registry = {
  status: vi.fn(async (serial: string) => {
    const s = statuses.get(serial);
    return s === 'good' ? { status: 'good' } : s === 'revoked' ? { status: 'revoked', revokedAt: new Date('2026-12-18T12:00:00Z'), reason: 1 } : { status: 'unknown' };
  }),
};
Reflect.defineMetadata('design:paramtypes', [IssuedCertificatesService], PkiController);
@Module({ controllers: [PkiController], providers: [{ provide: IssuedCertificatesService, useValue: registry }] })
class PkiFixture {}

describe('PKI pública por HTTP (OCSP propio y certificado de la AC)', () => {
  let app: NestExpressApplication;
  let base: string;
  let dir: string;
  const prev = process.env.PKI_DIR;

  beforeAll(async () => {
    vi.stubEnv('KEYCLOAK_ISSUER', 'https://identity.example.test/realms/prestige');
    dir = mkdtempSync(join(tmpdir(), 'pki-http-'));
    ensureCaChain(join(dir, 'ca'));
    process.env.PKI_DIR = dir;
    app = await NestFactory.create<NestExpressApplication>(PkiFixture, { logger: false });
    app.useGlobalGuards(new JwtAuthGuard(new Reflector()));
    app.useBodyParser('raw', { type: 'application/ocsp-request', limit: '8kb' });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.PKI_DIR;
    else process.env.PKI_DIR = prev;
    vi.unstubAllEnvs();
  });

  const issue = (cn: string) =>
    issueLeaf(loadCaChain(join(dir, 'ca')), { signerId: cn, commonName: cn, ocspUrl: `${base}/pki/ocsp`, caIssuersUrl: `${base}/pki/ca.der` });

  it('sin sesión: la evidencia baja la AC por «CA Issuers» y obtiene «good» firmado por ella', async () => {
    const leaf = issue('Ana');
    statuses.set(leaf.cert.serialNumber.replace(/^0+/, ''), 'good');
    const r = await checkRevocation(leaf.certPem, []);
    expect(r.method).toBe('OCSP');
    if (r.method !== 'OCSP') return;
    expect(r.status).toBe('good');
    expect(r.signatureVerified).toBe(true);
  });

  it('revocado y desconocido', async () => {
    const leaf = issue('Beto');
    statuses.set(leaf.cert.serialNumber.replace(/^0+/, ''), 'revoked');
    const r = await checkRevocation(leaf.certPem, []);
    expect(r.method === 'OCSP' && r.status).toBe('revoked');
    const stray = issue('Caro');
    const u = await checkRevocation(stray.certPem, []);
    expect(u.method === 'OCSP' && u.status).toBe('unknown');
  });

  it('cuerpo vacío o ilegible: malformedRequest con el tipo correcto', async () => {
    const res = await fetch(`${base}/pki/ocsp`, { method: 'POST', headers: { 'content-type': 'application/ocsp-request' }, body: new Uint8Array([1, 2, 3]) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/ocsp-response');
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from([0x30, 0x03, 0x0a, 0x01, 0x01]))).toBe(true);
  });

  it('la administración exige sesión', async () => {
    expect((await fetch(`${base}/pki/certificates`)).status).toBe(401);
    expect((await fetch(`${base}/pki/certificates/abc/revoke`, { method: 'POST' })).status).toBe(401);
  });
});
