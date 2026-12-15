/**
 * Exportación de un tenant contra Postgres real con el rol de la app y RLS activo. Requiere RLS_TEST_DATABASE_URL
 * (prestige_app) y RLS_TEST_OWNER_URL (dueño, para sembrar y registrar la llave de sistema); sin ellas se omite.
 */
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/rls';
import { runAsSystem } from '../prisma/tenant-guard';
import { ManifestSigner } from '../evidence/manifest-signer';
import type { StorageService } from '../storage/storage.service';
import { REDACTED, type TenantExportManifest } from './tenant-export';
import { TenantExportService, type ExportSink } from './tenant-export.service';

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const OWNER_URL = process.env.RLS_TEST_OWNER_URL;
const enabled = Boolean(APP_URL && OWNER_URL);
const SYSTEM_KEY = randomBytes(32).toString('hex');
const SYSTEM_KEY_LABEL = 'tenant-export.pg.spec';
const A = 'exporta-a';
const B = 'exporta-b';

class MemorySink implements ExportSink {
  readonly files = new Map<string, Buffer>();
  async add(path: string, data: Buffer) {
    if (this.files.has(path)) throw new Error(`duplicado: ${path}`);
    this.files.set(path, data);
  }
  rows(model: string): Record<string, unknown>[] {
    const buf = this.files.get(`datos/${model}.jsonl`);
    if (!buf) throw new Error(`falta datos/${model}.jsonl`);
    return buf.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
}

/** Storage falso: devuelve los bytes «descifrados» de las claves conocidas y falla con las demás. */
const fakeStorage = (objects: Record<string, Buffer>) =>
  ({
    getObject: async (key: string, _enc: unknown, tenantId: string) => {
      if (!key.includes(`/${tenantId}/`)) throw new Error(`clave ajena a ${tenantId}`);
      const b = objects[key];
      if (!b) throw new Error('NoSuchKey');
      return b;
    },
  }) as unknown as StorageService;

describe.skipIf(!enabled)('Exportación de tenant en Postgres real (rol de la app, RLS)', () => {
  let app: PrismaService;
  let owner: PrismaClient;
  let signer: ManifestSigner;
  let pkiDir: string;
  let uuidA: string;
  const previous: Record<string, string | undefined> = {};
  const objects = { 'docs/exporta-a/k1': Buffer.from('%PDF-1.7 contrato A') };

  async function cleanup() {
    for (const slug of [A, B]) {
      await owner.signatureEventTimestamp.deleteMany({ where: { signerId: { startsWith: `firmante-${slug}` } } });
      await owner.webhookDelivery.deleteMany({ where: { subscription: { tenantId: slug } } });
      await owner.webhookSubscription.deleteMany({ where: { tenantId: slug } });
      await owner.totpEnrollment.deleteMany({ where: { tenantId: slug } });
      await owner.signer.deleteMany({ where: { signatureRequest: { tenantId: slug } } });
      await owner.signatureRequest.deleteMany({ where: { tenantId: slug } });
      await owner.document.deleteMany({ where: { tenantId: slug } });
      await owner.case.deleteMany({ where: { tenantId: slug } });
      await owner.tenant.deleteMany({ where: { slug } });
    }
  }

  async function seed(slug: string, uuid: string) {
    const kase = await owner.case.create({ data: { tenantId: slug, title: `Expediente ${slug}` } });
    const doc = await owner.document.create({
      data: { caseId: kase.id, tenantId: slug, filename: `contrato-${slug}.pdf`, hash: createHash('sha256').update(slug).digest('hex'), objectKey: `docs/${slug}/k1`, enc: { dek: 'envuelta' }, sizeBytes: 20 },
    });
    const sr = await owner.signatureRequest.create({ data: { documentId: doc.id, tenantId: slug, methods: ['ACCEPT'] } });
    await owner.signer.create({ data: { signatureRequestId: sr.id, signerId: `firmante-${slug}`, name: 'Ana' } });
    await owner.signatureEventTimestamp.create({
      data: { signatureRequestId: sr.id, signerId: `firmante-${slug}`, signedHash: 'h', provider: 'tsa', tokenHash: 't', token: 'tok', issuedAt: new Date() },
    });
    const sub = await owner.webhookSubscription.create({ data: { tenantId: slug, url: `https://${slug}.example/hook`, secret: `secreto-${slug}`, events: ['*'] } });
    await owner.webhookDelivery.create({ data: { subscriptionId: sub.id, eventType: 'x', eventId: `e-${slug}`, payload: {} } });
    await owner.totpEnrollment.create({ data: { tenantId: slug, userId: 'ana', secretCipher: 'cifrado', secretEnc: { dek: 'x' } } });
    await owner.tenantMembership.create({ data: { tenantId: uuid, userId: `admin-${slug}`, roles: ['admin'] } });
    await owner.policy.create({ data: { tenantId: uuid, key: 'tenant.branding', value: { displayName: slug } } });
    await owner.catalogEntry.create({ data: { tenantId: uuid, kind: 'area', key: 'rh', label: `RH ${slug}` } });
  }

  beforeAll(async () => {
    for (const k of ['DATABASE_URL', 'RLS_ENABLED', 'RLS_SYSTEM_KEY', 'PKI_DIR']) previous[k] = process.env[k];
    process.env.DATABASE_URL = APP_URL;
    process.env.RLS_ENABLED = 'true';
    process.env.RLS_SYSTEM_KEY = SYSTEM_KEY;
    pkiDir = mkdtempSync(join(tmpdir(), 'export-pki-'));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(pkiDir, 'manifest-signing.key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(join(pkiDir, 'manifest-signing.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    process.env.PKI_DIR = relative(process.cwd(), pkiDir);
    signer = new ManifestSigner();
    app = new PrismaService();
    await app.$connect();
    owner = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
    const hash = createHash('sha256').update(SYSTEM_KEY, 'utf8').digest();
    await owner.$executeRaw`INSERT INTO prestige_rls.system_key (key_hash, label) VALUES (${hash}, ${SYSTEM_KEY_LABEL}) ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!owner) return;
    await cleanup();
    await owner.$executeRaw`DELETE FROM prestige_rls.system_key WHERE label = ${SYSTEM_KEY_LABEL}`;
    await app.$disconnect();
    await owner.$disconnect();
    rmSync(pkiDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(async () => {
    await cleanup();
    uuidA = (await owner.tenant.create({ data: { slug: A, name: 'Exporta A' } })).id;
    const uuidB = (await owner.tenant.create({ data: { slug: B, name: 'Exporta B' } })).id;
    await seed(A, uuidA);
    await seed(B, uuidB);
  });

  function assertOnlyA(sink: MemorySink, manifest: TenantExportManifest) {
    const all = [...sink.files.entries()].filter(([p]) => p.startsWith('datos/')).map(([, b]) => b.toString('utf8')).join('\n');
    expect(all).not.toContain(B);
    expect(manifest.tenant).toMatchObject({ id: uuidA, slug: A });
    expect(sink.rows('Tenant')).toHaveLength(1);
    expect(sink.rows('Document')).toHaveLength(1);
    expect(sink.rows('Signer')).toHaveLength(1);
    expect(sink.rows('SignatureEventTimestamp')).toHaveLength(1);
    expect(sink.rows('WebhookDelivery')).toHaveLength(1);
    expect(sink.rows('TenantMembership')).toEqual([expect.objectContaining({ userId: `admin-${A}` })]);
    expect(sink.rows('Policy')).toHaveLength(1);
    expect(sink.rows('CatalogEntry')).toEqual([expect.objectContaining({ label: `RH ${A}` })]);
  }

  it('como admin del tenant: solo sus datos, secretos redactados, archivos descifrados y manifiesto firmado', async () => {
    const sink = new MemorySink();
    const svc = new TenantExportService(app, fakeStorage(objects), signer);
    const manifest = await runWithTenant(A, () => svc.export(A, `admin-${A}`, sink), uuidA);

    assertOnlyA(sink, manifest);
    expect(sink.rows('WebhookSubscription')[0]).toMatchObject({ secret: REDACTED });
    expect(sink.rows('TotpEnrollment')[0]).toMatchObject({ secretCipher: REDACTED, secretEnc: REDACTED });
    expect(sink.rows('Document')[0]).toMatchObject({ enc: REDACTED, presentedEnc: null });
    expect(sink.files.has('datos/PasskeyRegistrationChallenge.jsonl')).toBe(false);

    const [docPath] = [...sink.files.keys()].filter((p) => p.startsWith('archivos/documentos/'));
    expect(docPath).toMatch(/original-contrato-exporta-a\.pdf$/);
    expect(sink.files.get(docPath)!.toString()).toBe('%PDF-1.7 contrato A');

    // Cada pieza del paquete está en el manifiesto con su sha256 real.
    for (const f of manifest.files) {
      expect(createHash('sha256').update(sink.files.get(f.path)!).digest('hex')).toBe(f.sha256);
    }
    expect(manifest.files.length).toBe(sink.files.size - 2); // menos manifest.json y manifest.sig.json
    const sig = JSON.parse(sink.files.get('manifest.sig.json')!.toString());
    const parsed = JSON.parse(sink.files.get('manifest.json')!.toString());
    expect(signer.verify(parsed, sig.signature, sig.publicKeyPem)).toBe(true);
    parsed.counts.Document = 99;
    expect(signer.verify(parsed, sig.signature, sig.publicKeyPem)).toBe(false);
  });

  it('como sistema (operador de plataforma): los filtros explícitos mantienen fuera al otro tenant', async () => {
    const sink = new MemorySink();
    const svc = new TenantExportService(app, fakeStorage(objects), signer);
    const manifest = await runAsSystem('prueba de exportación', () => svc.export(uuidA, 'platform_admin', sink));
    assertOnlyA(sink, manifest);
  });

  it('un archivo que falta en storage no aborta: queda listado en el manifiesto', async () => {
    const sink = new MemorySink();
    const svc = new TenantExportService(app, fakeStorage({}), signer);
    const manifest = await runWithTenant(A, () => svc.export(A, `admin-${A}`, sink), uuidA);
    expect(manifest.missingFiles).toEqual([expect.objectContaining({ objectKey: `docs/${A}/k1`, reason: 'NoSuchKey' })]);
    expect([...sink.files.keys()].some((p) => p.startsWith('archivos/'))).toBe(false);
  });

  it('sin archivos: solo datos', async () => {
    const sink = new MemorySink();
    const svc = new TenantExportService(app, fakeStorage(objects), signer);
    const manifest = await runWithTenant(A, () => svc.export(A, `admin-${A}`, sink, { files: false }), uuidA);
    expect(manifest.includesFiles).toBe(false);
    expect([...sink.files.keys()].some((p) => p.startsWith('archivos/'))).toBe(false);
  });
});
