import { randomBytes } from 'node:crypto';
import forge from 'node-forge';
import { nom151Proof } from '../multilateral/nom151';
import type { SignProof } from '../signer-adapter';

/**
 * Constancia de conservación NOM-151-SCFI-2016 emitida por el servicio de SeguriData (PSC) para CUALQUIER solicitud,
 * no solo la firma avanzada (que ya trae la suya de SeguriSign al cerrar el proceso).
 *
 * La constancia que entrega SeguriData es un `TimeStampResp` RFC 3161 con política del árbol de OIDs de México
 * (2.16.484.…) sobre el SHA-256 del documento. Por eso el cliente habla RFC 3161 y la prueba resultante es la misma
 * `NOM151_CONSTANCIA` que ya verifica el manifiesto y que va como `.tsr` en el paquete de evidencia.
 *
 * Está APAGADA mientras no exista `NOM151_URL`. Configuración (ver deploy/server/.env.server.example):
 *  - `NOM151_URL`: endpoint RFC 3161 del servicio de constancias (HTTP POST application/timestamp-query).
 *  - `NOM151_USERNAME` / `NOM151_PASSWORD`: autenticación básica, si el servicio la pide.
 *  - `NOM151_POLICY_OID`: política que se pide (reqPolicy) y que la constancia debe traer. Si no se da, se acepta
 *    cualquier política 2.16.484.… (la verificación del manifiesto exige ese prefijo de todos modos).
 *  - `NOM151_TIMEOUT_MS`: tiempo máximo de la petición (def. 15000).
 */

export interface Nom151Config {
  url: string;
  username?: string;
  password?: string;
  policyOid?: string;
  timeoutMs: number;
}

export function nom151ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): Nom151Config | null {
  const url = env.NOM151_URL?.trim();
  if (!url) return null;
  const opt = (v?: string) => v?.trim() || undefined;
  const timeout = Number(env.NOM151_TIMEOUT_MS ?? 15_000);
  return {
    url,
    username: opt(env.NOM151_USERNAME),
    password: env.NOM151_PASSWORD || undefined,
    policyOid: opt(env.NOM151_POLICY_OID),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 15_000,
  };
}

const OID_SHA256 = '2.16.840.1.101.3.4.2.1';

/** `TimeStampReq` DER: v1, messageImprint SHA-256, reqPolicy (opcional), nonce y certReq. */
export function buildNom151Request(sha256: Buffer, policyOid?: string): { der: Buffer; nonceHex: string } {
  const { asn1 } = forge;
  const U = asn1.Class.UNIVERSAL;
  // Nonce positivo de 64 bits (primer byte < 0x80 para que el INTEGER no sea negativo).
  const nonce = randomBytes(8);
  nonce[0] &= 0x7f;
  if (nonce[0] === 0) nonce[0] = 1;
  const parts: forge.asn1.Asn1[] = [
    asn1.create(U, asn1.Type.INTEGER, false, String.fromCharCode(1)),
    asn1.create(U, asn1.Type.SEQUENCE, true, [
      asn1.create(U, asn1.Type.SEQUENCE, true, [
        asn1.create(U, asn1.Type.OID, false, asn1.oidToDer(OID_SHA256).getBytes()),
        asn1.create(U, asn1.Type.NULL, false, ''),
      ]),
      asn1.create(U, asn1.Type.OCTETSTRING, false, sha256.toString('binary')),
    ]),
  ];
  if (policyOid) parts.push(asn1.create(U, asn1.Type.OID, false, asn1.oidToDer(policyOid).getBytes()));
  parts.push(asn1.create(U, asn1.Type.INTEGER, false, nonce.toString('binary')));
  parts.push(asn1.create(U, asn1.Type.BOOLEAN, false, String.fromCharCode(0xff)));
  const der = Buffer.from(asn1.toDer(asn1.create(U, asn1.Type.SEQUENCE, true, parts)).getBytes(), 'binary');
  return { der, nonceHex: nonce.toString('hex').replace(/^0+/, '') };
}

/** Lee el nonce del TSTInfo del token (para confirmar que la respuesta es de ESTA petición). */
function nonceOf(response: Buffer): string | undefined {
  const { asn1 } = forge;
  try {
    const root = asn1.fromDer(forge.util.createBuffer(response.toString('binary')));
    const token = (root.value as forge.asn1.Asn1[])[1];
    const signedData = ((token.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0].value as forge.asn1.Asn1[];
    const encap = signedData[2].value as forge.asn1.Asn1[];
    const octets = (encap[1].value as forge.asn1.Asn1[])[0];
    const der =
      typeof octets.value === 'string'
        ? octets.value
        : (octets.value as forge.asn1.Asn1[]).map((c) => c.value as string).join('');
    const tst = asn1.fromDer(forge.util.createBuffer(der)).value as forge.asn1.Asn1[];
    // TSTInfo: version, policy, messageImprint, serialNumber, genTime, [accuracy], [ordering], [nonce], …
    for (const node of tst.slice(5)) {
      if (node.tagClass === asn1.Class.UNIVERSAL && node.type === asn1.Type.INTEGER) {
        return forge.util.bytesToHex(node.value as string).replace(/^0+/, '');
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Pide la constancia NOM-151 del documento (`sha256` = huella de la copia presentada) y la valida igual que la de la
 * firma avanzada: concedida, firma CMS correcta, sella EXACTAMENTE esa huella, política 2.16.484.… (o la configurada) y
 * el mismo nonce. Devuelve la prueba lista para guardar, o lanza con el motivo.
 */
export async function requestNom151Constancia(
  sha256: Buffer,
  cfg: Nom151Config,
  fetchImpl: typeof fetch = fetch,
): Promise<SignProof> {
  const { der, nonceHex } = buildNom151Request(sha256, cfg.policyOid);
  const headers: Record<string, string> = { 'content-type': 'application/timestamp-query' };
  if (cfg.username) {
    headers.authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}`;
  }
  const res = await fetchImpl(cfg.url, {
    method: 'POST',
    headers,
    body: new Uint8Array(der),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  if (!res.ok) throw new Error(`El servicio NOM-151 respondió ${res.status}`);
  const response = Buffer.from(await res.arrayBuffer());

  const outcome = nom151Proof(response, sha256, '');
  if ('rejected' in outcome) throw new Error(outcome.rejected);
  const data = outcome.proof.data as Record<string, unknown>;
  if (cfg.policyOid && data.policy !== cfg.policyOid) {
    throw new Error(`La constancia trae la política ${String(data.policy)} y se pidió ${cfg.policyOid}`);
  }
  const got = nonceOf(response);
  if (got !== nonceHex) throw new Error('La constancia no corresponde a esta petición (nonce distinto)');

  delete data.multilateralProcessId;
  return {
    ...outcome.proof,
    data: {
      ...data,
      provider: 'seguridata-nom151',
      sealedObject: 'Copia presentada del documento al completar la solicitud',
      serviceUrl: cfg.url,
    },
  };
}
