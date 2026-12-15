import { afterEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn(async () => ({ messageId: 'm-1' }));
vi.mock('nodemailer', () => ({ createTransport: vi.fn(() => ({ sendMail })) }));

import { MailerService } from './mailer.service';

const ENV = ['SMTP_HOST', 'MAIL_FROM', 'MAIL_REPLY_TO'] as const;
afterEach(() => {
  for (const k of ENV) delete process.env[k];
  sendMail.mockClear();
});

describe('MailerService: remitente y Reply-To', () => {
  it('usa MAIL_FROM y agrega Reply-To solo si MAIL_REPLY_TO está definido', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.MAIL_FROM = 'Prestige <no-reply@seguridata.com>';
    const mailer = new MailerService();
    await mailer.send({ to: 'a@example.com', subject: 's', html: '<p>hola</p>' });
    expect(sendMail.mock.calls[0][0]).toMatchObject({ from: 'Prestige <no-reply@seguridata.com>' });
    expect(sendMail.mock.calls[0][0]).not.toHaveProperty('replyTo');

    process.env.MAIL_REPLY_TO = ' soporte@seguridata.com ';
    await mailer.send({ to: 'a@example.com', subject: 's', html: '<p>hola</p>' });
    expect(sendMail.mock.calls[1][0]).toMatchObject({ replyTo: 'soporte@seguridata.com' });
  });
});
