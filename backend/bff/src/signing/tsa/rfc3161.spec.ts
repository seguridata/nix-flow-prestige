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
import { X509Certificate } from 'node:crypto';
import { afterEach } from 'vitest';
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
[ ca_ext ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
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

interface LocalTsa {
  url: string;
  /** PEM de la raíz que emitió el certificado de la TSA. */
  rootPem: string;
  close: () => Promise<void>;
}

/**
 * TSA RFC 3161 local: recibe un TimeStampReq por HTTP y responde con `openssl ts -reply`. Su certificado lo emite una
 * raíz propia y efímera (como una TSA real de un PSC); `basicAuth` exige ese `usuario:contraseña`.
 */
async function startLocalTsa(opts: { basicAuth?: string } = {}): Promise<LocalTsa> {
  const dir = mkdtempSync(join(tmpdir(), 'prestige-tsa-'));
  writeFileSync(join(dir, 'tsa.cnf'), TSA_CNF);
  writeFileSync(join(dir, 'serial'), '01\n');
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.crt', '-days', '2',
    '-subj', '/CN=Raiz de pruebas Prestige', '-config', 'tsa.cnf', '-extensions', 'ca_ext']);
  run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'tsa.key', '-out', 'tsa.csr', '-config', 'tsa.cnf']);
  run(['x509', '-req', '-in', 'tsa.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'tsa.crt',
    '-days', '2', '-extfile', 'tsa.cnf', '-extensions', 'tsa_ext']);
  // El token lleva la hoja y la raíz (como una TSA que publica su cadena).
  writeFileSync(join(dir, 'chain.pem'), readFileSync(join(dir, 'root.crt')));
  writeFileSync(join(dir, 'tsa.cnf'), TSA_CNF.replace('ess_cert_id_chain = no', 'ess_cert_id_chain = no\ncerts = ./chain.pem'));
  const rootPem = readFileSync(join(dir, 'root.crt'), 'utf8');

  let seq = 0;
  const server: Server = createServer((req, res) => {
    if (opts.basicAuth && req.headers.authorization !== `Basic ${Buffer.from(opts.basicAuth).toString('base64')}`) {
      res.writeHead(401);
      res.end();
      return;
    }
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
    rootPem,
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
let local: LocalTsa | undefined;

beforeAll(async () => {
  if (!TSA) {
    local = await startLocalTsa();
    TSA = local.url;
    closeTsa = local.close;
  }
});

afterAll(async () => {
  await closeTsa?.();
});

const TSA_ENV = ['TSA_URL', 'TSA_USERNAME', 'TSA_PASSWORD', 'TSA_POLICY_OID', 'TSA_TRUST_PEM_FILE'] as const;
afterEach(() => {
  for (const k of TSA_ENV) delete process.env[k];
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

describe.skipIf(Boolean(process.env.TSA_TEST_URL?.trim()))('RFC 3161 — TSA propia (autenticación, política, nonce y confianza)', () => {
  const hashOf = (label: string) => createHash('sha256').update(`${label}-${Date.now()}`).digest();
  const pemFile = (pem: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'prestige-tsa-trust-'));
    const file = join(dir, 'trust.pem');
    writeFileSync(file, pem);
    return file;
  };

  it('con la raíz de la TSA en TSA_TRUST_PEM_FILE el sello queda con cadena de confianza', async () => {
    process.env.TSA_URL = TSA;
    process.env.TSA_TRUST_PEM_FILE = pemFile(local!.rootPem);
    const hash = hashOf('confianza');
    const result = await requestTimestamp(hash);
    expect(result?.info.nonce).toMatch(/^[0-9a-f]+$/);
    const check = verifyTimestampToken(result!.token, hash);
    expect(check).toMatchObject({ valid: true, signatureVerified: true, trustedChain: true });
    // Sin lista de confianza la firma sigue siendo válida, pero no se sabe de quién es.
    expect(verifyTimestampToken(result!.token, hash, []).trustedChain).toBe(false);
  }, 20_000);

  it('rechaza un sello cuya TSA no encadena a la raíz configurada', async () => {
    const other = await startLocalTsa();
    try {
      process.env.TSA_URL = other.url;
      process.env.TSA_TRUST_PEM_FILE = pemFile(local!.rootPem);
      await expect(requestTimestamp(hashOf('ajena'))).rejects.toThrow(/no encadena/);
      const result = await (async () => {
        delete process.env.TSA_TRUST_PEM_FILE;
        return requestTimestamp(hashOf('ajena-2'));
      })();
      expect(verifyTimestampToken(result!.token, result!.info.hashedMessage, [new X509Certificate(local!.rootPem)]).trustedChain).toBe(false);
    } finally {
      await other.close();
    }
  }, 30_000);

  it('manda autenticación básica cuando la TSA la exige', async () => {
    const guarded = await startLocalTsa({ basicAuth: 'prestige:clave-de-prueba' });
    try {
      process.env.TSA_URL = guarded.url;
      await expect(requestTimestamp(hashOf('sin-auth'))).rejects.toThrow(/401/);
      process.env.TSA_USERNAME = 'prestige';
      process.env.TSA_PASSWORD = 'clave-de-prueba';
      await expect(requestTimestamp(hashOf('con-auth'))).resolves.toMatchObject({ tsaUrl: guarded.url });
    } finally {
      await guarded.close();
    }
  }, 30_000);

  it('pide la política configurada y rechaza un sello con otra', async () => {
    process.env.TSA_URL = TSA;
    process.env.TSA_POLICY_OID = '1.3.6.1.4.1.99999.1';
    await expect(requestTimestamp(hashOf('politica'))).resolves.toMatchObject({ info: { policy: '1.3.6.1.4.1.99999.1' } });
    // La TSA de pruebas solo conoce su política: openssl rechaza otra (PKIStatus 2) y la petición falla.
    process.env.TSA_POLICY_OID = '1.3.6.1.4.1.99999.7';
    await expect(requestTimestamp(hashOf('politica-ajena'))).rejects.toThrow();
  }, 20_000);
});
