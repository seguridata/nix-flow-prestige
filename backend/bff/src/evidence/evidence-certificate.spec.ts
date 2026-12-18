import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocalTsa, type LocalTsa } from '../signing/tsa/local-tsa.fixture';
import { requestTimestamp } from '../signing/tsa/rfc3161';
import { renderEvidenceCertificate, mxTime, type EvidenceCertificateInput } from './evidence-certificate';
import { describeTimestamp } from './timestamp-describe';
import { startLocalOcsp } from '../signing/revocation/local-ocsp.fixture';
import { checkRevocation } from '../signing/revocation/ocsp';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function baseInput(overrides: Partial<EvidenceCertificateInput['manifest']> = {}): EvidenceCertificateInput {
  const manifestJson = JSON.stringify({ body: { manifestId: 'a1b2c3d4e5f60708' }, manifestHash: sha('m') });
  return {
    tenantName: 'SeguriData Privada',
    document: { filename: 'Aviso de Privacidad Integral V4 — agosto 2026.pdf', caseTitle: 'Compras 2027' },
    request: { requestedByName: 'Olga García', createdAt: '2026-12-16T23:46:00.000Z', folio: 'PRS-000156' },
    manifest: {
      manifestId: 'a1b2c3d4e5f60708',
      signatureRequestId: '7f0c2a3e-1111-4c4c-9e9e-0123456789ab',
      documentId: '0b7e2f10-2222-4d4d-8f8f-0123456789ab',
      documentVersion: 1,
      signingOrder: 'SECUENCIAL',
      originalHash: sha('original'),
      presentedHash: sha('presentado'),
      signedHash: sha('signed'),
      packageHash: sha('package'),
      manifestHash: sha('m'),
      manifestSigningKeyId: 'ed25519:prestige-2026',
      manifestSigned: true,
      createdAt: '2026-12-16T23:56:40.000Z',
      chainOfCustody: [
        { action: 'SIGNATURE_APPLIED', actorId: 'olga', at: '2026-12-16T23:56:30.000Z', hashAfter: sha('c1') },
        { action: 'SIGNATURE_APPLIED', actorId: 'dave', at: '2026-12-16T23:58:02.000Z', hashAfter: sha('c2') },
      ],
      consentRecords: [{ signerId: 'olga', acceptedAt: '2026-12-16T23:56:10.000Z', ipHash: sha('ip'), textVersion: 3 }],
      timestamp: { provider: 'sin-tsa', issuedAt: '2026-12-16T23:56:40.000Z', tokenHash: sha('t'), present: false },
      ...overrides,
    },
    signers: [
      {
        signerId: 'olga',
        name: 'Olga García',
        email: 'olga@example.com',
        method: 'AUTOGRAFA',
        signedAt: '2026-12-16T23:56:30.000Z',
        algorithm: 'SHA-256',
        signatureHash: sha('s1'),
      },
      {
        signerId: 'dave',
        name: 'Dave Raygoza',
        email: 'dave@example.com',
        method: 'DIGITAL',
        signedAt: '2026-12-16T23:58:02.000Z',
        algorithm: 'RSA-SHA256',
        provider: 'prestige-ca',
        signatureHash: sha('s2'),
        certificate: { subject: 'CN=Dave Raygoza', issuer: 'CN=Autoridad Certificadora Prestige', serialNumber: '02542b9c00ff', certificatePem: '-----BEGIN' },
      },
    ],
    ceremonies: [
      { kind: 'PASSKEY_SESSION_BOUND', signerId: 'dave', at: '2026-12-16T23:57:50.000Z', sha256: sha('pk'), data: { userVerified: true, credentialId: 'cred-abcdef123456' } },
      { kind: 'ID_SCAN', signerId: 'olga', at: '2026-12-16T23:55:00.000Z', data: { validated: false } },
    ],
    constancias: [],
    events: [
      { at: '2026-12-16T23:46:00.000Z', action: 'REQUEST_CREATED', actorId: 'olga', actorName: 'Olga García', hash: sha('e1'), prevHash: null },
      { at: '2026-12-16T23:56:30.000Z', action: 'SIGNATURE_APPLIED', actorId: 'olga', actorName: 'Olga García', hash: sha('e2'), prevHash: sha('e1') },
      { at: '2026-12-16T23:58:02.000Z', action: 'SIGNATURE_APPLIED', actorId: 'dave', actorName: 'Dave Raygoza', hash: sha('e3'), prevHash: sha('e2') },
    ],
    verification: { url: 'https://prestige.example.com/verificar/Kq3vX9mP2sTa', code: 'Kq3vX9mP2sTa', manifestVerifyPath: '/evidence/a1b2c3d4e5f60708/verify' },
    manifestJson,
    generatedAt: new Date('2026-12-17T08:00:00.000Z'),
  };
}

async function attachedManifest(bytes: Buffer): Promise<string | null> {
  const pdf = await PDFDocument.load(bytes);
  const names = pdf.catalog.lookup(PDFName.of('Names'), PDFDict);
  const embedded = names.lookup(PDFName.of('EmbeddedFiles'), PDFDict);
  const arr = embedded.lookup(PDFName.of('Names'), PDFArray);
  const name = arr.lookup(0) as PDFString | PDFHexString;
  return name.decodeText();
}

describe('certificado de evidencia', () => {
  let tsa: LocalTsa;
  beforeAll(async () => {
    tsa = await startLocalTsa();
  });
  afterAll(async () => {
    await tsa?.close();
  });

  it('genera un PDF de varias páginas con el manifiesto adjunto', async () => {
    const pdfBytes = await renderEvidenceCertificate(baseInput());
    expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
    const pdf = await PDFDocument.load(pdfBytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(3);
    expect(pdf.getTitle()).toContain('Aviso de Privacidad');
    expect(await attachedManifest(pdfBytes)).toBe('manifiesto.json');
    if (process.env.CERT_PREVIEW) writeFileSync(`${process.env.CERT_PREVIEW}/sin-sello.pdf`, pdfBytes);
  });

  it('describe un sello RFC 3161 real (emisor, AC, serie, política) y lo muestra con constancia', async () => {
    const prev = { url: process.env.TSA_URL, nom: process.env.NOM151_URL };
    process.env.TSA_URL = tsa.url;
    try {
      const packageHash = sha('package');
      const sealed = await requestTimestamp(Buffer.from(packageHash, 'hex'));
      expect(sealed).not.toBeNull();
      const detail = describeTimestamp(sealed!.token);
      expect(detail.hashAlgorithm).toBe('SHA-256');
      expect(detail.hashedMessage).toBe(packageHash);
      expect(detail.tsa).toBeTruthy();
      expect(detail.tsaIssuer).toContain('Raiz de pruebas Prestige');
      expect(detail.serialNumber).toMatch(/^[0-9a-f]+$/);

      const input = baseInput({
        timestamp: { provider: tsa.url, issuedAt: sealed!.info.genTime, tokenHash: sha('tok'), present: true, detail },
      });
      input.constancias = [
        { fileName: 'nom151/constancia-1.tsr', sealedSha256: input.manifest.presentedHash, signatureVerified: true, detail },
      ];
      input.signers[1].eventTimestamp = { provider: tsa.url, tokenHash: sha('ev'), issuedAt: sealed!.info.genTime, detail };
      const ocsp = await startLocalOcsp();
      try {
        input.signers[1].revocation = await checkRevocation(ocsp.issue('Dave Raygoza'), [ocsp.caPem]);
        expect(input.signers[1].revocation.method).toBe('OCSP');
      } finally {
        await ocsp.close();
      }
      input.signers[0].revocation = { method: 'NONE', reason: 'El certificado no publica servicio OCSP (sin extensión AIA)' };
      const pdfBytes = await renderEvidenceCertificate(input);
      expect((await PDFDocument.load(pdfBytes)).getPageCount()).toBeGreaterThanOrEqual(3);
      if (process.env.CERT_PREVIEW) writeFileSync(`${process.env.CERT_PREVIEW}/con-sello.pdf`, pdfBytes);
    } finally {
      process.env.TSA_URL = prev.url;
      if (prev.url === undefined) delete process.env.TSA_URL;
    }
  });

  it('aguanta textos largos, sin firmantes ni eventos, y caracteres fuera de la fuente', async () => {
    const input = baseInput();
    input.document.filename = `${'Contrato marco de prestación de servicios '.repeat(6)}😀.pdf`;
    input.signers = [];
    input.events = [];
    input.manifest.chainOfCustody = [];
    await expect(renderEvidenceCertificate(input)).resolves.toBeInstanceOf(Buffer);
  });

  it('muestra la hora de la Ciudad de México', () => {
    expect(mxTime("2026-12-16T23:56:30.000Z")).toContain("17:56:30");
  });
});
