/**
 * AC y servicio OCSP propios y efímeros para pruebas: `openssl ca` emite y revoca, `openssl ocsp` responde. Así las
 * pruebas de revocación no dependen de ningún OCSP público.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const cnf = (base: string) => `[ ca ]
default_ca = ca_default
[ ca_default ]
dir = .
database = ./index.txt
new_certs_dir = ./certs
serial = ./serial
default_md = sha256
policy = policy_any
default_days = 2
unique_subject = no
copy_extensions = none
[ policy_any ]
commonName = supplied
[ req ]
distinguished_name = dn
prompt = no
[ dn ]
CN = AC de pruebas OCSP Prestige
[ ca_ext ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[ leaf_ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,nonRepudiation
authorityInfoAccess = OCSP;URI:${base}/ocsp,caIssuers;URI:${base}/ca.der
[ leaf_no_aia ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
[ ocsp_ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,OCSPSigning
`;

export interface LocalOcsp {
  caPem: string;
  /** Emite un certificado de firmante; `revoked` lo revoca enseguida; `aia: false` lo emite sin AIA. */
  issue: (cn: string, opts?: { revoked?: boolean; aia?: boolean }) => string;
  close: () => Promise<void>;
}

export async function startLocalOcsp(): Promise<LocalOcsp> {
  const dir = mkdtempSync(join(tmpdir(), 'prestige-ocsp-'));
  let base = '';
  let n = 0;
  const server: Server = createServer((req, res) => {
    if (req.url === '/ca.der') {
      res.writeHead(200, { 'content-type': 'application/pkix-cert' });
      res.end(execFileSync('openssl', ['x509', '-in', 'ca.crt', '-outform', 'DER'], { cwd: dir }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const k = ++n;
      writeFileSync(join(dir, `q${k}.der`), Buffer.concat(chunks));
      execFileAsync(
        'openssl',
        ['ocsp', '-index', 'index.txt', '-CA', 'ca.crt', '-rsigner', 'ocsp.crt', '-rkey', 'ocsp.key', '-reqin', `q${k}.der`, '-respout', `r${k}.der`, '-ndays', '1'],
        { cwd: dir },
      )
        .then(() => {
          res.writeHead(200, { 'content-type': 'application/ocsp-response' });
          res.end(readFileSync(join(dir, `r${k}.der`)));
        })
        .catch((err: Error) => {
          res.writeHead(500);
          res.end(err.message);
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  writeFileSync(join(dir, 'ca.cnf'), cnf(base));
  writeFileSync(join(dir, 'index.txt'), '');
  writeFileSync(join(dir, 'serial'), '1000\n');
  execFileSync('mkdir', ['-p', join(dir, 'certs')]);
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-config', 'ca.cnf', '-extensions', 'ca_ext']);
  const sign = (name: string, cn: string, ext: string) => {
    run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${cn}`]);
    run(['ca', '-batch', '-config', 'ca.cnf', '-cert', 'ca.crt', '-keyfile', 'ca.key', '-in', `${name}.csr`, '-out', `${name}.crt`, '-extensions', ext, '-notext']);
    return readFileSync(join(dir, `${name}.crt`), 'utf8');
  };
  sign('ocsp', 'Responder OCSP de pruebas', 'ocsp_ext');

  let leaves = 0;
  return {
    caPem: readFileSync(join(dir, 'ca.crt'), 'utf8'),
    issue: (cn, opts = {}) => {
      const name = `leaf${++leaves}`;
      const pem = sign(name, cn, opts.aia === false ? 'leaf_no_aia' : 'leaf_ext');
      if (opts.revoked) run(['ca', '-config', 'ca.cnf', '-cert', 'ca.crt', '-keyfile', 'ca.key', '-revoke', `${name}.crt`]);
      return pem;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}
