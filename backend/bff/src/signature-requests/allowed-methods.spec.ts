import { describe, expect, it } from 'vitest';
import type { SignatureMethod } from '@prisma/client';
import {
  allowedMethodsForRequest,
  assertMultilateralCombination,
  creationWarnings,
  requestHasPadesSignature,
} from './allowed-methods';

const ALL: SignatureMethod[] = ['DIGITAL', 'AUTOGRAFA', 'BIOMETRICA', 'ACCEPT', 'PASSKEY'];
const signed = (usedMethod: SignatureMethod) => ({ status: 'FIRMADO', usedMethod });

describe('allowedMethodsForRequest', () => {
  it('sin firma previa deja pasar todos los métodos (incluida AUTOGRAFA)', () => {
    const r = { methods: ALL, signers: [{ status: 'PENDIENTE' }, { status: 'PENDIENTE' }] };
    expect(allowedMethodsForRequest(r)).toEqual(ALL);
  });

  it('tras una firma DIGITAL excluye los métodos que estampan (AUTOGRAFA)', () => {
    const r = { methods: ALL, signers: [signed('DIGITAL'), { status: 'PENDIENTE' }] };
    expect(allowedMethodsForRequest(r)).toEqual(['DIGITAL', 'BIOMETRICA', 'ACCEPT', 'PASSKEY']);
  });

  it('el certificado de un solo uso también es PAdES: tras él tampoco se estampa autógrafa', () => {
    const r = { methods: ['CERTIFICADO_UNICO', 'AUTOGRAFA', 'SSH', 'VIDEOFIRMA'] as SignatureMethod[], signers: [signed('CERTIFICADO_UNICO'), { status: 'PENDIENTE' }] };
    expect(requestHasPadesSignature(r)).toBe(true);
    expect(allowedMethodsForRequest(r)).toEqual(['CERTIFICADO_UNICO', 'SSH', 'VIDEOFIRMA']);
    expect(creationWarnings('SECUENCIAL', ['CERTIFICADO_UNICO', 'AUTOGRAFA'])).toEqual(['VISUAL_AFTER_DIGITAL_ORDER']);
  });

  it('secuencial: firmante 2 sólo ve DIGITAL/ACCEPT/PASSKEY tras la DIGITAL del 1', () => {
    const r = { methods: ['DIGITAL', 'AUTOGRAFA', 'ACCEPT', 'PASSKEY'] as SignatureMethod[], signers: [signed('DIGITAL'), { status: 'PENDIENTE' }] };
    expect(allowedMethodsForRequest(r)).toEqual(['DIGITAL', 'ACCEPT', 'PASSKEY']);
  });

  it('una firma previa no PAdES (AUTOGRAFA/ACCEPT) no restringe nada', () => {
    const r = { methods: ALL, signers: [signed('AUTOGRAFA'), signed('ACCEPT'), { status: 'PENDIENTE' }] };
    expect(allowedMethodsForRequest(r)).toEqual(ALL);
  });

  it('una DIGITAL no concluida (EN_PROCESO/PENDIENTE) no cuenta como firma presente', () => {
    const r = { methods: ALL, signers: [{ status: 'EN_PROCESO', usedMethod: 'DIGITAL' as const }] };
    expect(requestHasPadesSignature(r)).toBe(false);
    expect(allowedMethodsForRequest(r)).toEqual(ALL);
  });

  it('paralelo: aplica igual en cuanto alguien ya firmó DIGITAL', () => {
    const r = { methods: ['DIGITAL', 'AUTOGRAFA'] as SignatureMethod[], signers: [signed('DIGITAL'), { status: 'PENDIENTE' }] };
    expect(allowedMethodsForRequest(r)).toEqual(['DIGITAL']);
  });
});

describe('creationWarnings', () => {
  it('SECUENCIAL con visual + DIGITAL avisa', () => {
    expect(creationWarnings('SECUENCIAL', ['DIGITAL', 'AUTOGRAFA'])).toEqual(['VISUAL_AFTER_DIGITAL_ORDER']);
  });
  it('PARALELO, sólo visual o sólo DIGITAL no avisan', () => {
    expect(creationWarnings('PARALELO', ['DIGITAL', 'AUTOGRAFA'])).toEqual([]);
    expect(creationWarnings('SECUENCIAL', ['AUTOGRAFA', 'ACCEPT'])).toEqual([]);
    expect(creationWarnings('SECUENCIAL', ['DIGITAL', 'ACCEPT'])).toEqual([]);
  });
});

describe('assertMultilateralCombination', () => {
  it('firma avanzada sola o con métodos que no dejan PAdES es válida', () => {
    expect(() => assertMultilateralCombination(['MULTILATERAL'])).not.toThrow();
    expect(() => assertMultilateralCombination(['MULTILATERAL', 'ACCEPT', 'PASSKEY', 'BIOMETRICA', 'AUTOGRAFA', 'SSH', 'VIDEOFIRMA'])).not.toThrow();
  });

  it('sin MULTILATERAL no restringe nada', () => {
    expect(() => assertMultilateralCombination(ALL)).not.toThrow();
    expect(() => assertMultilateralCombination([])).not.toThrow();
  });

  it('firma avanzada con DIGITAL o certificado de un solo uso lanza 400 MULTILATERAL_WITH_PADES', () => {
    expect(() => assertMultilateralCombination(['MULTILATERAL', 'DIGITAL'])).toThrowError(
      expect.objectContaining({ status: 400, response: expect.objectContaining({ error: 'MULTILATERAL_WITH_PADES', incompatible: ['DIGITAL'] }) }),
    );
    expect(() => assertMultilateralCombination(['ACCEPT', 'CERTIFICADO_UNICO', 'MULTILATERAL'])).toThrowError(
      expect.objectContaining({ status: 400, response: expect.objectContaining({ incompatible: ['CERTIFICADO_UNICO'] }) }),
    );
  });
});

describe('allowedMethodsForRequest con proceso de firma avanzada abierto', () => {
  it('ya no deja estampar: el servicio tiene su copia del PDF y al cerrar entrega la suya', () => {
    const methods = ['MULTILATERAL', 'AUTOGRAFA', 'ACCEPT', 'PASSKEY'] as SignatureMethod[];
    expect(allowedMethodsForRequest({ methods, signers: [{ status: 'PENDIENTE' }] })).toEqual(methods);
    expect(allowedMethodsForRequest({ methods, multilateralProcessId: 'ml-1', signers: [{ status: 'PENDIENTE' }] })).toEqual([
      'MULTILATERAL',
      'ACCEPT',
      'PASSKEY',
    ]);
  });

  it('avisa al crear que la autógrafa va antes de la firma avanzada', () => {
    expect(creationWarnings('PARALELO', ['MULTILATERAL', 'AUTOGRAFA'])).toEqual(['VISUAL_BEFORE_MULTILATERAL']);
    expect(creationWarnings('SECUENCIAL', ['MULTILATERAL', 'ACCEPT'])).toEqual([]);
  });
});
