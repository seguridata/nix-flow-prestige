import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { Prisma, type EvidenceManifest, type Signer } from '@prisma/client';
import { runAsSystem } from '../prisma/tenant-guard';
import { runWithTenant } from '../prisma/rls';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService, assertTenantKey } from '../storage/storage.service';
import type { EncMeta } from '../storage/object-crypto';
import { ManifestSigner } from './manifest-signer';
import { requestTimestamp, tsaRequired, verifyTimestampToken } from '../signing/tsa/rfc3161';
import { nom151Proof } from '../signing/multilateral/nom151';
import { nom151ConfigFromEnv, requestNom151Constancia } from '../signing/nom151/nom151-constancia';
import { WebhooksService } from '../webhooks/webhooks.service';
import { cloudEvent, EVENT_TYPES } from '../webhooks/cloud-events';
import { AuditChainService } from '../collaboration/audit-chain.service';
import { verifyPasskeyProof, verifyPasskeySessionProof, type PasskeyDocumentProof, type PasskeySessionProof } from '../ceremony/passkey-proof';
import { SshSigError, verifySshSignature } from '../ceremony/ssh/sshsig';
import { formatFolio } from '../signature-requests/folio';
import { verificationUrl } from '../signature-requests/verification-url';
import { renderEvidenceCertificate, type CertificateSigner } from './evidence-certificate';
import { describeTimestamp, type TimestampDescription } from './timestamp-describe';
import type { RevocationResult } from '../signing/revocation/ocsp';

/** Prueba de ceremonia tal como entra al cuerpo firmado del manifiesto. */
export interface CeremonyEntry {
  kind: string;
  signerId: string;
  at: string;
  sha256?: string;
  data: Record<string, unknown>;
}

export interface EvidenceDossier {
  manifestId: string;
  /** Folio de la solicitud (PRS-000156) o null si es anterior al folio. */
  folio: string | null;
  /** Nombre base del expediente: carpeta raíz dentro del ZIP y nombre del archivo descargado. */
  baseName: string;
  files: { path: string; content: Buffer | string }[];
}

/** Orden de lectura del expediente: primero lo legible, luego los documentos, las pruebas y al final lo técnico. */
const DOSSIER_ORDER: [RegExp, number][] = [
  [/^LEEME\.txt$/, 0],
  [/^certificado-de-evidencia\.pdf$/, 1],
  [/^documento-firmado\.pdf$/, 2],
  [/^document\.(pdf|sha256)$/, 3],
  [/^nom151\//, 4],
  [/^identificacion\//, 5],
  [/^videofirma\//, 6],
  [/^revocacion\//, 7],
  [/^anexos\.json$/, 8],
  [/^manifiesto\./, 9],
  [/^tsa-token\.tsr$/, 10],
  [/^events\.jsonl$/, 11],
  [/^ca\//, 12],
  [/^verificador\//, 13],
  [/^pack\.sha256$/, 99],
];
const dossierRank = (path: string) => DOSSIER_ORDER.find(([re]) => re.test(path))?.[1] ?? 50;

/** Índice del LEEME: solo describe lo que de verdad trae este expediente. */
const DOSSIER_INDEX: [RegExp, string, string][] = [
  [/^certificado-de-evidencia\.pdf$/, 'certificado-de-evidencia.pdf', 'Versión legible de todo el expediente. Empieza aquí.'],
  [/^documento-firmado\.pdf$/, 'documento-firmado.pdf', 'El documento con todas las firmas PAdES incrustadas.'],
  [/^document\.pdf$/, 'document.pdf', 'El original congelado antes de firmar (su SHA-256 en document.sha256).'],
  [/^nom151\//, 'nom151/', 'Constancias de conservación NOM-151 (.tsr, RFC 3161).'],
  [/^identificacion\//, 'identificacion/', 'INE capturada por cada firmante.'],
  [/^videofirma\//, 'videofirma/', 'Video de la videofirma de cada firmante.'],
  [/^revocacion\//, 'revocacion/', 'Respuesta OCSP firmada de cada certificado al momento de firmar.'],
  [/^anexos\.json$/, 'anexos.json', 'Anexos del expediente: nombre, tamaño y SHA-256.'],
  [/^manifiesto\.json$/, 'manifiesto.json', 'Manifiesto de evidencia firmado con Ed25519 (clave pública en manifiesto.pub.pem).'],
  [/^tsa-token\.tsr$/, 'tsa-token.tsr', 'Sello de tiempo RFC 3161 sobre el paquete.'],
  [/^events\.jsonl$/, 'events.jsonl', 'Bitácora encadenada (prevHash/hash) del proceso completo.'],
  [/^ca\//, 'ca/', 'Certificados de la autoridad certificadora interna.'],
  [/^verificador\//, 'verificador/', 'Verificador sin conexión (Node.js).'],
];

export type { EvidenceManifest };

export interface EvidenceVerificationResult {
  valid: boolean;
  mismatches: string[];
  /** Detalle por comprobación (para el verificador y la UI). */
  checks: {
    /** Hash canónico (PDF congelado) vs `originalHash` del manifiesto. */
    documentHash: boolean;
    /**
     * Copia de ceremonia vs `presentedHash` registrado. Puede diferir del
     * canónico (firma embebida DIGITAL/AUTOGRAFA), por eso es un check aparte.
     */
    presentedHash: boolean;
    signedHash: boolean;
    packageHash: boolean;
    chainOfCustody: boolean;
    manifestSignature: boolean | 'sin-firma';
    timestamp: boolean | 'sin-sello';
    /** M11 — cadena de auditoría inmutable del proceso (scoped a la solicitud). */
    auditChain: boolean;
    /** Fase B — sellos RFC 3161 por evento de firma. */
    eventTimestamps: boolean | 'sin-sellos';
    /** Pruebas de ceremonia re-verificadas (passkey ligada al documento, firma SSH, sellos de videofirma). */
    ceremonies: boolean | 'sin-ceremonias';
  };
}

interface EvidenceCertificateConsent {
  signerId: string;
  acceptedAt: string;
  ipHash?: string | null;
  textVersion?: string | number | null;
}

interface ChainEvent {
  action: string;
  actorId: string;
  at: string;
  hashAfter: string;
}

interface SignatureEntry {
  signerId: string;
  email?: string;
  method?: string;
  algorithm: string;
  provider?: string;
  certificate?: Record<string, unknown>;
  signatureHash: string;
  signedAt: string;
  /** Fase B — sello RFC 3161 de este evento de firma (si la TSA respondió). */
  eventTimestamp?: { provider: string; tokenHash: string; issuedAt: string };
  /** Estado de revocación del certificado al firmar (OCSP firmado o el motivo de que no lo haya). */
  revocation?: RevocationResult;
}

const INCLUDE_FOR_MANIFEST = {
  signers: true,
  document: { include: { case: true } },
} as const;

/**
 * Feature: evidencia y verificación criptográfica del expediente de firma.
 * Formaliza el prototipo `seguriflow-preservation-demo` (docs/evidencia_bpn.json)
 * sobre el modelo Prisma `EvidenceManifest`.
 *
 * Todos los hashes se derivan de datos reales ya persistidos (contenido del
 * documento, firmantes y sus timestamps) — nada se inventa ni se hardcodea.
 * `verify()` vuelve a calcular la cadena completa contra lo almacenado y
 * reporta discrepancias reales, campo por campo.
 */
@Injectable()
export class EvidenceService {
  private readonly log = new Logger(EvidenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly manifestSigner: ManifestSigner,
    private readonly storage: StorageService,
    private readonly webhooks: WebhooksService,
    private readonly auditChain: AuditChainService,
  ) {}

  async generateForRequest(signatureRequestId: string, tenantId: string): Promise<EvidenceManifest> {
    const existing = await this.prisma.evidenceManifest.findUnique({
      where: { signatureRequestId, tenantId },
    });
    if (existing) return existing; // idempotente: no regenerar si ya existe

    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: signatureRequestId, tenantId },
      include: INCLUDE_FOR_MANIFEST,
    });
    if (!request) {
      throw new NotFoundException(`Solicitud de firma ${signatureRequestId} no encontrada`);
    }
    if (request.status !== 'COMPLETADA') {
      throw new BadRequestException(
        'Solo se puede generar evidencia para una solicitud COMPLETADA',
      );
    }

    const document = request.document;
    const signedSigners = request.signers
      .filter((s): s is Signer & { signedAt: Date } => s.status === 'FIRMADO' && s.signedAt !== null)
      .sort((a, b) => a.signedAt.getTime() - b.signedAt.getTime());

    const manifestId = randomBytes(8).toString('hex');

    // originalHash es el canónico congelado. presentedHash es la copia de
    // ceremonia (PAdES / autógrafa) cuando existe; si nadie firmó encima, coincide.
    const originalHash = document.hash;
    const presentedHash = document.presentedHash ?? document.hash;

    // signedHash: hash determinista sobre la lista ordenada (por signerId)
    // de {signerId, signedAt, usedMethod} de todos los firmantes.
    const signedHash = this.hashSignedSet(signedSigners);

    // packageHash: amarra manifestId + signedHash + documentId.
    const packageHash = createHash('sha256')
      .update(`${manifestId}${signedHash}${document.id}`)
      .digest('hex');

    // chainOfCustody: cadena de hashes real — cada evento encadena el hash
    // del evento anterior (genesis = originalHash del documento).
    let previousHash = originalHash;
    const chainOfCustody: ChainEvent[] = [];
    for (const signer of signedSigners) {
      const at = signer.signedAt.toISOString();
      const eventData = JSON.stringify({
        action: 'SIGNATURE_APPLIED',
        actorId: signer.signerId,
        at,
        method: signer.usedMethod,
      });
      const hashAfter = createHash('sha256').update(previousHash + eventData).digest('hex');
      chainOfCustody.push({ action: 'SIGNATURE_APPLIED', actorId: signer.signerId, at, hashAfter });
      previousHash = hashAfter;
    }

    // Metadatos de firma reales (algoritmo, proveedor, certificado) tomados de
    // la auditoría de cada evento SIGNATURE_APPLIED.
    const auditBySigner = new Map<string, Record<string, unknown>>();
    for (const ev of await this.prisma.processAuditEvent.findMany({
      where: { tenantId: request.tenantId, signatureRequestId: request.id, action: 'SIGNATURE_APPLIED' },
    })) {
      auditBySigner.set(ev.actorId, (ev.payload as Record<string, unknown>) ?? {});
    }
    const signatures: SignatureEntry[] = signedSigners.map((signer) => {
      const meta = auditBySigner.get(signer.signerId) ?? {};
      return {
        signerId: signer.signerId,
        email: signer.email ?? undefined,
        method: signer.usedMethod ?? undefined,
        algorithm: (meta.algorithm as string) ?? 'SHA-256',
        provider: (meta.provider as string) ?? undefined,
        certificate: (meta.certificate as Record<string, unknown>) ?? undefined,
        signatureHash:
          (meta.signatureHash as string) ??
          createHash('sha256')
            .update(`${signer.signerId}${signer.signedAt.toISOString()}${signer.usedMethod}`)
            .digest('hex'),
        signedAt: signer.signedAt.toISOString(),
        eventTimestamp: (meta.eventTimestamp as SignatureEntry['eventTimestamp']) ?? undefined,
        // Solo si la hay: los manifiestos sin revocación conservan exactamente su cuerpo firmado.
        ...(meta.revocation ? { revocation: meta.revocation as RevocationResult } : {}),
      };
    });

    const consentRecords = (
      await this.prisma.consentAcceptance.findMany({ where: { signatureRequestId: request.id } })
    ).map((c) => ({
      id: c.id,
      signerId: c.signerId,
      acceptedAt: c.acceptedAt.toISOString(),
      ipHash: c.ipHash,
      textVersion: c.textVersion,
    }));

    // Constancia NOM-151 de SeguriData para cualquier método (la firma avanzada ya trae la suya). Solo si NOM151_URL
    // está configurada; si el servicio falla, la evidencia se emite igual y se avisa en el log (no bloquea el cierre).
    await this.ensureNom151Constancia(request.tenantId, request.id, presentedHash, signedSigners.at(-1)?.signerId);

    const ceremonies = await this.ceremoniesFor(request.tenantId, request.id);

    // Sello de tiempo RFC 3161 real sobre packageHash (TSA de SeguriData: TSA_URL o NOM151_URL).
    // Con el sello obligatorio (producción), sin sello NO se emite el manifiesto: se lanza y el reconciliador
    // (SignatureReconcileService) reintenta hasta obtenerlo, así ninguna solicitud queda cerrada sin sello.
    let tsa: Awaited<ReturnType<typeof requestTimestamp>> = null;
    let tsaError = 'la TSA no está configurada';
    try {
      tsa = await requestTimestamp(Buffer.from(packageHash, 'hex'));
    } catch (error) {
      tsaError = (error as Error).message;
    }
    if (!tsa && tsaRequired()) {
      throw new Error(`Sin sello de tiempo para ${request.id} (${tsaError}); el expediente se reintentará`);
    }
    if (!tsa) this.log.warn(`TSA no disponible, el manifiesto se sella sin RFC 3161: ${tsaError}`);
    const timestampIssuedAt = tsa ? new Date(tsa.info.genTime) : new Date();
    const timestampProvider = tsa ? tsa.tsaUrl : 'sin-tsa';
    const timestampToken = tsa ? tsa.token.toString('base64') : null;
    const timestampTokenHash = tsa
      ? createHash('sha256').update(tsa.token).digest('hex')
      : createHash('sha256').update(`${packageHash}${timestampIssuedAt.toISOString()}`).digest('hex');

    // Cuerpo canónico del manifiesto: es lo que se firma y lo que el
    // verificador offline recompone.
    // M10 — política de firma pinada en la solicitud (si la hay, va DENTRO del
    // cuerpo firmado; si no, se omite para no cambiar el hash de manifiestos previos).
    const pinnedPolicy = request.policySnapshot ?? null;

    const manifestBody = {
      manifestId,
      signatureRequestId: request.id,
      documentId: document.id,
      documentVersion: document.version,
      tenantId: document.case.tenantId,
      signingOrder: request.order,
      originalHash,
      presentedHash,
      signedHash,
      packageHash,
      chainOfCustody,
      signatures,
      consentRecords,
      timestamp: {
        provider: timestampProvider,
        issuedAt: timestampIssuedAt.toISOString(),
        tokenHash: timestampTokenHash,
      },
      ...(pinnedPolicy ? { signaturePolicy: pinnedPolicy } : {}),
      // Pruebas de ceremonia: solo si las hay, para no cambiar el cuerpo (ni el hash) de los manifiestos sin ellas.
      ...(ceremonies.length ? { ceremonies } : {}),
    };
    const signedManifest = this.manifestSigner.sign(manifestBody);

    let manifest: EvidenceManifest;
    try {
      manifest = await this.prisma.evidenceManifest.create({
        data: {
          signatureRequestId: request.id,
          manifestId,
          documentId: document.id,
          documentVersion: document.version,
          tenantId: document.case.tenantId,
          originalHash,
          presentedHash,
          signedHash,
          packageHash,
          signingOrder: request.order,
          chainOfCustody: chainOfCustody as unknown as object,
          consentRecords: consentRecords as unknown as object,
          signatures: signatures as unknown as object,
          timestampProvider,
          timestampIssuedAt,
          timestampTokenHash,
          timestampToken,
          manifestHash: signedManifest.manifestHash,
          manifestSignature: signedManifest.signature,
          manifestSigningKeyId: signedManifest.keyId,
          signaturePolicy: pinnedPolicy === null ? undefined : (pinnedPolicy as object),
          ceremonies: ceremonies.length ? (ceremonies as unknown as object) : undefined,
          validationConclusion: 'VALID',
          validationReasons: [
            'Todos los firmantes completaron la firma',
            'Cadena de hashes verificada',
            tsa ? 'Sello de tiempo RFC 3161 obtenido' : 'Sin sello de tiempo RFC 3161 (TSA_URL no configurada)',
            signedManifest.signature ? 'Manifiesto firmado (Ed25519)' : 'Manifiesto sin firmar (falta llave)',
          ],
        },
      });
    } catch (error) {
      // Carrera: `sign()` (inline) y el activity `sealEvidence` de Temporal
      // pueden llamar a esto casi a la vez. El primero gana; el segundo relee.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.evidenceManifest.findUnique({ where: { signatureRequestId, tenantId } });
        if (existing) return existing;
      }
      throw error;
    }

    // M14 — eventos CloudEvents (best-effort; no rompen el sellado).
    // tenantId was supplied by the authorized caller.
    await this.webhooks
      .emit(
        cloudEvent({
          type: EVENT_TYPES.requestCompleted,
          tenantId,
          subject: request.id,
          data: {
            signatureRequestId: request.id,
            documentId: document.id,
            order: request.order,
            signers: signedSigners.map((s) => ({
              signerId: s.signerId,
              signedAt: s.signedAt.toISOString(),
              method: s.usedMethod,
            })),
          },
        }),
      )
      .catch(() => undefined);
    await this.webhooks
      .emit(
        cloudEvent({
          type: EVENT_TYPES.evidenceSealed,
          tenantId,
          subject: manifest.manifestId,
          data: {
            manifestId: manifest.manifestId,
            signatureRequestId: request.id,
            documentId: document.id,
            packageHash: manifest.packageHash,
            manifestHash: manifest.manifestHash,
            timestampProvider: manifest.timestampProvider,
          },
        }),
      )
      .catch(() => undefined);

    return manifest;
  }

  /** Recompone el cuerpo canónico del manifiesto a partir de la fila guardada. */
  private manifestBodyOf(m: EvidenceManifest) {
    return {
      manifestId: m.manifestId,
      signatureRequestId: m.signatureRequestId,
      documentId: m.documentId,
      documentVersion: m.documentVersion,
      tenantId: m.tenantId,
      signingOrder: m.signingOrder,
      originalHash: m.originalHash,
      presentedHash: m.presentedHash,
      signedHash: m.signedHash,
      packageHash: m.packageHash,
      chainOfCustody: m.chainOfCustody,
      signatures: m.signatures,
      consentRecords: m.consentRecords,
      timestamp: {
        provider: m.timestampProvider,
        issuedAt: m.timestampIssuedAt.toISOString(),
        tokenHash: m.timestampTokenHash,
      },
      ...(m.signaturePolicy ? { signaturePolicy: m.signaturePolicy } : {}),
      ...(m.ceremonies ? { ceremonies: m.ceremonies } : {}),
    };
  }

  /**
   * Pruebas de ceremonia de la solicitud, en orden: las de `SignatureCeremonyProof` y el escaneo de INE (sin
   * validar). Solo datos públicos y hashes; los bytes (video, imágenes) van aparte en el expediente.
   */
  private async ensureNom151Constancia(
    tenantId: string,
    signatureRequestId: string,
    presentedHash: string,
    signerId: string | undefined,
  ): Promise<void> {
    const cfg = nom151ConfigFromEnv();
    if (!cfg || !/^[0-9a-f]{64}$/i.test(presentedHash)) return;
    const existing = await this.prisma.signatureCeremonyProof.findFirst({
      where: { tenantId, signatureRequestId, kind: 'NOM151_CONSTANCIA' },
      select: { id: true },
    });
    if (existing) return;
    try {
      const proof = await requestNom151Constancia(Buffer.from(presentedHash, 'hex'), cfg);
      await this.prisma.signatureCeremonyProof.create({
        data: {
          tenantId,
          signatureRequestId,
          signerId: signerId ?? 'expediente',
          kind: proof.kind,
          data: proof.data as Prisma.InputJsonValue,
          sha256: proof.sha256,
        },
      });
    } catch (error) {
      this.log.warn(`Constancia NOM-151 no obtenida para ${signatureRequestId}: ${(error as Error).message}`);
    }
  }

  private async ceremoniesFor(tenantId: string, signatureRequestId: string): Promise<CeremonyEntry[]> {
    const proofs = await this.prisma.signatureCeremonyProof.findMany({
      where: { tenantId, signatureRequestId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const captures = await this.prisma.signerIdCapture.findMany({
      where: { tenantId, signatureRequestId },
      orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }],
    });
    const entries: CeremonyEntry[] = [
      ...proofs.map((p) => ({
        kind: p.kind,
        signerId: p.signerId,
        at: p.createdAt.toISOString(),
        ...(p.sha256 ? { sha256: p.sha256 } : {}),
        data: (p.data ?? {}) as Record<string, unknown>,
      })),
      ...captures.map((c) => ({
        kind: 'ID_SCAN',
        signerId: c.signerId,
        at: c.capturedAt.toISOString(),
        data: {
          document: 'INE',
          validated: c.validated,
          note: 'Capturada y guardada sin validar (sin OCR ni cotejo con el padrón).',
          frontSha256: c.frontSha256,
          frontMime: c.frontMime,
          backSha256: c.backSha256,
          backMime: c.backMime,
        },
      })),
    ];
    return entries.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** Re-verifica criptográficamente las pruebas que lo permiten. Devuelve los motivos de falla. */
  private async verifyCeremonies(entries: CeremonyEntry[], documentHash: string, presentedHash?: string): Promise<string[]> {
    const problems: string[] = [];
    for (const e of entries) {
      if (e.kind === 'PASSKEY_DOCUMENT_BOUND') {
        const r = await verifyPasskeyProof(e.data as unknown as PasskeyDocumentProof, documentHash);
        if (!r.ok) problems.push(`Passkey ligada al documento de ${e.signerId}: ${r.reason}`);
      } else if (e.kind === 'PASSKEY_SESSION_BOUND') {
        const r = await verifyPasskeySessionProof(e.data as unknown as PasskeySessionProof, { documentHash });
        if (!r.ok) problems.push(`Passkey de la sesión de firma de ${e.signerId}: ${r.reason}`);
      } else if (e.kind === 'SSH_SIGNATURE') {
        try {
          const check = verifySshSignature(String(e.data.signature), Buffer.from(String(e.data.message), 'utf8'));
          if (check.publicKey.fingerprint !== e.data.fingerprint) problems.push(`Firma SSH de ${e.signerId}: la huella no coincide`);
          if (!String(e.data.message).includes(`sha256:${documentHash}`)) problems.push(`Firma SSH de ${e.signerId}: el mensaje no es de este documento`);
        } catch (error) {
          problems.push(`Firma SSH de ${e.signerId}: ${error instanceof SshSigError ? error.message : 'inválida'}`);
        }
      } else if (e.kind === 'VIDEO_SIGNATURE') {
        const ts = e.data.timestamp as { token?: string } | undefined;
        const binding = createHash('sha256')
          .update(`videofirma|${String(e.data.documentHash)}|${String(e.data.videoSha256)}|${String(e.data.phrase)}`)
          .digest();
        if (e.data.documentHash !== documentHash) problems.push(`Videofirma de ${e.signerId}: no es de este documento`);
        if (ts?.token && !verifyTimestampToken(Buffer.from(ts.token, 'base64'), binding).valid) {
          problems.push(`Videofirma de ${e.signerId}: el sello RFC 3161 no cubre documento|video|frase`);
        }
      } else if (e.kind === 'BIOMETRIC_SIGNATURE') {
        if (e.data.documentHash !== documentHash) problems.push(`Firma biométrica de ${e.signerId}: no es de este documento`);
        const ine = (e.data.ine ?? {}) as { resultSha256?: string };
        const live = (e.data.liveness ?? null) as { resultSha256?: string } | null;
        const binding = createHash('sha256')
          .update(`biometrica|${documentHash}|${e.signerId}|${String(ine.resultSha256)}|${live?.resultSha256 ?? '-'}`)
          .digest('hex');
        if (binding !== e.data.bindingHash) problems.push(`Firma biométrica de ${e.signerId}: el hash no une documento y resultados`);
      } else if (e.kind === 'NOM151_CONSTANCIA') {
        // La constancia sella la copia presentada: el PDF que entregó el servicio multilateral o, con NOM151_URL, la copia
        // presentada al completar la solicitud (cualquier método).
        const sealed = String(e.data.sealedSha256 ?? '');
        const check = /^[0-9a-f]{64}$/i.test(sealed)
          ? nom151Proof(Buffer.from(String(e.data.constancia ?? ''), 'base64'), Buffer.from(sealed, 'hex'), String(e.data.multilateralProcessId ?? ''))
          : { rejected: 'sin hash sellado' };
        if ('rejected' in check) problems.push(`Constancia NOM-151: ${check.rejected}`);
        else if (presentedHash && sealed.toLowerCase() !== presentedHash.toLowerCase()) {
          problems.push('Constancia NOM-151: no sella la copia presentada de este documento');
        }
      }
    }
    return problems;
  }

  async findByRequest(signatureRequestId: string, tenantId: string): Promise<EvidenceManifest | null> {
    // Falla cerrado: sin tenant no se devuelve nada (antes se omitía la comparación).
    if (!tenantId) return null;
    const found = await this.prisma.evidenceManifest.findUnique({ where: { signatureRequestId, tenantId } });
    if (found && found.tenantId !== tenantId) return null;
    return found;
  }

  async findByManifestId(manifestId: string, tenantId: string): Promise<EvidenceManifest> {
    const found = await this.prisma.evidenceManifest.findUnique({ where: { manifestId, tenantId } });
    if (!found || !tenantId || found.tenantId !== tenantId) {
      throw new NotFoundException(`Manifiesto de evidencia ${manifestId} no encontrado`);
    }
    return found;
  }

  /**
   * SIN filtro de tenant. Existe SÓLO para el verificador público
   * (`GET /evidence/:manifestId/verify`): el manifiesto es verificable por
   * cualquiera por diseño y sólo devuelve `{ valid, mismatches }`, sin PII.
   * Nunca usarlo para devolver el manifiesto ni el documento.
   */
  private async findByManifestIdUnscoped(manifestId: string): Promise<EvidenceManifest> {
    const scope = await runAsSystem('Verificador publico: resolver solo tenant del manifestId presentado', () =>
      this.prisma.evidenceManifest.findUnique({ where: { manifestId }, select: { tenantId: true } }),
    );
    if (!scope) throw new NotFoundException(`Manifiesto de evidencia ${manifestId} no encontrado`);
    return this.findByManifestId(manifestId, scope.tenantId);
  }

  async verify(manifestId: string): Promise<EvidenceVerificationResult> {
    const manifest = await this.findByManifestIdUnscoped(manifestId);
    // El verificador es público (sin sesión): con RLS, las tablas hijas sin `tenantId` (sellos por evento) solo se
    // ven dentro del tenant del manifiesto. Sin esto, cada sello salía «inválido o ausente».
    return runWithTenant(manifest.tenantId, () => this.verifyManifest(manifest));
  }

  private async verifyManifest(manifest: EvidenceManifest): Promise<EvidenceVerificationResult> {

    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: manifest.signatureRequestId, tenantId: manifest.tenantId },
      include: INCLUDE_FOR_MANIFEST,
    });
    if (!request) {
      return {
        valid: false,
        mismatches: ['La solicitud de firma asociada ya no existe'],
        checks: {
          documentHash: false,
          presentedHash: false,
          signedHash: false,
          packageHash: false,
          chainOfCustody: false,
          manifestSignature: 'sin-firma',
          timestamp: 'sin-sello',
          auditChain: false,
          eventTimestamps: 'sin-sellos',
          ceremonies: 'sin-ceremonias',
        },
      };
    }

    const document = request.document;
    const signedSigners = request.signers
      .filter((s): s is Signer & { signedAt: Date } => s.status === 'FIRMADO' && s.signedAt !== null)
      .sort((a, b) => a.signedAt.getTime() - b.signedAt.getTime());

    const mismatches: string[] = [];

    if (document.hash !== manifest.originalHash) {
      mismatches.push('originalHash no coincide con el hash del PDF canónico');
    }
    const livePresented = document.presentedHash ?? document.hash;
    if (livePresented !== manifest.presentedHash) {
      mismatches.push('presentedHash no coincide con la copia de ceremonia');
    }

    const recomputedSignedHash = this.hashSignedSet(signedSigners);
    if (recomputedSignedHash !== manifest.signedHash) {
      mismatches.push('signedHash no coincide con los datos de firmantes recalculados');
    }

    const recomputedPackageHash = createHash('sha256')
      .update(`${manifest.manifestId}${recomputedSignedHash}${manifest.documentId}`)
      .digest('hex');
    if (recomputedPackageHash !== manifest.packageHash) {
      mismatches.push('packageHash no coincide con el recálculo actual');
    }

    let previousHash = document.hash;
    const storedChain = manifest.chainOfCustody as unknown as ChainEvent[];
    let chainOk = storedChain.length === signedSigners.length;
    for (let i = 0; i < signedSigners.length; i++) {
      const signer = signedSigners[i];
      const at = signer.signedAt.toISOString();
      const eventData = JSON.stringify({
        action: 'SIGNATURE_APPLIED',
        actorId: signer.signerId,
        at,
        method: signer.usedMethod,
      });
      const hashAfter = createHash('sha256').update(previousHash + eventData).digest('hex');
      const storedEvent = storedChain[i];
      if (!storedEvent || storedEvent.hashAfter !== hashAfter) {
        mismatches.push(`Eslabón de cadena de custodia #${i + 1} (${signer.signerId}) no coincide`);
        chainOk = false;
      }
      previousHash = hashAfter;
    }
    if (storedChain.length !== signedSigners.length) {
      mismatches.push('El número de eventos en la cadena de custodia cambió');
    }

    // Firma Ed25519 del manifiesto.
    let manifestSigOk: boolean | 'sin-firma' = 'sin-firma';
    if (manifest.manifestSignature) {
      manifestSigOk = this.manifestSigner.verify(
        this.manifestBodyOf(manifest),
        manifest.manifestSignature,
      );
      if (!manifestSigOk) mismatches.push('La firma Ed25519 del manifiesto no valida');
      if (manifest.manifestHash && this.manifestSigner.hash(this.manifestBodyOf(manifest)) !== manifest.manifestHash) {
        mismatches.push('manifestHash no coincide con el recálculo del cuerpo canónico');
        manifestSigOk = false;
      }
    }

    // Sello de tiempo RFC 3161.
    let tsOk: boolean | 'sin-sello' = 'sin-sello';
    if (manifest.timestampToken) {
      const check = verifyTimestampToken(
        Buffer.from(manifest.timestampToken, 'base64'),
        Buffer.from(manifest.packageHash, 'hex'),
      );
      tsOk = check.valid;
      if (!check.valid) mismatches.push(`Sello de tiempo inválido: ${check.reason}`);
    }

    const auditChainCheck = await this.auditChain
      .verify({ signatureRequestId: manifest.signatureRequestId })
      .catch(() => ({ ok: false }));
    if (!auditChainCheck.ok) mismatches.push('Cadena de auditoría inmutable alterada o incompleta');

    // Fase B — sellos RFC 3161 por evento de firma.
    const manifestSignatures = (manifest.signatures as unknown as SignatureEntry[]) ?? [];
    const withEventTs = manifestSignatures.filter((s) => s.eventTimestamp?.tokenHash);
    let eventTimestamps: boolean | 'sin-sellos' = withEventTs.length ? true : 'sin-sellos';
    for (const s of withEventTs) {
      const stored = await this.prisma.signatureEventTimestamp.findFirst({
        where: { signatureRequestId: manifest.signatureRequestId, signerId: s.signerId },
      });
      const tokenOk =
        stored != null &&
        createHash('sha256').update(Buffer.from(stored.token, 'base64')).digest('hex') === s.eventTimestamp!.tokenHash &&
        /^[0-9a-f]{64}$/i.test(s.signatureHash) &&
        verifyTimestampToken(Buffer.from(stored.token, 'base64'), Buffer.from(s.signatureHash, 'hex')).valid;
      if (!tokenOk) {
        eventTimestamps = false;
        mismatches.push(`Sello RFC 3161 del evento de firma de ${s.signerId} inválido o ausente`);
      }
    }

    const ceremonyEntries = (manifest.ceremonies as unknown as CeremonyEntry[] | null) ?? [];
    let ceremoniesOk: boolean | 'sin-ceremonias' = ceremonyEntries.length ? true : 'sin-ceremonias';
    if (ceremonyEntries.length) {
      const problems = await this.verifyCeremonies(ceremonyEntries, manifest.originalHash, manifest.presentedHash);
      if (problems.length) {
        ceremoniesOk = false;
        mismatches.push(...problems);
      }
    }

    return {
      valid: mismatches.length === 0,
      mismatches,
      checks: {
        documentHash: document.hash === manifest.originalHash,
        presentedHash: livePresented === manifest.presentedHash,
        signedHash: recomputedSignedHash === manifest.signedHash,
        packageHash: recomputedPackageHash === manifest.packageHash,
        chainOfCustody: chainOk,
        manifestSignature: manifestSigOk,
        timestamp: tsOk,
        auditChain: auditChainCheck.ok,
        eventTimestamps,
        ceremonies: ceremoniesOk,
      },
    };
  }

  /** `manifiesto.json` del expediente: el cuerpo canónico más su hash y su firma. */
  private manifestFileJson(m: EvidenceManifest): string {
    return JSON.stringify(
      {
        body: this.manifestBodyOf(m),
        manifestHash: m.manifestHash,
        manifestSignature: m.manifestSignature,
        manifestSigningKeyId: m.manifestSigningKeyId,
      },
      null,
      2,
    );
  }

  /**
   * Certificado de evidencia (PDF legible): datos generales, constancia NOM-151 decodificada, evidencia por firmante,
   * integridad, bitácora encadenada, cómo verificar y glosario. Sale SOLO de lo guardado; el manifiesto va adjunto.
   */
  async buildCertificate(manifestId: string, tenantId: string): Promise<{ filename: string; content: Buffer; folio: string | null }> {
    const m = await this.findByManifestId(manifestId, tenantId);
    const request = await this.prisma.signatureRequest.findUnique({
      where: { id: m.signatureRequestId, tenantId },
      include: { signers: { orderBy: { sortOrder: 'asc' } }, document: { include: { case: true } } },
    });
    if (!request) throw new NotFoundException('La solicitud del manifiesto ya no existe');
    const tenant = await this.prisma.tenant.findUnique({ where: { slug: tenantId }, select: { name: true } }).catch(() => null);
    const describe = (b64: string | null | undefined): TimestampDescription | null => {
      if (!b64) return null;
      try {
        return describeTimestamp(Buffer.from(b64, 'base64'));
      } catch {
        return null;
      }
    };

    const eventTokens = await this.prisma.signatureEventTimestamp.findMany({ where: { signatureRequestId: m.signatureRequestId } });
    const tokenBySigner = new Map(eventTokens.map((t) => [t.signerId, t.token]));
    const bySignerId = new Map(request.signers.map((s) => [s.signerId, s]));
    const signers: CertificateSigner[] = ((m.signatures as unknown as SignatureEntry[]) ?? []).map((s) => {
      const row = bySignerId.get(s.signerId);
      return {
        signerId: s.signerId,
        name: row?.name ?? null,
        email: s.email ?? row?.email ?? null,
        role: row?.role ?? null,
        method: s.method ?? null,
        signedAt: s.signedAt,
        algorithm: s.algorithm,
        provider: s.provider,
        signatureHash: s.signatureHash,
        certificate: s.certificate,
        revocation: s.revocation,
        eventTimestamp: s.eventTimestamp ? { ...s.eventTimestamp, detail: describe(tokenBySigner.get(s.signerId)) } : undefined,
      };
    });

    const constancias = (
      await this.prisma.signatureCeremonyProof.findMany({
        where: { tenantId, signatureRequestId: m.signatureRequestId, kind: 'NOM151_CONSTANCIA' },
        orderBy: { createdAt: 'asc' },
      })
    ).map((p) => {
      const data = (p.data ?? {}) as Record<string, unknown>;
      const safe = String(data.multilateralProcessId ?? p.id).replace(/[^\w.@-]+/g, '_');
      return {
        fileName: `nom151/constancia-${safe}.tsr`,
        sealedSha256: String(data.sealedSha256 ?? ''),
        sealedObject: typeof data.sealedObject === 'string' ? data.sealedObject : undefined,
        signatureVerified: typeof data.signatureVerified === 'boolean' ? data.signatureVerified : undefined,
        detail: describe(typeof data.constancia === 'string' ? data.constancia : null),
      };
    });

    const events = await this.prisma.processAuditEvent.findMany({
      where: { tenantId: m.tenantId, signatureRequestId: m.signatureRequestId },
      orderBy: { createdAt: 'asc' },
    });

    const code = request.verificationCode ?? null;
    const content = await renderEvidenceCertificate({
      tenantName: tenant?.name ?? tenantId,
      document: { filename: request.document.filename, caseTitle: request.document.case?.loose ? null : request.document.case?.title },
      request: { requestedByName: request.requestedByName, createdAt: request.createdAt.toISOString(), folio: formatFolio(request.folio) },
      manifest: {
        manifestId: m.manifestId,
        signatureRequestId: m.signatureRequestId,
        documentId: m.documentId,
        documentVersion: m.documentVersion,
        signingOrder: m.signingOrder,
        originalHash: m.originalHash,
        presentedHash: m.presentedHash,
        signedHash: m.signedHash,
        packageHash: m.packageHash,
        manifestHash: m.manifestHash,
        manifestSigningKeyId: m.manifestSigningKeyId,
        manifestSigned: !!m.manifestSignature,
        createdAt: m.createdAt.toISOString(),
        chainOfCustody: (m.chainOfCustody as unknown as ChainEvent[]) ?? [],
        consentRecords: (m.consentRecords as unknown as EvidenceCertificateConsent[]) ?? [],
        timestamp: {
          provider: m.timestampProvider,
          issuedAt: m.timestampIssuedAt.toISOString(),
          tokenHash: m.timestampTokenHash,
          present: !!m.timestampToken,
          detail: describe(m.timestampToken),
        },
      },
      signers,
      ceremonies: (m.ceremonies as unknown as CeremonyEntry[] | null) ?? [],
      constancias,
      events: events.map((e) => ({
        at: e.createdAt.toISOString(),
        action: e.action,
        actorId: e.actorId,
        actorName: e.actorName,
        hash: e.hash,
        prevHash: e.prevHash,
      })),
      verification: { url: code ? verificationUrl(code) : null, code, manifestVerifyPath: `/evidence/${m.manifestId}/verify` },
      manifestJson: this.manifestFileJson(m),
      generatedAt: new Date(),
    });
    return { filename: 'certificado-de-evidencia.pdf', content, folio: formatFolio(request.folio) };
  }

  /**
   * Expediente probatorio exportable (ZIP): PDF firmado + manifiesto + firma
   * Ed25519 + clave pública + token TSA + CA + verificador offline. Todo lo
   * necesario para validar sin el BFF.
   */
  async buildDossier(manifestId: string, tenantId: string): Promise<EvidenceDossier> {
    const m = await this.findByManifestId(manifestId, tenantId);
    const doc = await this.prisma.document.findUnique({
      where: { id: m.documentId, tenantId },
      select: {
        caseId: true,
        objectKey: true,
        enc: true,
        hash: true,
        filename: true,
        presentedObjectKey: true,
        presentedEnc: true,
      },
    });
    if (!doc) throw new NotFoundException('El documento del manifiesto ya no existe');
    assertTenantKey(tenantId, doc.objectKey);
    if (doc.presentedObjectKey) assertTenantKey(tenantId, doc.presentedObjectKey);
    const canonical = await this.storage.getObject(doc.objectKey, doc.enc as unknown as EncMeta, tenantId);
    const signedPdf =
      doc.presentedObjectKey && doc.presentedEnc
        ? await this.storage.getObject(doc.presentedObjectKey, doc.presentedEnc as unknown as EncMeta, tenantId)
        : canonical;

    const request = await this.prisma.signatureRequest
      .findUnique({ where: { id: m.signatureRequestId, tenantId }, select: { folio: true } })
      .catch(() => null);
    const folio = formatFolio(request?.folio);
    const baseName = folio ? `${folio}-expediente` : `expediente-${m.manifestId}`;

    const files: EvidenceDossier['files'] = [
      { path: 'manifiesto.json', content: this.manifestFileJson(m) },
      { path: 'document.pdf', content: canonical },
      { path: 'document.sha256', content: `${doc.hash}  document.pdf\n` },
      { path: 'documento-firmado.pdf', content: signedPdf },
    ];

    if (this.manifestSigner.publicKeyPem) {
      files.push({ path: 'manifiesto.pub.pem', content: this.manifestSigner.publicKeyPem });
    }
    if (m.timestampToken) {
      files.push({ path: 'tsa-token.tsr', content: Buffer.from(m.timestampToken, 'base64') });
    }

    const caDir = join(
      process.cwd(),
      (process.env.PKI_DIR ?? 'pki').replace(/^\.\//, ''),
      'ca',
    );
    for (const f of ['root.cert.pem', 'intermediate.cert.pem']) {
      const p = join(caDir, f);
      if (existsSync(p)) files.push({ path: `ca/${f}`, content: readFileSync(p) });
    }

    // Verificador offline embebido.
    const verifierDir = join(process.cwd(), '..', '..', 'verifier');
    for (const f of ['verify.mjs', 'package.json']) {
      const p = join(verifierDir, f);
      if (existsSync(p)) files.push({ path: `verificador/${f}`, content: readFileSync(p) });
    }

    // SPEC.md §12 — bitácora legible del proceso, encadenada, en texto plano
    // (no hace falta abrir Postgres para auditar un expediente descargado).
    const events = await this.prisma.processAuditEvent.findMany({
      where: { tenantId: m.tenantId, signatureRequestId: m.signatureRequestId },
      orderBy: { createdAt: 'asc' },
    });
    files.push({
      path: 'events.jsonl',
      content:
        events
          .map((e) =>
            JSON.stringify({
              at: e.createdAt.toISOString(),
              action: e.action,
              actorId: e.actorId,
              actorName: e.actorName,
              prevHash: e.prevHash,
              hash: e.hash,
              payload: e.payload,
            }),
          )
          .join('\n') + (events.length ? '\n' : ''),
    });

    // Pruebas de ceremonia con bytes: INE (sin validar), video de la videofirma y sobre cifrado de la firma dinámica.
    const captures = await this.prisma.signerIdCapture.findMany({ where: { tenantId, signatureRequestId: m.signatureRequestId } });
    const safe = (v: string) => v.replace(/[^\w.@-]+/g, '_');
    const ext = (mime: string) => (mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'video/mp4' ? 'mp4' : mime === 'video/webm' ? 'webm' : 'jpg');
    for (const c of captures) {
      const front = await this.storage.getObject(c.frontObjectKey, c.frontEnc as unknown as EncMeta, tenantId);
      const back = await this.storage.getObject(c.backObjectKey, c.backEnc as unknown as EncMeta, tenantId);
      files.push({ path: `identificacion/${safe(c.signerId)}-ine-frente.${ext(c.frontMime)}`, content: front });
      files.push({ path: `identificacion/${safe(c.signerId)}-ine-reverso.${ext(c.backMime)}`, content: back });
    }
    if (captures.length) {
      files.push({
        path: 'identificacion/LEEME.txt',
        content: 'Imágenes de la INE capturadas por cada firmante antes de firmar.\nNO VALIDADAS: no hubo OCR ni cotejo con el padrón del INE.\nSus SHA-256 están en manifiesto.json (ceremonies, kind=ID_SCAN).\n',
      });
    }
    const byteProofs = await this.prisma.signatureCeremonyProof.findMany({
      where: { tenantId, signatureRequestId: m.signatureRequestId, objectKey: { not: null } },
      orderBy: { createdAt: 'asc' },
    });
    for (const p of byteProofs) {
      const bytes = await this.storage.getObject(p.objectKey!, p.enc as unknown as EncMeta, tenantId);
      const data = (p.data ?? {}) as Record<string, unknown>;
      if (p.kind === 'VIDEO_SIGNATURE') {
        files.push({ path: `videofirma/${safe(p.signerId)}.${ext(String(data.videoMime ?? ''))}`, content: bytes });
      } else if (p.kind === 'BIOMETRIC_SIGNATURE') {
        // Constancia de la firma biométrica: datos, revisiones, INE, selfie y el certificado del proveedor.
        files.push({ path: `biometria/${safe(p.signerId)}-constancia-firma-biometrica.pdf`, content: bytes });
      }
    }
    // Constancias NOM-151 (firma avanzada o servicio NOM151_URL): también como archivo .tsr (TimeStampResp DER) para verificarla
    // con herramientas externas (`openssl ts -reply -in constancia.tsr -text`).
    const constancias = await this.prisma.signatureCeremonyProof.findMany({
      where: { tenantId, signatureRequestId: m.signatureRequestId, kind: 'NOM151_CONSTANCIA' },
      orderBy: { createdAt: 'asc' },
    });
    for (const p of constancias) {
      const data = (p.data ?? {}) as Record<string, unknown>;
      if (typeof data.constancia !== 'string') continue;
      files.push({ path: `nom151/constancia-${safe(String(data.multilateralProcessId ?? p.id))}.tsr`, content: Buffer.from(data.constancia, 'base64') });
    }

    // Respuestas OCSP firmadas de cada certificado al firmar: se verifican con `openssl ocsp -respin <archivo> -resp_text`.
    for (const sig of (m.signatures as unknown as SignatureEntry[]) ?? []) {
      if (sig.revocation?.method !== 'OCSP') continue;
      files.push({ path: `revocacion/${safe(sig.signerId)}-ocsp.der`, content: Buffer.from(sig.revocation.response, 'base64') });
    }

    // ADR-008 — anexos del expediente: nombre, tamaño y hash de cada uno (los bytes se bajan por GET /documents/:id/content).
    // Queda dentro de pack.sha256; el cuerpo firmado del manifiesto no cambia (no altera la verificación de los ya emitidos).
    const attachments = await this.prisma.document.findMany({
      where: { caseId: doc.caseId, tenantId, attachmentKey: { not: null } },
      orderBy: [{ attachmentKey: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, attachmentKey: true, filename: true, sizeBytes: true, mimeType: true, hash: true },
    });
    if (attachments.length) {
      files.push({
        path: 'anexos.json',
        content: JSON.stringify(
          {
            caseId: doc.caseId,
            anexos: attachments.map((a) => ({
              documentId: a.id,
              attachmentKey: a.attachmentKey,
              nombre: a.filename,
              tamanoBytes: a.sizeBytes,
              mimeType: a.mimeType,
              sha256: a.hash,
            })),
          },
          null,
          2,
        ),
      });
    }

    // Certificado de evidencia: la versión legible de todo lo anterior (no bloquea el expediente si falla).
    try {
      const certificate = await this.buildCertificate(manifestId, tenantId);
      files.push({ path: certificate.filename, content: certificate.content });
    } catch (error) {
      this.log.warn(`Certificado de evidencia no generado para ${manifestId}: ${(error as Error).message}`);
    }

    const index = DOSSIER_INDEX.filter(([re]) => files.some((f) => re.test(f.path)))
      .map(([, name, what]) => `  ${name.padEnd(30)} ${what}`)
      .join('\n');
    files.push({
      path: 'LEEME.txt',
      content:
        'EXPEDIENTE PROBATORIO — Prestige (SeguriData)\n\n' +
        (folio ? `Folio: ${folio}\n` : '') +
        `Manifiesto: ${m.manifestId}\n\n` +
        'Empieza por certificado-de-evidencia.pdf: la versión legible de todo el expediente (firmantes, constancia\n' +
        'NOM-151, sellos, bitácora y glosario). Lleva el manifiesto adjunto y un QR al verificador en línea.\n\n' +
        'Contenido:\n' +
        index +
        '\n  pack.sha256                    SHA-256 de cada archivo (`sha256sum -c pack.sha256`).\n\n' +
        'Para verificar sin conexión:\n' +
        '  cd verificador && npm install && node verify.mjs ..\n\n' +
        'Comprueba: hash del manifiesto, firma Ed25519, cadena de custodia SHA-256,\n' +
        'signedHash/packageHash, firma PAdES/PKCS#7 del PDF (cadena a la CA) y el\n' +
        'sello de tiempo RFC 3161 sobre packageHash. `events.jsonl` es la bitácora\n' +
        'encadenada (prevHash/hash) del proceso completo.\n',
    });

    // pack.sha256 — sha256 de cada archivo del expediente hasta este punto;
    // se verifica con `sha256sum -c pack.sha256` desde dentro del ZIP
    // extraído (objetivo medible: reducir la memoria del evidence pack).
    files.sort((a, b) => dossierRank(a.path) - dossierRank(b.path) || a.path.localeCompare(b.path));
    const packSha256 =
      files
        .map((f) => `${createHash('sha256').update(f.content).digest('hex')}  ${f.path}`)
        .join('\n') + '\n';
    files.push({ path: 'pack.sha256', content: packSha256 });

    return { manifestId: m.manifestId, folio, baseName, files };
  }

  private hashSignedSet(signers: (Signer & { signedAt: Date })[]): string {
    const deterministic = [...signers]
      .map((s) => ({ signerId: s.signerId, signedAt: s.signedAt.toISOString(), usedMethod: s.usedMethod }))
      .sort((a, b) => a.signerId.localeCompare(b.signerId));
    return createHash('sha256').update(JSON.stringify(deterministic)).digest('hex');
  }
}
