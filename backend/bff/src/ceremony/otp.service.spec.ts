import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OtpService, maskEmail, OTP_MAX_ATTEMPTS } from './otp.service';
import { TotpEnrollmentService } from './totp-enrollment.service';
import { base32Decode, totpAt } from './totp';
import { memoryTable } from './testing/memory-table';

const SCOPE = { tenantId: 't1', signatureRequestId: 'sr-1', signerId: 'maria' };

function setup(opts: { smtp?: boolean; sendFails?: boolean } = {}) {
  const challenges = memoryTable({ attempts: 0, verifiedAt: null, consumedAt: null, codeHash: null });
  const enrollments = memoryTable({ confirmedAt: null, lastUsedStep: null });
  const prisma = { signerOtpChallenge: challenges, totpEnrollment: enrollments };
  const sent: { to: string; html: string }[] = [];
  const mailer = {
    enabled: opts.smtp ?? true,
    send: vi.fn(async (m: { to: string; html: string }) => {
      if (opts.sendFails) throw new Error('SMTP caído');
      sent.push(m);
    }),
  };
  const collab = { audit: vi.fn(async () => ({})) };
  const totp = new TotpEnrollmentService(prisma as never, collab as never);
  const otp = new OtpService(prisma as never, mailer as never, collab as never, totp);
  const codeFromMail = () => /monospace">\s*(\d{6})</.exec(sent.at(-1)!.html)![1];
  return { otp, totp, challenges, enrollments, mailer, sent, collab, codeFromMail };
}

const prevKey = process.env.STORAGE_MASTER_KEY;
beforeAll(() => {
  process.env.STORAGE_MASTER_KEY = randomBytes(32).toString('base64');
});
afterAll(() => {
  if (prevKey === undefined) delete process.env.STORAGE_MASTER_KEY;
  else process.env.STORAGE_MASTER_KEY = prevKey;
});
beforeEach(() => vi.useRealTimers());

describe('OtpService — código por correo', () => {
  it('sin SMTP responde 503 SMTP_NOT_CONFIGURED y no crea retos', async () => {
    const s = setup({ smtp: false });
    await expect(s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' })).rejects.toMatchObject({ status: 503 });
    expect(s.challenges.rows).toHaveLength(0);
  });

  it('envía, verifica y se gasta una sola vez; solo guarda el hash del código', async () => {
    const s = setup();
    const sent = await s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' });
    expect(sent.sentTo).toBe('m•••a@ejemplo.mx');
    const code = s.codeFromMail();
    expect(JSON.stringify(s.challenges.rows)).not.toContain(`"${code}"`);

    const { otpVerificationId } = await s.otp.verifyEmailCode({ ...SCOPE, challengeId: sent.challengeId, code });
    await expect(s.otp.assertUsable({ ...SCOPE, otpVerificationId, channel: 'EMAIL' })).resolves.toBeUndefined();
    await expect(s.otp.consume({ ...SCOPE, otpVerificationId, channel: 'EMAIL' })).resolves.toMatchObject({ channel: 'EMAIL' });
    await expect(s.otp.consume({ ...SCOPE, otpVerificationId, channel: 'EMAIL' })).rejects.toMatchObject({ status: 409 });
  });

  it('la verificación no sirve para otro firmante, otra solicitud u otro canal', async () => {
    const s = setup();
    const sent = await s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' });
    const { otpVerificationId } = await s.otp.verifyEmailCode({ ...SCOPE, challengeId: sent.challengeId, code: s.codeFromMail() });
    await expect(s.otp.consume({ ...SCOPE, signerId: 'juan', otpVerificationId, channel: 'EMAIL' })).rejects.toMatchObject({ status: 409 });
    await expect(s.otp.consume({ ...SCOPE, signatureRequestId: 'sr-2', otpVerificationId, channel: 'EMAIL' })).rejects.toMatchObject({ status: 409 });
    await expect(s.otp.consume({ ...SCOPE, otpVerificationId, channel: 'TOTP' })).rejects.toMatchObject({ status: 409 });
    await expect(s.otp.consume({ ...SCOPE, otpVerificationId: undefined, channel: 'EMAIL' })).rejects.toMatchObject({ status: 403 });
  });

  it('código incorrecto cuenta intentos y bloquea al llegar al tope', async () => {
    const s = setup();
    const sent = await s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' });
    const wrong = s.codeFromMail() === '000000' ? '111111' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) {
      await expect(s.otp.verifyEmailCode({ ...SCOPE, challengeId: sent.challengeId, code: wrong })).rejects.toMatchObject({ status: 403 });
    }
    await expect(s.otp.verifyEmailCode({ ...SCOPE, challengeId: sent.challengeId, code: s.codeFromMail() })).rejects.toMatchObject({ status: 429 });
  });

  it('código vencido responde 410', async () => {
    const s = setup();
    const sent = await s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' });
    s.challenges.rows[0].expiresAt = new Date(Date.now() - 1000);
    await expect(s.otp.verifyEmailCode({ ...SCOPE, challengeId: sent.challengeId, code: s.codeFromMail() })).rejects.toMatchObject({ status: 410 });
  });

  it('no permite reenviar antes de 60 s', async () => {
    const s = setup();
    await s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' });
    await expect(s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' })).rejects.toMatchObject({ status: 429 });
  });

  it('si el correo falla, el reto queda vencido (nadie puede usar un código que no llegó)', async () => {
    const s = setup({ sendFails: true });
    await expect(s.otp.sendEmailCode({ ...SCOPE, email: 'maria@ejemplo.mx', documentTitle: 'Contrato' })).rejects.toMatchObject({ status: 503 });
    expect((s.challenges.rows[0].expiresAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('firmante sin correo → 409', async () => {
    const s = setup();
    await expect(s.otp.sendEmailCode({ ...SCOPE, email: null, documentTitle: 'Contrato' })).rejects.toMatchObject({ status: 409 });
  });

  it('maskEmail oculta el usuario', () => {
    expect(maskEmail('ana.perez@seguridata.com')).toBe('a•••z@seguridata.com');
    expect(maskEmail('x')).toBe('•••');
  });
});

describe('OtpService — TOTP con app autenticadora', () => {
  it('alta → confirmación → código en la firma; el mismo código no se reutiliza', async () => {
    const s = setup();
    const user = { tenantId: 't1', actorId: 'maria', email: 'maria@ejemplo.mx' };
    await expect(s.otp.verifyTotpCode({ ...SCOPE, code: '123456' })).rejects.toMatchObject({ status: 409 });

    const begun = await s.totp.begin(user);
    expect(begun.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    expect(begun.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(s.enrollments.rows)).not.toContain(begun.secret);
    const secret = base32Decode(begun.secret);
    const now = Date.now();
    await expect(s.totp.confirm(user, '000000' === totpAt(secret, now) ? '111111' : '000000')).rejects.toMatchObject({ status: 403 });

    // Confirmación con el paso anterior (ventana ±1) y firma con el actual: el paso avanza.
    await s.totp.confirm(user, totpAt(secret, now - 30_000));
    expect(await s.totp.status(user)).toMatchObject({ enrolled: true });
    const code = totpAt(secret, now);
    const { otpVerificationId } = await s.otp.verifyTotpCode({ ...SCOPE, code });
    await expect(s.otp.consume({ ...SCOPE, otpVerificationId, channel: 'TOTP' })).resolves.toMatchObject({ channel: 'TOTP' });
    await expect(s.otp.verifyTotpCode({ ...SCOPE, code })).rejects.toMatchObject({ status: 403 });
  });

  it('no se puede desactivar sin un código vigente', async () => {
    const s = setup();
    const user = { tenantId: 't1', actorId: 'maria' };
    const begun = await s.totp.begin(user);
    const secret = base32Decode(begun.secret);
    await s.totp.confirm(user, totpAt(secret, Date.now() - 30_000));
    await expect(s.totp.remove(user, '99999x')).rejects.toMatchObject({ status: 403 });
    await expect(s.totp.begin(user)).rejects.toMatchObject({ status: 409 });
    await s.totp.remove(user, totpAt(secret, Date.now()));
    expect(await s.totp.status(user)).toMatchObject({ enrolled: false });
  });
});
