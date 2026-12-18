import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { buildP12, describeCert, ensureCaChain, issueLeaf, loadCaChain } from './pki/ca';
import { IssuedCertificatesService } from './pki/issued-certificates.service';
import { pkiPublicUrls } from './pki/pki-public';
import { DigitalSignerAdapter } from './digital.adapter';
import type { SignCommand, SignResult, SignerAdapter } from './signer-adapter';

/** Validez del certificado de un solo uso. Basta para firmar; caduca solo, sin revocación. */
export const ONE_TIME_CERT_VALIDITY_MS = () => {
  const minutes = Number(process.env.ONE_TIME_CERT_MINUTES);
  return (minutes > 0 && minutes <= 60 ? minutes : 10) * 60_000;
};

const CA_DIR = () => process.env.ONE_TIME_CERT_CA_DIR?.trim() || join(process.env.PKI_DIR ?? join(process.cwd(), 'pki'), 'ca');

/**
 * CERTIFICADO_UNICO — tras validar al firmante en este mismo paso (OTP o passkey; lo exige la solicitud desde su
 * creación), la CA propia emite un certificado X.509 SOLO para esta firma: llave RSA nueva generada en memoria,
 * validez de minutos y OU «Prestige Certificado de un solo uso». Se firma PAdES con él y la llave no se guarda en
 * ningún lado. El certificado (público) queda en la evidencia.
 *
 * Usa la CA emisora de `ONE_TIME_CERT_CA_DIR` (por defecto la CA interna de `PKI_DIR/ca`). Emitir desde la CA de
 * producción de SeguriData con su llave en HSM requiere su interfaz de emisión; no se simula.
 */
@Injectable()
export class OneTimeCertSignerAdapter implements SignerAdapter {
  readonly method = 'CERTIFICADO_UNICO' as const;
  private readonly log = new Logger(OneTimeCertSignerAdapter.name);

  constructor(
    private readonly digital: DigitalSignerAdapter,
    @Optional() private readonly issued?: IssuedCertificatesService,
  ) {}

  capabilities() {
    const dir = CA_DIR();
    const present = existsSync(join(dir, 'intermediate.key.pem')) && existsSync(join(dir, 'intermediate.cert.pem'));
    if (!present && process.env.NODE_ENV === 'production') {
      return { configured: false, reason: `Falta la CA emisora en ${dir} (intermediate.cert.pem + intermediate.key.pem).` };
    }
    return { configured: true, reason: 'Certificado X.509 efímero de la CA propia + PAdES; la llave se descarta al firmar.' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    if (!command.verifiedBy?.length) {
      throw new ConflictException({
        error: 'ONE_TIME_CERT_NEEDS_VERIFICATION',
        message: 'El certificado de un solo uso se emite solo después de validar al firmante con OTP o passkey en este paso',
      });
    }
    const dir = CA_DIR();
    if (!existsSync(join(dir, 'intermediate.cert.pem'))) {
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException(`Falta la CA emisora en ${dir}`);
      }
      ensureCaChain(dir);
    }
    const ca = loadCaChain(dir);
    const leaf = issueLeaf(ca, {
      signerId: command.signerId,
      commonName: command.signerName?.trim() || `Firmante ${command.signerId}`,
      email: command.signerId.includes('@') ? command.signerId : undefined,
      validityMs: ONE_TIME_CERT_VALIDITY_MS(),
      organizationalUnit: 'Prestige Certificado de un solo uso',
      ...pkiPublicUrls('unico'),
    });
    // Anotado antes de usarlo: el OCSP propio lo reconoce desde la primera consulta (la de esta misma firma).
    await this.issued?.record(leaf.certPem, { tenantId: command.tenantId, signerId: command.signerId, purpose: 'UN_SOLO_USO' });
    const certificate = describeCert(leaf.cert);
    // El P12 vive solo en memoria y con una contraseña aleatoria que tampoco se guarda.
    const passphrase = randomBytes(24).toString('base64url');
    const p12 = buildP12(leaf, ca, passphrase);
    let result: SignResult;
    try {
      result = await this.digital.signWith(
        command,
        { p12, passphrase, certificatePem: leaf.certPem, certificate, chainPem: [ca.intermediateCertPem] },
        'prestige-ca-certificado-unico',
      );
    } finally {
      p12.fill(0);
    }
    this.log.log(`Certificado de un solo uso ${certificate.serialNumber.slice(0, 16)}… emitido y usado para ${command.signerId}`);
    return {
      ...result,
      algorithm: 'SHA256withRSA · PAdES-B con certificado de un solo uso',
      proofs: [
        {
          kind: 'ONE_TIME_CERTIFICATE',
          data: {
            certificatePem: leaf.certPem,
            ...certificate,
            issuerChain: [ca.intermediateCertPem, ca.rootCertPem],
            validatedWith: command.verifiedBy,
            privateKeyStored: false,
          },
        },
      ],
    };
  }
}
