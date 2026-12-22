/* eslint-disable @typescript-eslint/no-explicit-any */
import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnboardingService } from './onboarding.service';

const JPG = Buffer.from('jpg-bytes');

function make(row: Record<string, unknown> = {}, accounts?: any, taken: string[] = []) {
  const current = {
    id: 'ob1',
    tenantId: 'acme',
    status: 'DATOS',
    biometricConsentAt: new Date(),
    ineFront: null,
    ineBack: null,
    ineHash: null,
    ineOcr: null,
    selfie: null,
    requestedBy: 'solicita',
    correctionItems: [],
    ...row,
  };
  const prisma = {
    onboardingCase: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async ({ where }: any) => (taken.includes(where?.username?.equals) ? 1 : 0)),
      findFirst: vi.fn(async ({ where }: any) => (where.tenantId === current.tenantId ? current : null)),
      create: vi.fn(async ({ data }: any) => ({ id: 'ob1', ...data })),
      update: vi.fn(async ({ data }: any) => ({ ...current, ...data })),
      delete: vi.fn(async () => current),
    },
    tenantMembership: { count: vi.fn(async () => 0), deleteMany: vi.fn(async () => ({ count: 1 })) },
  };
  const storage = {
    putObject: vi.fn(async ({ prefix, filename }: any) => ({
      objectKey: `${prefix}/2026-10-01/uuid-${filename}`,
      sha256: 'h'.repeat(64),
      sizeBytes: 3,
      enc: {},
    })),
    getObject: vi.fn(async () => JPG),
    deleteObject: vi.fn(async () => undefined),
  };
  const collab = { audit: vi.fn(async () => undefined), notify: vi.fn(async () => undefined) };
  const ocr = { recognizeIne: vi.fn(async () => ({ engine: 't', fields: {} })) };
  const biometrics = { analyze: vi.fn(async () => ({ livenessOk: true })), kind: 'noop' };
  const svc = new OnboardingService(
    prisma as any,
    collab as any,
    {} as any,
    storage as any,
    { emit: vi.fn() } as any,
    ocr as any,
    {} as any,
    biometrics as any,
    accounts,
  );
  return { svc, prisma, storage, ocr, biometrics, collab };
}

const ACTOR = { actorId: 'u1' };

describe('OnboardingService: sin tenant por defecto', () => {
  it('list filtra por el tenant recibido', async () => {
    const { svc, prisma } = make();
    await svc.list('acme');
    expect((prisma.onboardingCase.findMany.mock.calls[0] as any)[0].where).toEqual({ tenantId: 'acme' });
  });

  it('create sin tenantId se rechaza (antes caía en "seguridata")', async () => {
    const { svc, prisma } = make();
    await expect(
      svc.create({ fullName: 'Ana', email: 'a@x.mx', requestedBy: 'u1', biometricConsent: true } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.onboardingCase.create).not.toHaveBeenCalled();
  });

  it('create guarda el tenant recibido', async () => {
    const { svc, prisma } = make();
    await svc.create({ tenantId: 'acme', fullName: 'Ana', email: 'a@x.mx', requestedBy: 'u1', biometricConsent: true });
    expect((prisma.onboardingCase.create.mock.calls[0] as any)[0].data.tenantId).toBe('acme');
  });
});

describe('OnboardingService: claves de storage con tenant', () => {
  it('INE y selfie se guardan bajo onboarding/<tenant>/...', async () => {
    const { svc, storage, prisma } = make();
    await svc.attachIne('ob1', { front: JPG, back: JPG, tenantId: 'acme', ...ACTOR });
    const prefixes = storage.putObject.mock.calls.map((c: any) => c[0].prefix);
    expect(prefixes).toEqual(['onboarding/acme/ine', 'onboarding/acme/ine']);
    const saved = (prisma.onboardingCase.update.mock.calls[0] as any)[0].data;
    expect(saved.ineFront.key).toMatch(/^onboarding\/acme\/ine\//);

    await svc.captureLiveness('ob1', { selfie: Buffer.alloc(3000), tenantId: 'acme', ...ACTOR } as any);
    expect(storage.putObject.mock.calls.at(-1)![0].prefix).toBe('onboarding/acme/selfie');
  });

  it('compatibilidad: una INE guardada con la clave ANTIGUA (onboarding/ine/...) se sigue leyendo', async () => {
    // Hermética: un .env local con STORAGE_REQUIRE_TENANT_AAD=true (lo carga @prisma/client) no debe cambiar el resultado.
    vi.stubEnv('STORAGE_REQUIRE_TENANT_AAD', 'false');
    const legacy = { key: 'onboarding/ine/2026-09-01/uuid-ob1-frente.jpg', sha256: 'h', size: 3, enc: {} };
    const { svc, storage } = make({ ineFront: legacy, ineBack: { ...legacy, key: 'onboarding/ine/2026-09-01/uuid-ob1-reverso.jpg' } });
    // Sólo llega el reverso nuevo: el frente viejo se lee del storage para el OCR.
    await svc.attachIne('ob1', { back: JPG, tenantId: 'acme', ...ACTOR });
    expect(storage.getObject).toHaveBeenCalledWith(legacy.key, legacy.enc, 'acme');
    vi.unstubAllEnvs();
  });

  it('defensa en profundidad: una referencia con clave de OTRO tenant no se lee', async () => {
    const foreign = { key: 'onboarding/otro/ine/2026-09-01/uuid-x.jpg', sha256: 'h', size: 3, enc: {} };
    const { svc, storage, ocr } = make({ ineFront: foreign });
    await svc.attachIne('ob1', { back: JPG, tenantId: 'acme', ...ACTOR });
    expect(storage.getObject).not.toHaveBeenCalled();
    // El OCR registra el error en vez de procesar el archivo ajeno.
    expect(ocr.recognizeIne).not.toHaveBeenCalled();
  });

  it('otro tenant no puede operar el alta (404)', async () => {
    const { svc } = make();
    await expect(svc.attachIne('ob1', { front: JPG, tenantId: 'otro', ...ACTOR })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OnboardingService: usuario de acceso del alta', () => {
  const maya = {
    tenantId: 'acme',
    fullName: 'Maya Pamela Perez Flores',
    givenNames: 'Maya Pamela',
    lastName: 'Perez',
    secondLastName: 'Flores',
    email: 'Maya@X.mx',
    requestedBy: 'u1',
    biometricConsent: true,
  };
  const keycloak = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    usernameExists: vi.fn(async () => false),
    createUser: vi.fn(async () => ({ id: 'kc-1' })),
    disableUser: vi.fn(async () => undefined),
    deleteUser: vi.fn(async () => undefined),
    ...over,
  });

  it('crea la cuenta con el usuario calculado y lo guarda junto al alta', async () => {
    const kc = keycloak();
    const { svc, prisma } = make({}, kc);
    const view: any = await svc.create(maya);
    expect(kc.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'mperez', email: 'maya@x.mx', firstName: 'Maya Pamela', lastName: 'Perez Flores', tenant: 'acme' }),
    );
    const saved = (prisma.onboardingCase.create.mock.calls[0] as any)[0].data;
    expect(saved).toMatchObject({ username: 'mperez', accountId: 'kc-1' });
    expect(view.username).toBe('mperez');
    expect(view).not.toHaveProperty('accountId');
  });

  it('si el usuario ya existe en Keycloak usa la inicial del segundo nombre', async () => {
    const kc = keycloak({ usernameExists: vi.fn(async (u: string) => u === 'mperez') });
    const { svc } = make({}, kc);
    expect(((await svc.create(maya)) as any).username).toBe('pperez');
  });

  it('si el usuario ya está en otra alta usa el siguiente candidato', async () => {
    const { svc } = make({}, undefined, ['mperez']);
    expect(((await svc.create(maya)) as any).username).toBe('pperez');
  });

  it('pierde la carrera en Keycloak (409 por usuario): reintenta con el siguiente', async () => {
    const { AccountConflictError } = await import('./keycloak-admin.service');
    const createUser = vi
      .fn()
      .mockRejectedValueOnce(new AccountConflictError('username'))
      .mockResolvedValueOnce({ id: 'kc-2' });
    const { svc } = make({}, keycloak({ createUser }));
    expect(((await svc.create(maya)) as any).username).toBe('pperez');
  });

  it('correo ya registrado en Keycloak: 409 claro y sin alta', async () => {
    const { AccountConflictError } = await import('./keycloak-admin.service');
    const createUser = vi.fn(async () => {
      throw new AccountConflictError('email');
    });
    const { svc, prisma } = make({}, keycloak({ createUser }));
    await expect(svc.create(maya)).rejects.toMatchObject({ response: { error: 'ACCOUNT_EMAIL_EXISTS' } });
    expect(prisma.onboardingCase.create).not.toHaveBeenCalled();
  });

  it('si el alta no se guarda, la cuenta recién creada se borra', async () => {
    const kc = keycloak();
    const { svc, prisma } = make({}, kc);
    prisma.onboardingCase.create.mockRejectedValueOnce(new Error('db'));
    await expect(svc.create(maya)).rejects.toThrow('db');
    expect(kc.deleteUser).toHaveBeenCalledWith('kc-1');
  });

  it('sin creación de cuentas configurada: solo reserva el usuario', async () => {
    const kc = keycloak({ enabled: false });
    const { svc, prisma } = make({}, kc);
    await svc.create(maya);
    expect(kc.createUser).not.toHaveBeenCalled();
    expect((prisma.onboardingCase.create.mock.calls[0] as any)[0].data).toMatchObject({ username: 'mperez', accountId: null });
  });

  it('rechazar el alta deshabilita la cuenta y lo audita', async () => {
    const kc = keycloak();
    const { svc, collab } = make({ accountId: 'kc-1', username: 'mperez' }, kc);
    await svc.reject('ob1', { actorId: 'rh', tenantId: 'acme', notes: 'La INE no es de la persona' });
    expect(kc.disableUser).toHaveBeenCalledWith('kc-1');
    expect(collab.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'ACCOUNT_DISABLED' }));
  });

  it('revocar una identidad habilitada la rechaza, deshabilita la cuenta y deja el estado previo en la auditoría', async () => {
    const kc = keycloak();
    const { svc, prisma, collab } = make({ status: 'HABILITADO', enabledSignerId: 'sig-1', accountId: 'kc-1', username: 'mperez' }, kc);
    await svc.reject('ob1', { actorId: 'rh', tenantId: 'acme', notes: 'Firma revocada por RH' });
    expect((prisma.onboardingCase.update.mock.calls[0] as any)[0].data.status).toBe('RECHAZADO');
    expect(kc.disableUser).toHaveBeenCalledWith('kc-1');
    expect(collab.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ONBOARDING_REJECTED', payload: expect.objectContaining({ previousStatus: 'HABILITADO' }) }),
    );
  });

  it('si Keycloak no responde al rechazar, el rechazo igual se guarda', async () => {
    const disableUser = vi.fn(async () => {
      throw new Error('caído');
    });
    const { svc, prisma } = make({ accountId: 'kc-1', username: 'mperez' }, keycloak({ disableUser }));
    await expect(svc.reject('ob1', { actorId: 'rh', tenantId: 'acme', notes: 'La INE no es de la persona' })).resolves.toBeTruthy();
    expect((prisma.onboardingCase.update.mock.calls[0] as any)[0].data.status).toBe('RECHAZADO');
  });
});

const REF = (key: string) => ({ key, sha256: 'h'.repeat(64), size: 3, enc: {} });
const kcAccounts = () => ({
  enabled: true,
  updateUser: vi.fn(async () => undefined),
  deleteUser: vi.fn(async () => undefined),
  disableUser: vi.fn(async () => undefined),
});

describe('OnboardingService: corregir datos del alta', () => {
  it('cambia solo lo que llega, normaliza y audita los nombres de campo sin valores', async () => {
    const { svc, prisma, collab } = make({ fullName: 'Ana Ruiz', email: 'ana@x.mx', curp: null, rfc: null, kind: 'EMPLEADO' });
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: ' ANA.R@X.MX ', rfc: 'ruaa800101xx1', fullName: 'Ana Ruiz' });
    const data = (prisma.onboardingCase.update as any).mock.calls[0][0].data;
    expect(data).toEqual({ email: 'ana.r@x.mx', rfc: 'RUAA800101XX1' });
    const audit = (collab.audit as any).mock.calls.at(-1)[0];
    expect(audit.action).toBe('ONBOARDING_UPDATED');
    expect(audit.payload.fields).toEqual(['email', 'rfc']);
    expect(JSON.stringify(audit.payload)).not.toContain('ana.r@x.mx');
  });

  it('sin cambios no escribe ni audita', async () => {
    const { svc, prisma, collab } = make({ fullName: 'Ana Ruiz', email: 'ana@x.mx' });
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, fullName: 'Ana  Ruiz', email: 'ana@x.mx' });
    expect(prisma.onboardingCase.update).not.toHaveBeenCalled();
    expect(collab.audit).not.toHaveBeenCalled();
  });

  it('cadena vacía borra CURP o RFC', async () => {
    const { svc, prisma } = make({ curp: 'RUAA800101MDFZZN09' });
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, curp: '  ' });
    expect((prisma.onboardingCase.update as any).mock.calls[0][0].data).toEqual({ curp: null });
  });

  it('cambiar nombre o CURP de una INE verificada anula la verificación', async () => {
    const { svc, prisma, collab } = make({ fullName: 'Ana Ruiz', ineVerified: true, ineCheck: { ok: true } });
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, fullName: 'Ana María Ruiz Soto' });
    const data = (prisma.onboardingCase.update as any).mock.calls[0][0].data;
    expect(data.ineVerified).toBe(false);
    expect(data.ineCheck).toBeDefined();
    expect((collab.audit as any).mock.calls.at(-1)[0].payload.ineVerificationReset).toBe(true);
  });

  it('cambiar solo el correo no toca la verificación de la INE', async () => {
    const { svc, prisma } = make({ email: 'a@x.mx', ineVerified: true });
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: 'b@x.mx' });
    expect((prisma.onboardingCase.update as any).mock.calls[0][0].data.ineVerified).toBeUndefined();
  });

  it('con cuenta en Keycloak corrige correo y nombre allá antes de guardar', async () => {
    const accounts = kcAccounts();
    const { svc } = make({ accountId: 'kc1', fullName: 'Ana Ruiz', email: 'a@x.mx' }, accounts);
    await svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: 'b@x.mx', fullName: 'Ana María Ruiz Soto' });
    expect(accounts.updateUser).toHaveBeenCalledWith('kc1', { email: 'b@x.mx', firstName: 'Ana María', lastName: 'Ruiz Soto' });
  });

  it('correo ya usado por otra cuenta: 409 y el alta no cambia', async () => {
    const { AccountConflictError } = await import('./keycloak-admin.service');
    const accounts = { ...kcAccounts(), updateUser: vi.fn(async () => { throw new AccountConflictError('email'); }) };
    const { svc, prisma } = make({ accountId: 'kc1', email: 'a@x.mx' }, accounts);
    await expect(svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: 'b@x.mx' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.onboardingCase.update).not.toHaveBeenCalled();
  });

  it('si la base falla, la cuenta vuelve a sus datos', async () => {
    const accounts = kcAccounts();
    const { svc, prisma } = make({ accountId: 'kc1', fullName: 'Ana Ruiz', email: 'a@x.mx' }, accounts);
    (prisma.onboardingCase.update as any).mockRejectedValueOnce(new Error('db'));
    await expect(svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: 'b@x.mx' })).rejects.toThrow('db');
    expect(accounts.updateUser).toHaveBeenLastCalledWith('kc1', { email: 'a@x.mx', firstName: 'Ana', lastName: 'Ruiz' });
  });

  it.each(['HABILITADO', 'RECHAZADO'])('un alta %s no se edita', async (status) => {
    const { svc, prisma } = make({ status });
    await expect(svc.update('ob1', { tenantId: 'acme', ...ACTOR, email: 'b@x.mx' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.onboardingCase.update).not.toHaveBeenCalled();
  });
});

describe('OnboardingService: eliminar el alta', () => {
  it('borra la cuenta, el alta, la INE y la selfie, y audita sin PII', async () => {
    const accounts = kcAccounts();
    const { svc, prisma, storage, collab } = make(
      {
        status: 'EN_REVISION',
        accountId: 'kc1',
        username: 'aruiz',
        ineFront: REF('onboarding/acme/ine/f'),
        ineBack: REF('onboarding/acme/ine/b'),
        selfie: REF('onboarding/acme/selfie/s'),
      },
      accounts,
    );
    await svc.remove('ob1', { tenantId: 'acme', ...ACTOR });
    expect(accounts.deleteUser).toHaveBeenCalledWith('kc1');
    expect(prisma.onboardingCase.delete).toHaveBeenCalledWith({ where: { id: 'ob1', tenantId: 'acme' } });
    expect((storage.deleteObject as any).mock.calls.map((c: any) => c[0])).toEqual([
      'onboarding/acme/ine/f',
      'onboarding/acme/ine/b',
      'onboarding/acme/selfie/s',
    ]);
    const audit = (collab.audit as any).mock.calls.at(-1)[0];
    expect(audit).toMatchObject({ action: 'ONBOARDING_DELETED', onboardingId: 'ob1' });
    expect(audit.payload).toMatchObject({ hadIne: true, hadSelfie: true, accountDeleted: true });
  });

  it('si Keycloak no responde no borra nada', async () => {
    const accounts = { ...kcAccounts(), deleteUser: vi.fn(async () => { throw new Error('kc caído'); }) };
    const { svc, prisma, storage } = make({ accountId: 'kc1', selfie: REF('onboarding/acme/selfie/s') }, accounts);
    await expect(svc.remove('ob1', { tenantId: 'acme', ...ACTOR })).rejects.toThrow('kc caído');
    expect(prisma.onboardingCase.delete).not.toHaveBeenCalled();
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('un objeto que no se pudo borrar no impide eliminar el alta', async () => {
    const { svc, prisma, storage } = make({ selfie: REF('onboarding/acme/selfie/s') });
    (storage.deleteObject as any).mockRejectedValueOnce(new Error('s3'));
    await svc.remove('ob1', { tenantId: 'acme', ...ACTOR });
    expect(prisma.onboardingCase.delete).toHaveBeenCalled();
  });

  it('una identidad habilitada (o que lo estuvo) no se elimina', async () => {
    for (const row of [{ status: 'HABILITADO' }, { status: 'RECHAZADO', enabledSignerId: 'ana@x.mx' }]) {
      const { svc, prisma } = make(row);
      await expect(svc.remove('ob1', { tenantId: 'acme', ...ACTOR })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.onboardingCase.delete).not.toHaveBeenCalled();
    }
  });

  it('otro tenant no puede eliminarla (404)', async () => {
    const { svc, prisma } = make();
    await expect(svc.remove('ob1', { tenantId: 'otro', ...ACTOR })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.onboardingCase.delete).not.toHaveBeenCalled();
  });
});

describe('OnboardingService: eliminar altas habilitadas en pruebas', () => {
  afterEach(() => vi.unstubAllEnvs());
  const enabled = { status: 'HABILITADO', enabledSignerId: 'juan@x.mx', username: 'jperez', accountId: 'kc1' };
  const admin = { tenantId: 'acme', tenantUuid: 'uuid-a', roles: ['admin'], ...ACTOR };

  it('sin el interruptor ni un admin puede', async () => {
    vi.stubEnv('ONBOARDING_ALLOW_ENABLED_DELETE', '');
    const { svc, prisma } = make(enabled);
    await expect(svc.remove('ob1', admin)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.onboardingCase.delete).not.toHaveBeenCalled();
  });

  it('con el interruptor, un admin borra el alta, la cuenta y la membresía, y queda en auditoría', async () => {
    vi.stubEnv('ONBOARDING_ALLOW_ENABLED_DELETE', 'true');
    const accounts = { ...kcAccounts(), deleteUser: vi.fn(async () => undefined) };
    const { svc, prisma, collab } = make(enabled, accounts);
    await svc.remove('ob1', admin);
    expect(accounts.deleteUser).toHaveBeenCalledWith('kc1');
    expect(prisma.tenantMembership.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'uuid-a', userId: 'jperez' } });
    expect(prisma.onboardingCase.delete).toHaveBeenCalledWith({ where: { id: 'ob1', tenantId: 'acme' } });
    expect((collab.audit as any).mock.calls.at(-1)[0]).toMatchObject({
      action: 'ONBOARDING_DELETED',
      payload: { wasEnabled: true, enabledSignerId: 'juan@x.mx', membershipDeleted: true },
    });
  });

  it('no puede RH, ni sobre la propia cuenta, ni si la cuenta entra a otro tenant', async () => {
    vi.stubEnv('ONBOARDING_ALLOW_ENABLED_DELETE', 'true');
    const accounts = { ...kcAccounts(), deleteUser: vi.fn(async () => undefined) };
    const { svc, prisma } = make(enabled, accounts);
    await expect(svc.remove('ob1', { ...admin, roles: ['rh'] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.remove('ob1', { ...admin, actorId: 'JPerez' })).rejects.toBeInstanceOf(ForbiddenException);
    prisma.tenantMembership.count.mockResolvedValueOnce(1);
    await expect(svc.remove('ob1', admin)).rejects.toBeInstanceOf(ConflictException);
    expect(accounts.deleteUser).not.toHaveBeenCalled();
    expect(prisma.onboardingCase.delete).not.toHaveBeenCalled();
  });
});

describe('OnboardingService: capturas y cierre', () => {
  it('reemplazar el frente de la INE borra la imagen anterior', async () => {
    const { svc, storage } = make({ ineFront: REF('onboarding/acme/ine/vieja') });
    await svc.attachIne('ob1', { front: JPG, tenantId: 'acme', ...ACTOR });
    expect(storage.deleteObject).toHaveBeenCalledWith('onboarding/acme/ine/vieja', 'acme');
  });

  it('una selfie nueva reemplaza y borra la anterior', async () => {
    const { svc, storage } = make({ selfie: REF('onboarding/acme/selfie/vieja') });
    await svc.captureLiveness('ob1', { selfie: Buffer.alloc(3000, 1), tenantId: 'acme', ...ACTOR });
    expect(storage.deleteObject).toHaveBeenCalledWith('onboarding/acme/selfie/vieja', 'acme');
  });

  it.each(['HABILITADO', 'RECHAZADO'])('no se captura prueba de vida en un alta %s', async (status) => {
    const { svc, storage } = make({ status });
    await expect(
      svc.captureLiveness('ob1', { selfie: Buffer.alloc(3000, 1), tenantId: 'acme', ...ACTOR }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('rechazar dos veces no duplica el rechazo', async () => {
    const { svc, prisma } = make({ status: 'RECHAZADO' });
    await expect(svc.reject('ob1', { tenantId: 'acme', ...ACTOR })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.onboardingCase.update).not.toHaveBeenCalled();
  });
});
