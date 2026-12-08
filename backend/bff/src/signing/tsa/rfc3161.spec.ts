import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import forge from 'node-forge';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestTimestamp, verifyTimestampToken } from './rfc3161';

/**
 * Sello de tiempo RFC 3161 real, sin mocks: valida el flujo ASN.1 y la firma
 * CMS completos. Por defecto levanta una TSA propia y efímera en localhost
 * (`openssl ts -reply` con un certificado de sellado recién generado), así el
 * CI no depende de ninguna TSA pública. Para probar contra una TSA externa,
 * define `TSA_TEST_URL` (p. ej. la de SeguriData o https://freetsa.org/tsr).
 */
const execFileAsync = promisify(execFile);

const TSA_CNF = `[ req ]
distinguished_name = dn
prompt = no
[ dn ]
CN = Prestige TSA de pruebas
[ tsa_ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping
subjectKeyIdentifier = hash
[ tsa ]
default_tsa = tsa_config
[ tsa_config ]
dir = .
serial = ./serial
signer_cert = ./tsa.crt
signer_key = ./tsa.key
signer_digest = sha256
default_policy = 1.3.6.1.4.1.99999.1
digests = sha256
accuracy = secs:1
ordering = no
tsa_name = no
ess_cert_id_chain = no
ess_cert_id_alg = sha256
crypto_device = builtin
`;

/** TSA RFC 3161 local: recibe un TimeStampReq por HTTP y responde con `openssl ts -reply`. */
async function startLocalTsa(): Promise<{ url: string; close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'prestige-tsa-'));
  writeFileSync(join(dir, 'tsa.cnf'), TSA_CNF);
  writeFileSync(join(dir, 'serial'), '01\n');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'tsa.key', '-out', 'tsa.crt',
      '-days', '2', '-config', 'tsa.cnf', '-extensions', 'tsa_ext'],
    { cwd: dir, stdio: 'ignore' },
  );

  let seq = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const n = ++seq;
      const q = join(dir, `q${n}.tsq`);
      const r = join(dir, `r${n}.tsr`);
      writeFileSync(q, Buffer.concat(chunks));
      execFileAsync('openssl', ['ts', '-reply', '-config', 'tsa.cnf', '-queryfile', q, '-out', r], { cwd: dir })
        .then(() => {
          res.writeHead(200, { 'content-type': 'application/timestamp-reply' });
          res.end(readFileSync(r));
        })
        .catch((err: Error) => {
          res.writeHead(500);
          res.end(err.message);
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/tsr`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

let TSA = process.env.TSA_TEST_URL?.trim() ?? '';
let closeTsa: (() => Promise<void>) | undefined;

beforeAll(async () => {
  if (!TSA) {
    const local = await startLocalTsa();
    TSA = local.url;
    closeTsa = local.close;
  }
});

afterAll(async () => {
  await closeTsa?.();
});

describe('RFC 3161 — sello de tiempo real', () => {
  it('obtiene y verifica un TimeStampToken sobre un hash', async () => {
    process.env.TSA_URL = TSA;
    const hash = createHash('sha256').update('expediente-prestige-' + Date.now()).digest();

    const result = await requestTimestamp(hash);
    if (!result) throw new Error('requestTimestamp devolvió null con TSA_URL definido');

    expect(result.token.length).toBeGreaterThan(500);
    expect(result.info.genTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.info.hashedMessage.equals(hash)).toBe(true);

    const check = verifyTimestampToken(result.token, hash);
    expect(check.valid).toBe(true);
    expect(check.genTime).toBe(result.info.genTime);

    // Un hash distinto debe fallar la verificación.
    const other = createHash('sha256').update('otro').digest();
    expect(verifyTimestampToken(result.token, other).valid).toBe(false);
  }, 20_000);

  it('rechaza un TimeStampToken con la firma CMS falsificada (hashedMessage correcto, firma inválida)', async () => {
    process.env.TSA_URL = TSA;
    const hash = createHash('sha256').update('expediente-forjado-' + Date.now()).digest();

    const result = await requestTimestamp(hash);
    if (!result) throw new Error('requestTimestamp devolvió null con TSA_URL definido');

    // El token real, sin tocar, debe ser válido — confirma que el ataque de
    // abajo realmente corrompe algo y no es un falso negativo por accidente.
    expect(verifyTimestampToken(result.token, hash).valid).toBe(true);

    // Ataque: se toma el TimeStampToken CMS real (con el hashedMessage
    // correcto) y se corrompe únicamente el último byte de la firma
    // (SignerInfo.encryptedDigest). El hash sellado sigue coincidiendo con
    // el esperado — solo la verificación criptográfica de la firma puede
    // detectar la falsificación.
    const { asn1 } = forge;
    const root = asn1.fromDer(result.token.toString('binary'));
    const sd = (root.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[];
    const sdValue = sd[0].value as forge.asn1.Asn1[];
    const signerInfosSet = sdValue[sdValue.length - 1];
    const signerInfo = (signerInfosSet.value as forge.asn1.Asn1[])[0];
    const sigNode = (signerInfo.value as forge.asn1.Asn1[]).find(
      (f) => f.tagClass === asn1.Class.UNIVERSAL && f.type === asn1.Type.OCTETSTRING,
    );
    if (!sigNode) throw new Error('No se encontró el nodo de firma (encryptedDigest) en el SignerInfo');
    const sigBytes = sigNode.value as string;
    const lastByte = sigBytes.charCodeAt(sigBytes.length - 1);
    sigNode.value = sigBytes.slice(0, -1) + String.fromCharCode(lastByte ^ 0xff);

    const forgedToken = Buffer.from(asn1.toDer(root).getBytes(), 'binary');

    const check = verifyTimestampToken(forgedToken, hash);
    expect(check.valid).toBe(false);
    expect(check.signatureVerified).toBe(false);
  }, 20_000);
});
