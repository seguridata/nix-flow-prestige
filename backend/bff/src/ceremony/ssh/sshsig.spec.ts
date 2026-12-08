import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SSHSIG_NAMESPACE, SshSigError, parsePublicKeyLine, sshSigningMessage, verifySshSignature } from './sshsig';

/**
 * Las firmas de `sshsig.fixtures.json` se produjeron con OpenSSH 9.6 real (`ssh-keygen -Y sign -n
 * prestige-firma@seguridata`) sobre `message`; las llaves privadas no se versionan. Así la prueba compara contra
 * la herramienta de verdad, no contra un codificador propio.
 */
const FINGERPRINTS: Record<string, string> = {
  ed25519: 'SHA256:w191CyD5YOxBWbw0v4oXJarbeMdHcCIV93nqq5ClzhY',
  rsab3072: 'SHA256:T9mdUm54CzoZA0IJYr2V/gDvwHF4xtZwj6p1W1ivXB4',
  ecdsab256: 'SHA256:+vsKGYZFX/fJU4p591RlQfAMAswwLHcGuKPoHL16Gbc',
  ecdsab384: 'SHA256:vt5O0/PEEXn4y7Twm4EdHqkw8w5xtNH1RIhIStcSr1A',
};

const fixtures = JSON.parse(readFileSync(join(__dirname, 'sshsig.fixtures.json'), 'utf8')) as {
  message: string;
  keys: Record<'ed25519' | 'rsab3072' | 'ecdsab256' | 'ecdsab384', { publicKey: string; signature: string }>;
};

describe('SSHSIG (firmas de ssh-keygen -Y sign)', () => {
  const message = Buffer.from(fixtures.message, 'utf8');

  it.each(Object.keys(fixtures.keys))('verifica la firma real de OpenSSH con llave %s', (name) => {
    const { publicKey, signature } = fixtures.keys[name as keyof typeof fixtures.keys];
    const check = verifySshSignature(signature, message);
    expect(check.namespace).toBe(SSHSIG_NAMESPACE);
    expect(check.publicKey.fingerprint).toBe(FINGERPRINTS[name]);
    expect(parsePublicKeyLine(publicKey).fingerprint).toBe(FINGERPRINTS[name]);
  });

  it('rechaza el mensaje alterado (otro hash de documento)', () => {
    const tampered = Buffer.from(fixtures.message.replace('9f86d0', '0f86d0'), 'utf8');
    expect(() => verifySshSignature(fixtures.keys.ed25519.signature, tampered)).toThrow(SshSigError);
  });

  it('rechaza un namespace distinto (una firma hecha para git no sirve)', () => {
    expect(() => verifySshSignature(fixtures.keys.ed25519.signature, message, 'git')).toThrow(/namespace/);
  });

  it('rechaza armadura corrupta y llaves de tipo no admitido', () => {
    expect(() => verifySshSignature('hola', message)).toThrow(SshSigError);
    expect(() => parsePublicKeyLine('ssh-dss AAAAB3NzaC1kc3MAAACBAP')).toThrow(SshSigError);
  });

  it('arma el mensaje con solicitud, firmante y hash, terminado en salto de línea', () => {
    const text = sshSigningMessage({
      signatureRequestId: '00000000-0000-4000-8000-000000000001',
      signerId: 'ana@seguridata.com',
      documentHash: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    });
    expect(text).toBe(fixtures.message);
  });
});
