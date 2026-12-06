import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { CreateSignatureRequestDto, MultilateralBeginDto, SignActionDto, multilateralFrom } from './dto';
import { PublicSignController } from './public-sign.controller';
import { SignatureRequestsController } from './signature-requests.controller';

/** Las opciones del ValidationPipe global: whitelist + forbidNonWhitelisted (un campo extra => 400). */
const PIPE = { whitelist: true, forbidNonWhitelisted: true };
const errorsOf = async (cls: new () => object, plain: Record<string, unknown>) =>
  (await validate(plainToInstance(cls, plain), PIPE)).map((e) => e.property);

const signBody = { method: 'MULTILATERAL', multilateralPkcs7: 'UEtDUzc=' };

describe('SignActionDto — MULTILATERAL', () => {
  it('acepta el método y el PKCS#7 en base64', async () => {
    expect(await errorsOf(SignActionDto, signBody)).toEqual([]);
  });

  it('acepta MULTILATERAL sin PKCS#7: puede retomar una firma ya registrada', async () => {
    expect(await errorsOf(SignActionDto, { method: 'MULTILATERAL' })).toEqual([]);
  });

  it('rechaza un PKCS#7 de más de 22000 caracteres o que no es base64', async () => {
    expect(await errorsOf(SignActionDto, { ...signBody, multilateralPkcs7: 'A'.repeat(22_001) })).toContain('multilateralPkcs7');
    expect(await errorsOf(SignActionDto, { ...signBody, multilateralPkcs7: 'no es base64 !!' })).toContain('multilateralPkcs7');
  });

  it('la llave, la contraseña y el certificado ya no existen en el DTO: mandarlos es un 400', async () => {
    for (const field of ['multilateralPrivateKey', 'multilateralPassword', 'multilateralCertificate']) {
      expect(await errorsOf(SignActionDto, { ...signBody, [field]: 'x' }), field).toContain(field);
    }
  });
});

describe('MultilateralBeginDto', () => {
  it('acepta un certificado en base64', async () => {
    expect(await errorsOf(MultilateralBeginDto, { certificate: 'Q0VSVA==' })).toEqual([]);
  });

  it('exige el certificado, en base64 y de hasta 22000 caracteres', async () => {
    expect(await errorsOf(MultilateralBeginDto, {})).toContain('certificate');
    expect(await errorsOf(MultilateralBeginDto, { certificate: 'no es base64 !!' })).toContain('certificate');
    expect(await errorsOf(MultilateralBeginDto, { certificate: 'A'.repeat(22_001) })).toContain('certificate');
  });

  it('no admite llave ni contraseña', async () => {
    expect(await errorsOf(MultilateralBeginDto, { certificate: 'Q0VSVA==', privateKey: 'x', password: 'y' })).toEqual(['privateKey', 'password']);
  });
});

describe('CreateSignatureRequestDto — MULTILATERAL', () => {
  it('acepta MULTILATERAL en la lista de métodos', async () => {
    const dto = plainToInstance(CreateSignatureRequestDto, { documentId: 'doc-1', methods: ['MULTILATERAL'], signers: [{ signerId: 'maria' }] });
    expect(await validate(dto, PIPE)).toEqual([]);
  });
});

describe('multilateralFrom', () => {
  it('devuelve el PKCS#7 cuando viene y undefined cuando no', () => {
    expect(multilateralFrom(signBody as never)).toEqual({ pkcs7: 'UEtDUzc=' });
    expect(multilateralFrom({ method: 'MULTILATERAL' } as never)).toBeUndefined();
  });
});

describe('controladores — reenvían solo el PKCS#7 y piden el hash', () => {
  it('el controlador interno manda `multilateral: { pkcs7 }`', async () => {
    const signatureRequests = { sign: vi.fn(async () => ({ status: 'FIRMADO' })) };
    const ctrl = new SignatureRequestsController(signatureRequests as never, {} as never);
    await ctrl.sign('sr-1', signBody as never, { actorId: 'maria', tenantId: 'seguridata' } as never, '1.2.3.4', 'ua', undefined);
    const sent = (signatureRequests.sign.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(sent.multilateral).toEqual({ pkcs7: 'UEtDUzc=' });
    expect(Object.keys(sent).join()).not.toMatch(/privateKey|password|Certificate/);
  });

  it('el controlador interno pide el hash con el firmante y el tenant de la sesión', async () => {
    const signatureRequests = { beginMultilateral: vi.fn(async () => ({ hash: 'ab'.repeat(32) })) };
    const ctrl = new SignatureRequestsController(signatureRequests as never, {} as never);
    const out = await ctrl.multilateralBegin('sr-1', { certificate: 'Q0VSVA==' }, { actorId: 'maria', tenantId: 'seguridata' } as never);
    expect(out).toEqual({ hash: 'ab'.repeat(32) });
    expect(signatureRequests.beginMultilateral).toHaveBeenCalledWith('sr-1', { signerId: 'maria', certificate: 'Q0VSVA==' }, 'seguridata');
  });

  const publicSetup = (beginImpl: () => Promise<unknown> = async () => ({ hash: 'ab'.repeat(32) })) => {
    const links = {
      resolve: vi.fn(async () => ({ purpose: 'sign', signatureRequestId: 'sr-1', signerId: 'ana' })),
      consume: vi.fn(async () => undefined),
      recordFailure: vi.fn(async () => undefined),
    };
    const signatureRequests = {
      signFromPublicLink: vi.fn(async () => ({ status: 'FIRMADO', signedAt: null, requestStatus: 'EN_FIRMA', pendingSteps: [] })),
      beginMultilateralFromPublicLink: vi.fn(beginImpl),
    };
    return { links, signatureRequests, ctrl: new PublicSignController(links as never, signatureRequests as never, {} as never, {} as never) };
  };

  it('el portal público manda `multilateral: { pkcs7 }` al firmar', async () => {
    const { ctrl, signatureRequests } = publicSetup();
    await ctrl.sign('tok', { ...signBody, consentAccepted: true } as never, '1.2.3.4', 'ua', undefined);
    const sent = (signatureRequests.signFromPublicLink.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(sent.multilateral).toEqual({ pkcs7: 'UEtDUzc=' });
  });

  it('el portal público pide el hash con el firmante del enlace y NO consume el enlace', async () => {
    const { ctrl, links, signatureRequests } = publicSetup();
    const out = await ctrl.multilateralBegin('tok', { certificate: 'Q0VSVA==' });
    expect(out).toEqual({ hash: 'ab'.repeat(32) });
    expect(signatureRequests.beginMultilateralFromPublicLink).toHaveBeenCalledWith('sr-1', { signerId: 'ana', certificate: 'Q0VSVA==' });
    expect(links.consume).not.toHaveBeenCalled();
  });

  it('un enlace que no sirve para firmar no permite pedir el hash', async () => {
    const { ctrl, links, signatureRequests } = publicSetup();
    links.resolve.mockResolvedValueOnce({ purpose: 'view', signatureRequestId: 'sr-1', signerId: 'ana' });
    await expect(ctrl.multilateralBegin('tok', { certificate: 'Q0VSVA==' })).rejects.toMatchObject({ status: 400 });
    expect(signatureRequests.beginMultilateralFromPublicLink).not.toHaveBeenCalled();
  });

  it('un error del servicio se relanza y no consume el enlace', async () => {
    const { ctrl, links } = publicSetup(async () => {
      throw Object.assign(new Error('x'), { status: 409 });
    });
    await expect(ctrl.multilateralBegin('tok', { certificate: 'Q0VSVA==' })).rejects.toThrow();
    expect(links.consume).not.toHaveBeenCalled();
  });
});
