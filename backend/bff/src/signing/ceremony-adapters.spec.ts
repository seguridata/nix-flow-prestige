import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import forge from 'node-forge';
import { extractSignature } from '@signpdf/utils';
import { DigitalSignerAdapter } from './digital.adapter';
import { PdfStampService } from './pdf-stamp.service';
import { SoftwareKeyCustodian } from './pki/software-key-custodian';
import { SshSignerAdapter } from './ssh.adapter';
import { OneTimeCertSignerAdapter } from './one-time-cert.adapter';
import type { SignCommand } from './signer-adapter';
import { fingerprintOf, parsePublicKeyLine } from '../ceremony/ssh/sshsig';

/** Mismos datos con los que se generaron las firmas reales de OpenSSH del fixture. */
const fixtures = JSON.parse(readFileSync(join(__dirname, '../ceremony/ssh/sshsig.fixtures.json'), 'utf8')) as {
  keys: Record<string, { publicKey: string; signature: string }>;
};
const SSH_CMD: SignCommand = {
  method: 'SSH',
  signerId: 'ana@seguridata.com',
  documentId: 'doc-1',
  tenantId: 't1',
  signatureRequestId: '00000000-0000-4000-8000-000000000001',
  documentHash: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
};

async function minimalPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText('Contrato — certificado de un solo uso', { x: 60, y: 700, size: 14 });
  return Buffer.from(await pdf.save());
}

describe('SshSignerAdapter', () => {
  const ed = fixtures.keys.ed25519;
  const fp = fingerprintOf(parsePublicKeyLine(ed.publicKey).blob);

  it('usuario interno con la llave registrada: firma y deja la prueba SSHSIG para el manifiesto', async () => {
    const keys = { isRegistered: vi.fn(async (_t: string, _u: string, f: string) => f === fp) };
    const res = await new SshSignerAdapter(keys as never).sign({ ...SSH_CMD, sshSignature: ed.signature });
    expect(keys.isRegistered).toHaveBeenCalledWith('t1', 'ana@seguridata.com', fp);
    expect(res.provider).toBe(`ssh:${fp}`);
    expect(res.signatureHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.proofs?.[0]).toMatchObject({ kind: 'SSH_SIGNATURE', data: { fingerprint: fp, keyRegistered: true, namespace: 'prestige-firma@seguridata' } });
  });

  it('usuario interno con una llave NO registrada → 403', async () => {
    const keys = { isRegistered: vi.fn(async () => false) };
    await expect(new SshSignerAdapter(keys as never).sign({ ...SSH_CMD, sshSignature: ed.signature })).rejects.toMatchObject({ status: 403 });
  });

  it('firmante externo por enlace: acepta la llave que trae la firma y lo deja asentado', async () => {
    const keys = { isRegistered: vi.fn(async () => false) };
    const res = await new SshSignerAdapter(keys as never).sign({ ...SSH_CMD, channel: 'link', sshSignature: ed.signature });
    expect(res.proofs?.[0].data).toMatchObject({ keyRegistered: false });
  });

  it('una firma sobre otro documento (otro hash) no pasa', async () => {
    const keys = { isRegistered: vi.fn(async () => true) };
    await expect(
      new SshSignerAdapter(keys as never).sign({ ...SSH_CMD, documentHash: 'a'.repeat(64), sshSignature: ed.signature }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('sin firma → 400', async () => {
    await expect(new SshSignerAdapter({ isRegistered: vi.fn() } as never).sign(SSH_CMD)).rejects.toMatchObject({ status: 400 });
  });
});

describe('OneTimeCertSignerAdapter — certificado efímero de la CA propia', () => {
  let adapter: OneTimeCertSignerAdapter;
  const prevCa = process.env.ONE_TIME_CERT_CA_DIR;

  beforeAll(() => {
    const pkiDir = mkdtempSync(join(tmpdir(), 'prestige-otc-'));
    process.env.PKI_DIR = pkiDir;
    process.env.PKI_PASSPHRASE = 'test-pass';
    process.env.ONE_TIME_CERT_CA_DIR = join(pkiDir, 'ca');
    adapter = new OneTimeCertSignerAdapter(new DigitalSignerAdapter(new SoftwareKeyCustodian(), new PdfStampService()));
  });
  afterAll(() => {
    if (prevCa === undefined) delete process.env.ONE_TIME_CERT_CA_DIR;
    else process.env.ONE_TIME_CERT_CA_DIR = prevCa;
  });

  const cmd = async (verifiedBy?: string[]): Promise<SignCommand> => ({
    method: 'CERTIFICADO_UNICO',
    signerId: 'ana@seguridata.mx',
    signerName: 'Ana Prueba',
    documentId: 'doc-1',
    tenantId: 't1',
    signatureRequestId: 'sr-1',
    documentHash: 'abc',
    pdfBytes: await minimalPdf(),
    verifiedBy,
  });

  it('sin validar al firmante en el paso no emite nada (409)', async () => {
    await expect(adapter.sign(await cmd())).rejects.toMatchObject({ status: 409 });
    await expect(adapter.sign(await cmd([]))).rejects.toMatchObject({ status: 409 });
  });

  it('tras OTP emite un certificado de minutos, firma PAdES con él y no guarda la llave', async () => {
    const res = await adapter.sign(await cmd(['OTP:EMAIL']));
    const text = res.signedPdf!.toString('latin1');
    expect(text).toContain('/ByteRange');
    expect(text).toContain('/ETSI.CAdES.detached');
    const proof = res.proofs?.[0];
    expect(proof).toMatchObject({ kind: 'ONE_TIME_CERTIFICATE', data: { privateKeyStored: false, validatedWith: ['OTP:EMAIL'] } });

    const cert = forge.pki.certificateFromPem((proof!.data as { certificatePem: string }).certificatePem);
    const lifetime = cert.validity.notAfter.getTime() - cert.validity.notBefore.getTime();
    expect(lifetime).toBeLessThanOrEqual(11 * 60_000);
    expect(cert.subject.getField('OU')?.value).toBe('Prestige Certificado de un solo uso');

    // El PKCS#7 embebido lleva ESE certificado (no uno persistente del firmante).
    const { signature } = extractSignature(res.signedPdf!);
    const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(signature, 'binary').toString('binary'))));
    const serials = (p7 as unknown as { certificates: forge.pki.Certificate[] }).certificates.map((c) => c.serialNumber);
    expect(serials).toContain(cert.serialNumber);

    // Dos firmas = dos certificados distintos.
    const again = await adapter.sign(await cmd(['PASSKEY']));
    expect(again.certificate?.serialNumber).not.toBe(res.certificate?.serialNumber);
  });
});
