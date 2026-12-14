import { createHash } from 'node:crypto';
import forge from 'node-forge';
import { parseTimestampToken, verifyTimestampToken } from '../tsa/rfc3161';
import type { SignProof } from '../signer-adapter';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest();

/** Política de las constancias NOM-151 de SeguriData (árbol de OIDs de México, 2.16.484). */
const NOM151_POLICY_PREFIX = '2.16.484.';

/** `TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken ContentInfo }`: devuelve el token (DER). */
function tokenOf(response: Buffer): Buffer {
  const { asn1 } = forge;
  const root = asn1.fromDer(forge.util.createBuffer(response.toString('binary')));
  const parts = root.value as forge.asn1.Asn1[];
  const status = ((parts[0]?.value as forge.asn1.Asn1[])?.[0]?.value as string) ?? '';
  // PKIStatus 0 (granted) o 1 (grantedWithMods).
  if (!parts[1] || !['\u0000', '\u0001'].includes(status)) throw new Error('La constancia no fue concedida');
  return Buffer.from(asn1.toDer(parts[1]).getBytes(), 'binary');
}

/**
 * Prueba `NOM151_CONSTANCIA` para el manifiesto a partir de la evidencia `NOM2016` que entrega SeguriSign al cerrar
 * el proceso de firma avanzada. La constancia es un sello RFC 3161 con política NOM-151 sobre el SHA-256 del PDF firmado:
 * solo se acepta si sella EXACTAMENTE ese PDF y su firma CMS verifica; si no, se devuelve el motivo y no se guarda.
 */
export function nom151Proof(
  response: Buffer,
  signedPdfSha256: Buffer,
  processId: string,
): { proof: SignProof } | { rejected: string } {
  let token: Buffer;
  try {
    token = tokenOf(response);
  } catch (error) {
    return { rejected: (error as Error).message || 'La constancia no es un TimeStampResp válido' };
  }
  const pdfHash = signedPdfSha256;
  const check = verifyTimestampToken(token, pdfHash);
  if (!check.valid) return { rejected: check.reason ?? 'La constancia no verifica' };

  const info = parseTimestampToken(token);
  if (!info.policy.startsWith(NOM151_POLICY_PREFIX)) return { rejected: `Política inesperada en la constancia (${info.policy})` };

  return {
    proof: {
      kind: 'NOM151_CONSTANCIA',
      sha256: sha256(response).toString('hex'),
      data: {
        provider: 'seguridata-segurisign',
        format: 'NOM-151-SCFI-2016 · RFC 3161 TimeStampResp (DER, base64)',
        multilateralProcessId: processId,
        policy: info.policy,
        serialNumber: info.serialNumber,
        genTime: check.genTime,
        sealedSha256: pdfHash.toString('hex'),
        sealedObject: 'PDF firmado entregado por el servicio de firma avanzada',
        signatureVerified: check.signatureVerified === true,
        constancia: response.toString('base64'),
      },
    },
  };
}
