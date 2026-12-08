import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

export interface TranscriberConfig {
  url: string;
  model: string;
  apiKey?: string;
  language: string;
  timeoutMs: number;
}

/** Configuración del servicio de transcripción; `null` si no hay URL (la videofirma queda no disponible). */
export function transcriberConfig(env: NodeJS.ProcessEnv = process.env): TranscriberConfig | null {
  const url = env.VIDEOSIGN_STT_URL?.trim();
  if (!url) return null;
  return {
    url: url.replace(/\/+$/, ''),
    model: env.VIDEOSIGN_STT_MODEL?.trim() || 'Systran/faster-whisper-small',
    apiKey: env.VIDEOSIGN_STT_API_KEY?.trim() || undefined,
    language: env.VIDEOSIGN_STT_LANGUAGE?.trim() || 'es',
    timeoutMs: Number(env.VIDEOSIGN_STT_TIMEOUT_MS) > 0 ? Number(env.VIDEOSIGN_STT_TIMEOUT_MS) : 120_000,
  };
}

/**
 * Cliente de transcripción con la API `POST /v1/audio/transcriptions` (multipart: file, model, language,
 * response_format=json → `{ text }`). Es la interfaz de Whisper que implementan los servidores abiertos que se
 * hospedan en casa (speaches / faster-whisper-server, LocalAI, vLLM); no se envía el video a terceros salvo que
 * la URL configurada apunte a uno.
 */
@Injectable()
export class Transcriber {
  private readonly log = new Logger(Transcriber.name);

  get config(): TranscriberConfig | null {
    return transcriberConfig();
  }

  async transcribe(media: Buffer, mime: string, filename: string): Promise<{ text: string; model: string }> {
    const cfg = this.config;
    if (!cfg) throw new ServiceUnavailableException('La transcripción de videofirma no está configurada (VIDEOSIGN_STT_URL)');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(media)], { type: mime }), filename);
    form.append('model', cfg.model);
    form.append('language', cfg.language);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    let res: Response;
    try {
      res = await fetch(`${cfg.url}/v1/audio/transcriptions`, {
        method: 'POST',
        body: form,
        headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
    } catch (error) {
      this.log.warn(`Transcripción no disponible: ${(error as Error).message}`);
      throw new ServiceUnavailableException({ error: 'STT_UNAVAILABLE', message: 'El servicio de transcripción no respondió; intenta de nuevo' });
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      this.log.warn(`Transcripción respondió ${res.status}: ${detail}`);
      throw new ServiceUnavailableException({ error: 'STT_FAILED', message: `El servicio de transcripción respondió ${res.status}` });
    }
    const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
    if (!body || typeof body.text !== 'string') {
      throw new ServiceUnavailableException({ error: 'STT_BAD_RESPONSE', message: 'El servicio de transcripción no devolvió texto' });
    }
    return { text: body.text.trim(), model: cfg.model };
  }
}
