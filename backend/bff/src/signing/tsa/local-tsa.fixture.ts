/**
 * TSA RFC 3161 propia y efímera para pruebas: `openssl ts -reply` con un certificado de sellado recién generado.
 * Así las pruebas de sello de tiempo no dependen de ninguna TSA pública (freetsa u otra).
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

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
# Política con forma de constancia NOM-151 (árbol 2.16.484) para las pruebas del servicio de constancias.
other_policies = 2.16.484.101.10.316.2.1
digests = sha256
accuracy = secs:1
ordering = no
tsa_name = no
ess_cert_id_chain = no
ess_cert_id_alg = sha256
crypto_device = builtin
`;

/** TSA RFC 3161 local: recibe un TimeStampReq por HTTP y responde con `openssl ts -reply`. */
export async function startLocalTsa(): Promise<{ url: string; close: () => Promise<void> }> {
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
