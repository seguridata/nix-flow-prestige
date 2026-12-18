import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureCaChain, issueLeaf, loadCaChain, type CaChain } from '../pki/ca';
import { buildOcspRequest, parseOcspResponse } from './ocsp';
import { buildOcspResponse, normalizeSerial, type CertStatusRecord, type OcspResponderKey } from './ocsp-responder';

describe('servicio OCSP de la CA interna', () => {
  let dir: string;
  let otherDir: string;
  let ca: CaChain;
  let key: OcspResponderKey;
  let other: CaChain;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ocsp-ca-'));
    otherDir = mkdtempSync(join(tmpdir(), 'ocsp-otra-'));
    ensureCaChain(dir);
    ensureCaChain(otherDir);
    ca = loadCaChain(dir);
    other = loadCaChain(otherDir);
    key = { issuerCertPem: ca.intermediateCertPem, issuerKeyPem: readFileSync(join(dir, 'intermediate.key.pem'), 'utf8') };
  }, 120_000);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(otherDir, { recursive: true, force: true });
  });

  const issued = (cn: string, from: CaChain = ca) => new X509Certificate(issueLeaf(from, { signerId: cn, commonName: cn }).certPem);
  const issuerCert = () => new X509Certificate(ca.intermediateCertPem);
  const answer = (leaf: X509Certificate, rec: CertStatusRecord, issuer = issuerCert()) =>
    buildOcspResponse(buildOcspRequest(leaf, issuer).der, [key], async (serial) => {
      expect(serial).toBe(normalizeSerial(leaf.serialNumber));
      return rec;
    });

  it('emitido y vigente: «good», firmado por la AC emisora', async () => {
    const leaf = issued('Ana');
    const r = parseOcspResponse(await answer(leaf, { status: 'good' }), leaf, issuerCert());
    expect(r.status).toBe('good');
    expect(r.signatureVerified).toBe(true);
    expect(Date.parse(r.nextUpdate!) - Date.parse(r.thisUpdate)).toBe(3600_000);
  });

  it('revocado: «revoked» con su fecha', async () => {
    const leaf = issued('Beto');
    const at = new Date('2026-12-18T10:00:00Z');
    const r = parseOcspResponse(await answer(leaf, { status: 'revoked', revokedAt: at, reason: 1 }), leaf, issuerCert());
    expect(r.status).toBe('revoked');
    expect(r.revokedAt).toBe(at.toISOString());
    expect(r.signatureVerified).toBe(true);
  });

  it('fuera del registro: «unknown», nunca «good»', async () => {
    const leaf = issued('Caro');
    const r = parseOcspResponse(await answer(leaf, { status: 'unknown' }), leaf, issuerCert());
    expect(r.status).toBe('unknown');
  });

  it('un certificado de otra AC sale «unknown» sin consultar el registro', async () => {
    const leaf = issued('Dani', other);
    const req = buildOcspRequest(leaf, new X509Certificate(other.intermediateCertPem)).der;
    let asked = false;
    const res = await buildOcspResponse(req, [key], async () => {
      asked = true;
      return { status: 'good' };
    });
    expect(asked).toBe(false);
    expect(parseOcspResponse(res, leaf, new X509Certificate(other.intermediateCertPem)).status).toBe('unknown');
  });

  it('una petición ilegible da malformedRequest', async () => {
    const res = await buildOcspResponse(Buffer.from('no es DER'), [key], async () => ({ status: 'good' }));
    expect(res.equals(Buffer.from([0x30, 0x03, 0x0a, 0x01, 0x01]))).toBe(true);
  });

  it('OpenSSL acepta la respuesta (petición con CertID SHA-256 y nonce hecha por OpenSSL)', async () => {
    const leaf = issued('Elena');
    const work = mkdtempSync(join(tmpdir(), 'ocsp-ossl-'));
    try {
      const p = (f: string) => join(work, f);
      writeFileSync(p('leaf.pem'), leaf.toString());
      writeFileSync(p('int.pem'), ca.intermediateCertPem);
      writeFileSync(p('root.pem'), ca.rootCertPem);
      execFileSync('openssl', ['ocsp', '-issuer', p('int.pem'), '-sha256', '-cert', p('leaf.pem'), '-reqout', p('req.der')], { stdio: 'pipe' });
      const res = await buildOcspResponse(readFileSync(p('req.der')), [key], async () => ({ status: 'good' }));
      writeFileSync(p('res.der'), res);
      // Con -reqin, OpenSSL comprueba que la respuesta repita el nonce de ESA petición y verifica la firma hasta la raíz.
      const run = execFileSync(
        'openssl',
        ['ocsp', '-reqin', p('req.der'), '-respin', p('res.der'), '-CAfile', p('root.pem'), '-verify_other', p('int.pem'), '-resp_text'],
        { stdio: 'pipe' },
      );
      const out = run.toString();
      expect(out).toContain('Cert Status: good');
      expect(out).toContain('Hash Algorithm: sha256');
    } catch (e) {
      throw new Error(String((e as { stderr?: Buffer }).stderr ?? e));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
