#!/usr/bin/env node
/**
 * Descifra una firma manuscrita dinámica (sobre `prestige-dynsig/v1`) con la llave PRIVADA de custodia.
 *
 * Se corre FUERA DE LÍNEA, en el equipo donde SeguriData guarda la llave privada (nunca en el servidor de
 * Prestige). Ver MasterPlan/FIRMA-DINAMICA.md.
 *
 *   1) Sacar el adjunto del PDF firmado:   pdfdetach -list documento.pdf
 *                                          pdfdetach -save 1 -o firma.dynsig.json documento.pdf
 *      (pdfdetach viene en poppler-utils; con qpdf: qpdf --list-attachments / --show-attachment=<nombre>)
 *   2) Descifrar:  node scripts/dynsig-decrypt.mjs firma.dynsig.json dynsig-escrow.key.pem > trazo.json
 *
 * Si la llave está cifrada con frase, se pide por la variable DYNSIG_KEY_PASSPHRASE (no por argumento, para
 * que no quede en el historial del shell).
 */
import { createDecipheriv, createHash, createPrivateKey, createPublicKey, constants, privateDecrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [, , envelopePath, keyPath] = process.argv;
if (!envelopePath || !keyPath) {
  console.error('Uso: node scripts/dynsig-decrypt.mjs <firma.dynsig.json> <llave-privada.pem>');
  process.exit(2);
}

const env = JSON.parse(readFileSync(envelopePath, 'utf8'));
if (env.v !== 1 || env.format !== 'prestige-dynsig/v1' || env.alg !== 'RSA-OAEP-256+A256GCM') {
  console.error(`Sobre no reconocido: v=${env.v} format=${env.format} alg=${env.alg}`);
  process.exit(1);
}

const key = createPrivateKey({ key: readFileSync(keyPath), passphrase: process.env.DYNSIG_KEY_PASSPHRASE || undefined });
const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
const kid = createHash('sha256').update(spki).digest('hex');
if (kid !== env.kid) {
  console.error(`La llave no corresponde al sobre: kid del sobre ${env.kid}, kid de la llave ${kid}`);
  process.exit(1);
}

const dek = privateDecrypt(
  { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
  Buffer.from(env.wrappedKey, 'base64'),
);
const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(env.iv, 'base64'));
decipher.setAAD(Buffer.from(env.aad ?? '', 'utf8'));
decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
const plain = Buffer.concat([decipher.update(Buffer.from(env.ciphertext, 'base64')), decipher.final()]);
dek.fill(0);

console.error(`OK. aad=${env.aad} sha256(texto en claro)=${createHash('sha256').update(plain).digest('hex')}`);
console.error('Compara ese sha256 con "plainSha256" de la ceremonia en evidence.json del expediente.');
process.stdout.write(`${JSON.stringify(JSON.parse(plain.toString('utf8')), null, 2)}\n`);
