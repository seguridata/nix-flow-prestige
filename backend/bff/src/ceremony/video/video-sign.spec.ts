import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoSignService, sniffVideo } from './video-sign.service';
import { Transcriber, transcriberConfig } from './transcriber';
import { normalizeWords, phraseMatchScore, randomPhrase } from './phrase';
import { VideoSignerAdapter } from '../../signing/video.adapter';
import { memoryTable } from '../testing/memory-table';

const SCOPE = { tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' };
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 1)]);

/** Servidor HTTP local con la misma API `/v1/audio/transcriptions` que speaches/faster-whisper. */
let server: Server;
let reply: (body: string) => { status: number; json?: unknown };
const received: { auth?: string; body: string }[] = [];
const prevEnv = { ...process.env };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      received.push({ auth: req.headers.authorization, body });
      if (req.url !== '/v1/audio/transcriptions' || req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      const r = reply(body);
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.VIDEOSIGN_STT_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.env.VIDEOSIGN_STT_API_KEY = 'clave-de-prueba';
});
afterAll(async () => {
  process.env = prevEnv;
  await new Promise((ok) => server.close(ok));
});
beforeEach(() => {
  received.length = 0;
});

function setup() {
  const challenges = memoryTable({ verifiedAt: null, consumedAt: null, videoObjectKey: null });
  const storage = {
    putObject: vi.fn(async () => ({ objectKey: 'evidence/t1/videofirma/obj', enc: { v: 1 }, sha256: 'f'.repeat(64) })),
    deleteObject: vi.fn(async () => undefined),
  };
  const collab = { audit: vi.fn(async () => ({})) };
  const svc = new VideoSignService({ videoSignChallenge: challenges } as never, storage as never, collab as never, new Transcriber());
  return { svc, challenges, storage, collab };
}

describe('frase de videofirma', () => {
  it('genera 6 palabras y compara sin acentos ni puntuación, en orden', () => {
    const phrase = randomPhrase();
    expect(phrase.split(' ')).toHaveLength(6);
    expect(normalizeWords('¡Árbol, CAMIÓN!')).toEqual(['arbol', 'camion']);
    expect(phraseMatchScore('uno dos tres cuatro cinco seis', 'Uno, dos, tres, cuatro, cinco y seis.')).toBe(1);
    expect(phraseMatchScore('uno dos tres cuatro cinco seis', 'seis cinco cuatro')).toBeLessThan(0.5);
  });

  it('reconoce WebM y MP4 por contenido, no por nombre', () => {
    expect(sniffVideo(WEBM)).toBe('video/webm');
    expect(sniffVideo(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]))).toBe('video/mp4');
    expect(sniffVideo(Buffer.from('%PDF-1.7'))).toBeNull();
  });

  it('sin VIDEOSIGN_STT_URL no hay configuración', () => {
    expect(transcriberConfig({})).toBeNull();
    expect(transcriberConfig({ VIDEOSIGN_STT_URL: 'http://stt:8000/' })).toMatchObject({ url: 'http://stt:8000', language: 'es' });
  });
});

describe('VideoSignService + VideoSignerAdapter', () => {
  it('frase leída → verificado → la firma gasta el reto una vez y deja la prueba ligada al documento', async () => {
    const s = setup();
    const { challengeId, phrase } = await s.svc.begin(SCOPE);
    reply = () => ({ status: 200, json: { text: `  ${phrase.toUpperCase()}.  ` } });
    const up = await s.svc.upload({ ...SCOPE, challengeId, video: WEBM });
    expect(up).toMatchObject({ matched: true, score: 1 });
    // Llega multipart con el modelo, el idioma y la llave del servidor propio.
    expect(received[0].auth).toBe('Bearer clave-de-prueba');
    expect(received[0].body).toContain('name="language"');
    expect(received[0].body).toContain('Systran/faster-whisper-small');

    const prevTsa = process.env.TSA_URL;
    delete process.env.TSA_URL;
    const adapter = new VideoSignerAdapter(s.svc);
    const res = await adapter.sign({ method: 'VIDEOFIRMA', ...SCOPE, documentId: 'd1', documentHash: 'a'.repeat(64), videoChallengeId: challengeId });
    if (prevTsa !== undefined) process.env.TSA_URL = prevTsa;
    expect(res.signatureHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.proofs?.[0]).toMatchObject({
      kind: 'VIDEO_SIGNATURE',
      objectKey: 'evidence/t1/videofirma/obj',
      data: { phrase, documentHash: 'a'.repeat(64), videoSha256: 'f'.repeat(64) },
    });
    await expect(
      adapter.sign({ method: 'VIDEOFIRMA', ...SCOPE, documentId: 'd1', documentHash: 'a'.repeat(64), videoChallengeId: challengeId }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('si la transcripción no coincide no se verifica y el video se borra', async () => {
    const s = setup();
    const { challengeId } = await s.svc.begin(SCOPE);
    reply = () => ({ status: 200, json: { text: 'otra cosa completamente distinta' } });
    const up = await s.svc.upload({ ...SCOPE, challengeId, video: WEBM });
    expect(up.matched).toBe(false);
    expect(s.storage.deleteObject).toHaveBeenCalledWith('evidence/t1/videofirma/obj', 't1');
    await expect(s.svc.consume({ ...SCOPE, challengeId })).rejects.toMatchObject({ status: 409 });
  });

  it('si el servidor de transcripción falla responde 503 y el reto sigue sin verificar', async () => {
    const s = setup();
    const { challengeId } = await s.svc.begin(SCOPE);
    reply = () => ({ status: 500, json: { error: 'boom' } });
    await expect(s.svc.upload({ ...SCOPE, challengeId, video: WEBM })).rejects.toMatchObject({ status: 503 });
    expect(s.challenges.rows[0].verifiedAt).toBeNull();
  });

  it('rechaza un archivo que no es video y un reto de otro firmante', async () => {
    const s = setup();
    const { challengeId } = await s.svc.begin(SCOPE);
    await expect(s.svc.upload({ ...SCOPE, challengeId, video: Buffer.from('%PDF-1.7 no') })).rejects.toMatchObject({ status: 400 });
    await expect(s.svc.upload({ ...SCOPE, signerId: 'juan', challengeId, video: WEBM })).rejects.toMatchObject({ status: 404 });
  });
});
