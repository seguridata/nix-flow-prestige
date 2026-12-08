import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { SignCommand, SignResult, SignerAdapter } from './signer-adapter';
import { VideoSignService } from '../ceremony/video/video-sign.service';
import { requestTimestamp } from './tsa/rfc3161';

/**
 * VIDEOFIRMA (fase 1) — el firmante leyó en cámara una frase aleatoria; el video quedó cifrado, transcrito y
 * comparado (ver `VideoSignService`). Aquí se gasta ese reto, se calcula el hash que une documento, video y frase,
 * y se sella con RFC 3161 (TSA configurada). La constancia NOM-151 del video queda para cuando exista el cliente
 * del servicio NOM-151 de SeguriData.
 */
@Injectable()
export class VideoSignerAdapter implements SignerAdapter {
  readonly method = 'VIDEOFIRMA' as const;
  private readonly log = new Logger(VideoSignerAdapter.name);

  constructor(private readonly video: VideoSignService) {}

  capabilities() {
    return this.video.configured
      ? { configured: true, reason: 'Frase aleatoria leída en cámara, transcrita con Whisper propio y sellada con RFC 3161.' }
      : { configured: false, reason: 'Falta VIDEOSIGN_STT_URL (servicio de transcripción compatible con Whisper).' };
  }

  async sign(command: SignCommand): Promise<SignResult> {
    const challenge = await this.video.consume({
      tenantId: command.tenantId,
      signatureRequestId: command.signatureRequestId,
      signerId: command.signerId,
      challengeId: command.videoChallengeId,
    });
    const signatureHash = createHash('sha256')
      .update(`videofirma|${command.documentHash}|${challenge.videoSha256}|${challenge.phrase}`)
      .digest('hex');
    let timestamp: { provider: string; token: string; tokenHash: string; issuedAt: string } | undefined;
    try {
      const ts = await requestTimestamp(Buffer.from(signatureHash, 'hex'));
      if (ts) {
        timestamp = {
          provider: ts.tsaUrl,
          token: ts.token.toString('base64'),
          tokenHash: createHash('sha256').update(ts.token).digest('hex'),
          issuedAt: new Date(ts.info.genTime).toISOString(),
        };
      }
    } catch (error) {
      this.log.warn(`Videofirma sin sello RFC 3161 (TSA no disponible): ${(error as Error).message}`);
    }
    return {
      algorithm: 'SHA-256(documento|video|frase) + RFC 3161',
      provider: 'videofirma',
      signatureHash,
      proofs: [
        {
          kind: 'VIDEO_SIGNATURE',
          objectKey: challenge.videoObjectKey ?? undefined,
          enc: challenge.videoEnc ?? undefined,
          sha256: challenge.videoSha256 ?? undefined,
          data: {
            format: 'prestige-videofirma/v1',
            bindingRule: 'sha256(utf8("videofirma|" + documentHash + "|" + videoSha256 + "|" + phrase))',
            documentHash: command.documentHash,
            videoSha256: challenge.videoSha256,
            videoMime: challenge.videoMime,
            phrase: challenge.phrase,
            transcript: challenge.transcript,
            matchScore: challenge.matchScore,
            recordedAt: challenge.verifiedAt?.toISOString(),
            timestamp,
            nom151: 'pendiente: sin cliente del servicio NOM-151',
          },
        },
      ],
    };
  }
}
