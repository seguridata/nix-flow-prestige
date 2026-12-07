import { BadRequestException, ConflictException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { CollaborationService } from '../../collaboration/collaboration.service';
import { Transcriber } from './transcriber';
import { phraseMatchScore, randomPhrase } from './phrase';

export const VIDEO_CHALLENGE_TTL_MS = 10 * 60_000;
export const VIDEO_MAX_BYTES = 40 * 1024 * 1024;
const ALLOWED_VIDEO = ['video/webm', 'video/mp4'] as const;

/** Umbral de coincidencia de la frase (fracción de palabras en orden). Por defecto 5 de 6 palabras. */
export function minMatch(): number {
  const v = Number(process.env.VIDEOSIGN_MIN_MATCH);
  return v > 0 && v <= 1 ? v : 0.8;
}

/** Tipo real del video por su contenido: WebM/Matroska (EBML) o MP4 (`ftyp`). */
export function sniffVideo(bytes: Buffer): (typeof ALLOWED_VIDEO)[number] | null {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';
  return null;
}

/**
 * Videofirma fase 1: (1) `begin` da una frase aleatoria; (2) el navegador graba al firmante leyéndola y la sube;
 * el video se guarda cifrado, se transcribe con el Whisper configurado y se compara con la frase; (3) al firmar,
 * el adaptador VIDEOFIRMA gasta el reto verificado y sella con RFC 3161 el hash que une documento y video.
 */
@Injectable()
export class VideoSignService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly collab: CollaborationService,
    private readonly transcriber: Transcriber,
  ) {}

  get configured(): boolean {
    return this.transcriber.config !== null;
  }

  async begin(scope: { tenantId: string; signatureRequestId: string; signerId: string }) {
    if (!this.configured) throw new ConflictException({ error: 'VIDEOSIGN_NOT_CONFIGURED', message: 'La videofirma no está configurada (falta VIDEOSIGN_STT_URL)' });
    const row = await this.prisma.videoSignChallenge.create({
      data: { ...scope, phrase: randomPhrase(), expiresAt: new Date(Date.now() + VIDEO_CHALLENGE_TTL_MS) },
    });
    return { challengeId: row.id, phrase: row.phrase, expiresAt: row.expiresAt };
  }

  async upload(scope: { tenantId: string; signatureRequestId: string; signerId: string; challengeId: string; video?: Buffer }) {
    if (!scope.video?.length) throw new BadRequestException('Falta el video');
    if (scope.video.length > VIDEO_MAX_BYTES) throw new BadRequestException('El video pesa más de 40 MB; graba solo la lectura de la frase');
    const mime = sniffVideo(scope.video);
    if (!mime) throw new BadRequestException('El video debe ser WebM o MP4');
    const row = await this.prisma.videoSignChallenge.findFirst({
      where: { id: scope.challengeId, tenantId: scope.tenantId, signatureRequestId: scope.signatureRequestId, signerId: scope.signerId },
    });
    if (!row) throw new NotFoundException('Reto de videofirma no encontrado; pide una frase nueva');
    if (row.verifiedAt || row.consumedAt) throw new ConflictException('Este reto ya se usó; pide una frase nueva');
    if (row.expiresAt.getTime() <= Date.now()) throw new GoneException('La frase venció; pide una nueva');

    const stored = await this.storage.putObject({
      prefix: `evidence/${scope.tenantId}/videofirma`,
      filename: `${scope.signatureRequestId}.${mime === 'video/webm' ? 'webm' : 'mp4'}`,
      bytes: scope.video,
      contentType: mime,
      tenantId: scope.tenantId,
    });
    const { text, model } = await this.transcriber.transcribe(scope.video, mime, `videofirma.${mime === 'video/webm' ? 'webm' : 'mp4'}`);
    const score = phraseMatchScore(row.phrase, text);
    const matched = score >= minMatch();
    await this.prisma.videoSignChallenge.updateMany({
      where: { id: row.id, tenantId: scope.tenantId, verifiedAt: null, consumedAt: null },
      data: {
        videoObjectKey: stored.objectKey,
        videoEnc: stored.enc as unknown as object,
        videoSha256: stored.sha256,
        videoMime: mime,
        transcript: text.slice(0, 2000),
        matchScore: score,
        ...(matched ? { verifiedAt: new Date() } : {}),
      },
    });
    if (!matched) await this.storage.deleteObject(stored.objectKey, scope.tenantId).catch(() => undefined);
    await this.collab.audit({
      signatureRequestId: scope.signatureRequestId,
      actorId: scope.signerId,
      action: matched ? 'VIDEO_SIGN_VERIFIED' : 'VIDEO_SIGN_REJECTED',
      payload: { videoSha256: stored.sha256, matchScore: Number(score.toFixed(3)), model },
      tenantId: scope.tenantId,
    });
    return { matched, score: Number(score.toFixed(3)), transcript: text, threshold: minMatch() };
  }

  /** Gasta un reto verificado (lo llama el adaptador VIDEOFIRMA al firmar). */
  async consume(scope: { tenantId: string; signatureRequestId: string; signerId: string; challengeId?: string }) {
    if (!scope.challengeId) throw new BadRequestException('Falta la videofirma: graba la lectura de la frase antes de firmar');
    const updated = await this.prisma.videoSignChallenge.updateMany({
      where: {
        id: scope.challengeId,
        tenantId: scope.tenantId,
        signatureRequestId: scope.signatureRequestId,
        signerId: scope.signerId,
        verifiedAt: { not: null },
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new ConflictException({ error: 'VIDEO_CHALLENGE_INVALID', message: 'La videofirma no existe, venció, ya se usó o la frase no coincidió' });
    }
    return this.prisma.videoSignChallenge.findFirstOrThrow({ where: { id: scope.challengeId, tenantId: scope.tenantId } });
  }
}
