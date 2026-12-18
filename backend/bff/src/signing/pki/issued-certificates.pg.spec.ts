/**
 * OCSP propio de punta a punta contra un Postgres REAL con el rol de la app (RLS activo): se emite un certificado con
 * AIA hacia un servidor HTTP local que responde con `buildOcspResponse` + el registro, y la evidencia de firma
 * (`checkRevocation`) lo ve vigente; tras revocarlo, revocado. Se omite sin base de pruebas; mismas variables que
 * src/prisma/rls.pg.spec.ts (RLS_TEST_DATABASE_URL y RLS_TEST_OWNER_URL).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service';
import { runWithTenant } from '../../prisma/rls';
import { checkRevocation } from '../revocation/ocsp';
import { buildOcspResponse } from '../revocation/ocsp-responder';
import { ensureCaChain, issueLeaf, loadCaChain, type CaChain } from './ca';
import { IssuedCertificatesService } from './issued-certificates.service';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
const SYSTEM_KEY = 'llave-de-prueba-ocsp-propio-0123456789abcdef';
const LABEL = 'issued-certificates.pg.spec';
const TENANTS = ['pki-a', 'pki-b'];

describe.skipIf(!enabled)('OCSP propio con el registro de emitidos (Postgres real)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let svc: IssuedCertificatesService;
  let dir: string;
  let ca: CaChain;
  let server: Server;
  let base: string;
  let previous: { url?: string; rls?: string; key?: string };

  beforeAll(async () => {
    previous = { url: process.env.DATABASE_URL, rls: process.env.RLS_ENABLED, key: process.env.RLS_SYSTEM_KEY };
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    process.env.RLS_SYSTEM_KEY = SYSTEM_KEY;
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
    const hash = createHash('sha256').update(SYSTEM_KEY, 'utf8').digest();
    await owner.$executeRaw`INSERT INTO prestige_rls.system_key (key_hash, label) VALUES (${hash}, ${LABEL}) ON CONFLICT DO NOTHING`;
    await owner.issuedCertificate.deleteMany({ where: { tenantId: { in: TENANTS } } });
    svc = new IssuedCertificatesService(app);

    dir = mkdtempSync(join(tmpdir(), 'pki-pg-'));
    ensureCaChain(dir);
    ca = loadCaChain(dir);
    const key = { issuerCertPem: ca.intermediateCertPem, issuerKeyPem: readFileSync(join(dir, 'intermediate.key.pem'), 'utf8') };
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', async () => {
        const out = await buildOcspResponse(Buffer.concat(chunks), [key], (serial) => svc.status(serial));
        res.writeHead(200, { 'content-type': 'application/ocsp-response' }).end(out);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server?.close();
    rmSync(dir, { recursive: true, force: true });
    await owner.issuedCertificate.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await owner.$executeRaw`DELETE FROM prestige_rls.system_key WHERE label = ${LABEL}`;
    await app.$disconnect();
    await owner.$disconnect();
    process.env.DATABASE_URL = previous.url;
    process.env.RLS_ENABLED = previous.rls;
    process.env.RLS_SYSTEM_KEY = previous.key;
  });

  const issue = (cn: string) => issueLeaf(ca, { signerId: cn, commonName: cn, ocspUrl: `${base}/pki/ocsp` });

  it('anotado → «good»; revocado → «revoked»; sin anotar → «unknown»', async () => {
    const leaf = issue('Ana');
    const serial = await runWithTenant('pki-a', () => svc.record(leaf.certPem, { tenantId: 'pki-a', signerId: 'ana', purpose: 'FIRMA' }));

    const good = await checkRevocation(leaf.certPem, [ca.intermediateCertPem]);
    expect(good.method).toBe('OCSP');
    if (good.method !== 'OCSP') return;
    expect(good.status).toBe('good');
    expect(good.signatureVerified).toBe(true);
    expect(good.responder).toContain('Prestige Issuing CA');

    await runWithTenant('pki-a', () => svc.revoke(serial, 'pki-a', 1, 'dave'));
    expect(await runWithTenant('pki-a', () => svc.isRevoked(leaf.certPem, 'pki-a'))).toBe(true);
    const revoked = await checkRevocation(leaf.certPem, [ca.intermediateCertPem]);
    expect(revoked.method === 'OCSP' && revoked.status).toBe('revoked');

    const stray = issue('Sin registro');
    const unknown = await checkRevocation(stray.certPem, [ca.intermediateCertPem]);
    expect(unknown.method === 'OCSP' && unknown.status).toBe('unknown');
  });

  it('otra empresa no ve ni revoca los certificados ajenos (RLS)', async () => {
    const leaf = issue('Beto');
    const serial = await runWithTenant('pki-a', () => svc.record(leaf.certPem, { tenantId: 'pki-a', signerId: 'beto', purpose: 'FIRMA' }));
    expect(await runWithTenant('pki-b', () => svc.list('pki-b'))).toEqual([]);
    await expect(runWithTenant('pki-b', () => svc.revoke(serial, 'pki-b', 0, 'intruso'))).rejects.toThrow(/no encontrado/);
    expect(await runWithTenant('pki-a', () => svc.isRevoked(leaf.certPem, 'pki-a'))).toBe(false);
  });
});
