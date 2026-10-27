import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { CreateSignatureRequestDto, SignActionDto, multilateralFrom } from './dto';
import { PublicSignController } from './public-sign.controller';
import { SignatureRequestsController } from './signature-requests.controller';

const valid = {
  method: 'MULTILATERAL',
  multilateralCertificate: 'Q0VSVA==',
  multilateralPrivateKey: 'S0VZ',
  multilateralPassword: 'clave',
};

const errorsFor = async (plain: Record<string, unknown>) =>
  (await validate(plainToInstance(SignActionDto, plain))).map((e) => e.property);

describe('SignActionDto — MULTILATERAL', () => {
  it('acepta el método y los tres campos del material', async () => {
    expect(await errorsFor(valid)).toEqual([]);
  });

  it('rechaza una contraseña de más de 256 caracteres', async () => {
    expect(await errorsFor({ ...valid, multilateralPassword: 'x'.repeat(257) })).toContain('multilateralPassword');
  });

  it('rechaza un certificado o una llave de más de 22000 caracteres en base64', async () => {
    expect(await errorsFor({ ...valid, multilateralCertificate: 'A'.repeat(22_001) })).toContain('multilateralCertificate');
    expect(await errorsFor({ ...valid, multilateralPrivateKey: 'A'.repeat(22_001) })).toContain('multilateralPrivateKey');
  });

  it('rechaza valores que no son base64 en certificado y llave', async () => {
    expect(await errorsFor({ ...valid, multilateralCertificate: 'no es base64 !!' })).toContain('multilateralCertificate');
  });
});

describe('CreateSignatureRequestDto — MULTILATERAL', () => {
  it('acepta MULTILATERAL en la lista de métodos', async () => {
    const dto = plainToInstance(CreateSignatureRequestDto, {
      documentId: 'doc-1',
      methods: ['MULTILATERAL'],
      signers: [{ signerId: 'maria' }],
    });
    expect(await validate(dto)).toEqual([]);
  });
});

describe('multilateralFrom', () => {
  it('arma el objeto cuando vienen certificado y llave', () => {
    expect(multilateralFrom(valid as never)).toEqual({ certificate: 'Q0VSVA==', privateKey: 'S0VZ', password: 'clave' });
  });

  it('devuelve undefined si falta certificado o llave', () => {
    expect(multilateralFrom({ method: 'MULTILATERAL' } as never)).toBeUndefined();
    expect(multilateralFrom({ method: 'MULTILATERAL', multilateralCertificate: 'Q0VSVA==' } as never)).toBeUndefined();
  });
});

describe('controladores — reenvían el material al servicio', () => {
  it('el controlador interno lo manda como `multilateral` y no filtra los campos planos', async () => {
    const signatureRequests = { sign: vi.fn(async () => ({ status: 'FIRMADO' })) };
    const ctrl = new SignatureRequestsController(signatureRequests as never, {} as never);
    await ctrl.sign('sr-1', valid as never, { actorId: 'maria', tenantId: 'seguridata' } as never, '1.2.3.4', 'ua', undefined);
    const sent = (signatureRequests.sign.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(sent.multilateral).toEqual({ certificate: 'Q0VSVA==', privateKey: 'S0VZ', password: 'clave' });
    expect(sent).not.toHaveProperty('multilateralPrivateKey');
    expect(sent).not.toHaveProperty('multilateralPassword');
  });

  it('el portal público lo manda como `multilateral`', async () => {
    const links = {
      resolve: vi.fn(async () => ({ purpose: 'sign', signatureRequestId: 'sr-1', signerId: 'ana' })),
      consume: vi.fn(async () => undefined),
    };
    const signatureRequests = {
      signFromPublicLink: vi.fn(async () => ({ status: 'FIRMADO', signedAt: null, requestStatus: 'EN_FIRMA' })),
    };
    const ctrl = new PublicSignController(links as never, signatureRequests as never, {} as never, {} as never);
    await ctrl.sign('tok', { ...valid, consentAccepted: true } as never, '1.2.3.4', 'ua', undefined);
    const sent = (signatureRequests.signFromPublicLink.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(sent.multilateral).toEqual({ certificate: 'Q0VSVA==', privateKey: 'S0VZ', password: 'clave' });
    expect(sent).not.toHaveProperty('multilateralPrivateKey');
  });
});
