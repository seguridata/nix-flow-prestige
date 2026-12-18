import { createHash } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { SignCommand, SignResult, SignerAdapter } from './signer-adapter';
import { IdentityVerificationService, type IdvMediaRef } from '../ceremony/idv/identity-verification.service';
import { StorageService } from '../storage/storage.service';
import { requestTimestamp } from './tsa/rfc3161';
import { buildBiometricEvidencePdf, summarizeVerificamex } from './biometric-evidence';

const MEDIA_LABEL: Record<IdvMediaRef['role'], string> = {
  'ine-frente': 'INE · frente',
  'ine-reverso': 'INE · reverso',
  selfie: 'Selfie (comparación facial)',
};

export const BIOMETRIC_BINDING_RULE =
  'sha256(utf8("biometrica|" + documentHash + "|" + signerId + "|" + ineResultSha256 + "|" + (livenessResultSha256 || "-")))';

export function biometricBinding(p: { documentHash: string; signerId: string; ineResultSha256: string; livenessResultSha256: string | null }) {
  return createHash('sha256')
    .update(`biometrica|${p.documentHash}|${p.signerId}|${p.ineResultSha256}|${p.livenessResultSha256 ?? '-'}`)
    .digest('hex');
}

/**
 * FIRMA BIOMÉTRICA — es un tipo de firma, no un candado previo. El firmante:
 *  1. valida su INE con Verificamex (frente, reverso y selfie: OCR, comparación facial, Lista Nominal y RENAPO);
 *  2. si Veriff está configurado (y `BIOMETRIC_LIVENESS` no es `off`), hace la prueba de vida;
 *  3. firma: se calcula el hash que une el documento congelado con el hash de cada resultado del proveedor, se sella
 *     con RFC 3161 y se emite la constancia en PDF (datos, revisiones, INE, selfie y el certificado del proveedor).
 * No toca el PDF (como ACEPTO), así que se combina con cualquier otro método y no invalida un PAdES.
 */
@Injectable()
export class BiometricSignerAdapter implements SignerAdapter {
  readonly method = 'BIOMETRICA' as const;
  private readonly log = new Logger(BiometricSignerAdapter.name);

  constructor(
    private readonly idv: IdentityVerificationService,
    private readonly storage: StorageService,
  ) {}

  capabilities() {
    const ine = this.idv.availability().VERIFICAMEX;
    if (!ine.configured) {
      return { configured: false, reason: `Validación de INE no disponible: ${ine.reason ?? 'falta configurar Verificamex'}` };
    }
    return {
      configured: true,
      reason: this.idv.biometricLivenessRequired()
        ? 'INE validada con comparación facial (Verificamex) y prueba de vida (Veriff).'
        : 'INE validada con comparación facial contra una selfie (Verificamex).',
    };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    const scope = { tenantId: command.tenantId, signatureRequestId: command.signatureRequestId, signerId: command.signerId };
    const ine = await this.idv.approvedEvidence({ ...scope, provider: 'VERIFICAMEX' });
    if (!ine?.row.resultSha256) {
      throw new ConflictException({ error: 'INE_VALIDATION_REQUIRED', message: 'Para la firma biométrica primero valida tu INE con tu selfie' });
    }
    const needsLiveness = this.idv.biometricLivenessRequired();
    const liveness = needsLiveness ? await this.idv.approvedEvidence({ ...scope, provider: 'VERIFF' }) : null;
    if (needsLiveness && !liveness?.row.resultSha256) {
      throw new ConflictException({ error: 'LIVENESS_REQUIRED', message: 'Para la firma biométrica falta la prueba de vida' });
    }

    const bindingHash = biometricBinding({
      documentHash: command.documentHash,
      signerId: command.signerId,
      ineResultSha256: ine.row.resultSha256,
      livenessResultSha256: liveness?.row.resultSha256 ?? null,
    });

    let timestamp: { provider: string; token: string; tokenHash: string; issuedAt: string } | null = null;
    try {
      const ts = await requestTimestamp(Buffer.from(bindingHash, 'hex'));
      if (ts) {
        timestamp = {
          provider: ts.tsaUrl,
          token: ts.token.toString('base64'),
          tokenHash: createHash('sha256').update(ts.token).digest('hex'),
          issuedAt: new Date(ts.info.genTime).toISOString(),
        };
      }
    } catch (error) {
      this.log.warn(`Firma biométrica sin sello RFC 3161 propio (TSA no disponible): ${(error as Error).message}`);
    }

    const summary = summarizeVerificamex(ine.result);
    const mediaRefs = (((ine.result?.result as Record<string, unknown> | undefined)?.media ?? []) as IdvMediaRef[]).filter(
      (m) => m && typeof m.objectKey === 'string',
    );
    const images: { label: string; bytes: Buffer; mime: string }[] = [];
    for (const ref of mediaRefs) {
      try {
        images.push({ label: MEDIA_LABEL[ref.role] ?? ref.role, bytes: await this.idv.readMedia(ref, command.tenantId), mime: ref.mime });
      } catch (error) {
        this.log.warn(`Foto ${ref.role} no disponible para la constancia biométrica: ${(error as Error).message}`);
      }
    }
    const signedAt = new Date();
    const livenessDecision = liveness ? 'Aprobada: persona presente' : null;
    const evidencePdf = await buildBiometricEvidencePdf({
      signerName: command.signerName ?? command.signerId,
      signerId: command.signerId,
      documentTitle: command.documentTitle,
      documentHash: command.documentHash,
      signatureRequestId: command.signatureRequestId,
      signedAt,
      bindingRule: BIOMETRIC_BINDING_RULE,
      bindingHash,
      ine: {
        provider: 'Verificamex',
        validationId: ine.row.providerRef,
        decidedAt: ine.row.decidedAt,
        resultSha256: ine.row.resultSha256,
        certificateSha256: summary.certificateSha256,
        ocr: summary.ocr,
        checks: summary.checks,
      },
      liveness: liveness
        ? {
            provider: 'Veriff',
            sessionId: liveness.row.providerRef,
            decidedAt: liveness.row.decidedAt,
            resultSha256: liveness.row.resultSha256,
            decision: livenessDecision!,
          }
        : null,
      timestamp,
      images,
      providerCertificate: summary.certificate,
    });
    const stored = await this.storage.putObject({
      prefix: `evidence/${command.tenantId}/biometria`,
      filename: `${command.signatureRequestId}-${command.signerId}.pdf`,
      bytes: evidencePdf,
      contentType: 'application/pdf',
      tenantId: command.tenantId,
    });

    return {
      algorithm: 'SHA-256(documento|INE|prueba de vida) + RFC 3161',
      provider: liveness ? 'Verificamex + Veriff' : 'Verificamex',
      signatureHash: bindingHash,
      proofs: [
        {
          kind: 'BIOMETRIC_SIGNATURE',
          objectKey: stored.objectKey,
          enc: stored.enc,
          sha256: stored.sha256,
          data: {
            format: 'prestige-firma-biometrica/v1',
            bindingRule: BIOMETRIC_BINDING_RULE,
            bindingHash,
            documentHash: command.documentHash,
            signedAt: signedAt.toISOString(),
            ine: {
              provider: 'VERIFICAMEX',
              verificationId: ine.row.id,
              validationId: ine.row.providerRef,
              decidedAt: ine.row.decidedAt?.toISOString() ?? null,
              resultSha256: ine.row.resultSha256,
              certificateSha256: summary.certificateSha256,
              checks: summary.checks,
              mediaSha256: Object.fromEntries(mediaRefs.map((m) => [m.role, m.sha256])),
            },
            liveness: liveness
              ? {
                  provider: 'VERIFF',
                  verificationId: liveness.row.id,
                  sessionId: liveness.row.providerRef,
                  decidedAt: liveness.row.decidedAt?.toISOString() ?? null,
                  resultSha256: liveness.row.resultSha256,
                }
              : null,
            timestamp,
            evidencePdfSha256: stored.sha256,
          },
        },
      ],
    };
  }
}
