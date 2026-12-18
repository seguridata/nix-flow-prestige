import { describe, expect, it } from 'vitest';
import type { SignatureMethod } from '@prisma/client';
import {
  allowedMethodsForSigner,
  assertMultilateralCanStart,
  assertRulesSatisfiable,
  assertSignerCanUse,
  effectiveRule,
  isRuleSatisfied,
  pendingSteps,
  validateRule,
} from './method-rule';

const M = (...m: SignatureMethod[]) => m;
const LOCAL = M('DIGITAL', 'AUTOGRAFA', 'ACCEPT', 'PASSKEY');

describe('reglas Y/O por firmante (ADR-009)', () => {
  it('sin regla guardada: un paso con todos los métodos de la solicitud (comportamiento anterior)', () => {
    expect(effectiveRule(null, LOCAL)).toEqual([LOCAL]);
    expect(effectiveRule([], LOCAL)).toEqual([LOCAL]);
  });

  it('DIGITAL y (ACCEPT o AUTÓGRAFA): faltan pasos hasta cubrir ambos', () => {
    const rule = [M('DIGITAL'), M('ACCEPT', 'AUTOGRAFA')];
    expect(pendingSteps(rule, [])).toEqual(rule);
    expect(pendingSteps(rule, ['ACCEPT'])).toEqual([M('DIGITAL')]);
    expect(isRuleSatisfied(rule, ['ACCEPT', 'DIGITAL'])).toBe(true);
    expect(isRuleSatisfied(rule, ['AUTOGRAFA'])).toBe(false);
  });

  it('valida: pasos no vacíos, métodos de la solicitud y sin repetir entre pasos', () => {
    expect(() => validateRule([[]], LOCAL, 'Ana')).toThrow(/sin tipo de firma/);
    expect(() => validateRule([M('BIOMETRICA')], LOCAL, 'Ana')).toThrow(/no está autorizado/);
    expect(() => validateRule([M('DIGITAL'), M('DIGITAL', 'ACCEPT')], LOCAL, 'Ana')).toThrow(/se repite en la firma/);
    expect(validateRule([M('DIGITAL', 'DIGITAL')], LOCAL, 'Ana')).toEqual([M('DIGITAL')]);
  });

  it('la firma avanzada se combina en la regla (Y y O), y BIOMETRICA también va en reglas de varios pasos', () => {
    const withMl = ['MULTILATERAL', 'ACCEPT', 'AUTOGRAFA'] as SignatureMethod[];
    expect(validateRule([M('MULTILATERAL')], M('MULTILATERAL'), 'Ana')).toEqual([M('MULTILATERAL')]);
    expect(validateRule([M('MULTILATERAL', 'ACCEPT')], withMl, 'Ana')).toEqual([M('MULTILATERAL', 'ACCEPT')]);
    expect(validateRule([M('AUTOGRAFA'), M('MULTILATERAL')], withMl, 'Ana')).toEqual([M('AUTOGRAFA'), M('MULTILATERAL')]);
    expect(validateRule([M('BIOMETRICA'), M('DIGITAL')], [...LOCAL, 'BIOMETRICA'], 'Ana')).toHaveLength(2);
    expect(validateRule([M('BIOMETRICA', 'DIGITAL')], [...LOCAL, 'BIOMETRICA'], 'Ana')).toHaveLength(1);
  });

  it('SECUENCIAL: rechaza una autógrafa obligatoria después de una firma digital obligatoria de otro', () => {
    const digital = { who: 'Ana', rule: [M('DIGITAL')] };
    const autografa = { who: 'Beto', rule: [M('AUTOGRAFA')] };
    expect(() => assertRulesSatisfiable('SECUENCIAL', [digital, autografa])).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ error: 'RULE_UNSATISFIABLE' }) }),
    );
    expect(() => assertRulesSatisfiable('SECUENCIAL', [autografa, digital])).not.toThrow();
    expect(() => assertRulesSatisfiable('PARALELO', [digital, autografa])).not.toThrow();
    // Con alternativa no visual no se bloquea.
    expect(() => assertRulesSatisfiable('SECUENCIAL', [digital, { who: 'Beto', rule: [M('AUTOGRAFA', 'ACCEPT')] }])).not.toThrow();
  });

  it('SECUENCIAL: una autógrafa obligatoria después de una firma avanzada obligatoria de otro no se puede cumplir', () => {
    const avanzada = { who: 'Ana', rule: [M('MULTILATERAL')] };
    const autografa = { who: 'Beto', rule: [M('AUTOGRAFA')] };
    expect(() => assertRulesSatisfiable('SECUENCIAL', [avanzada, autografa])).toThrow(/firma avanzada/);
    expect(() => assertRulesSatisfiable('SECUENCIAL', [autografa, avanzada])).not.toThrow();
    expect(() => assertRulesSatisfiable('SECUENCIAL', [{ who: 'Ana', rule: [M('MULTILATERAL', 'ACCEPT')] }, autografa])).not.toThrow();
  });

  it('firma avanzada: la autógrafa propia va antes y nadie abre el proceso mientras otro deba estamparla', () => {
    const methods = ['MULTILATERAL', 'AUTOGRAFA', 'ACCEPT'] as SignatureMethod[];
    const request = { methods, signers: [{ status: 'PENDIENTE' }] };
    const ana = { methodRule: [M('AUTOGRAFA'), M('MULTILATERAL')], completedMethods: [] as SignatureMethod[] };
    expect(allowedMethodsForSigner(request, ana)).toEqual(['AUTOGRAFA']);
    expect(() => assertSignerCanUse(request, ana, 'MULTILATERAL')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ error: 'VISUAL_STEP_FIRST' }) }),
    );
    expect(allowedMethodsForSigner(request, { ...ana, completedMethods: ['AUTOGRAFA'] })).toEqual(['MULTILATERAL']);

    const beto = { status: 'PENDIENTE', name: 'Beto', methodRule: [M('AUTOGRAFA')], completedMethods: [] as SignatureMethod[] };
    const carla = { status: 'PENDIENTE', name: 'Carla', methodRule: [M('MULTILATERAL', 'ACCEPT')], completedMethods: [] as SignatureMethod[] };
    expect(() => assertMultilateralCanStart({ methods, signers: [beto, carla] })).toThrow(/Beto/);
    expect(() => assertMultilateralCanStart({ methods, signers: [{ ...beto, status: 'FIRMADO' }, carla] })).not.toThrow();
    // Con el proceso ya abierto la autógrafa dejó de estar permitida para todos: no aplica.
    expect(() => assertMultilateralCanStart({ methods, multilateralProcessId: 'ml-1', signers: [beto, carla] })).not.toThrow();
  });

  it('métodos usables ahora: solo los pasos pendientes, sin DIGITAL mientras falte un paso solo visual', () => {
    const request = { methods: LOCAL, signers: [{ status: 'PENDIENTE' }] };
    const signer = { methodRule: [M('DIGITAL'), M('AUTOGRAFA')], completedMethods: [] };
    expect(allowedMethodsForSigner(request, signer)).toEqual(['AUTOGRAFA']);
    expect(allowedMethodsForSigner(request, { ...signer, completedMethods: M('AUTOGRAFA') })).toEqual(['DIGITAL']);
    expect(() => assertSignerCanUse(request, signer, 'DIGITAL')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ error: 'VISUAL_STEP_FIRST' }) }),
    );
    expect(() => assertSignerCanUse(request, signer, 'ACCEPT')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ error: 'METHOD_NOT_IN_RULE' }) }),
    );
  });

  it('tras un PAdES de otro firmante ya no ofrece la autógrafa', () => {
    const request = { methods: LOCAL, signers: [{ status: 'FIRMADO', usedMethod: 'DIGITAL' as const }, { status: 'PENDIENTE' }] };
    expect(allowedMethodsForSigner(request, { methodRule: [M('AUTOGRAFA', 'ACCEPT')] })).toEqual(['ACCEPT']);
  });

  it('un PAdES de un firmante a medio camino (PENDIENTE con DIGITAL cumplido) también cuenta', () => {
    const request = { methods: LOCAL, signers: [{ status: 'PENDIENTE', completedMethods: M('DIGITAL') }] };
    expect(allowedMethodsForSigner(request, { methodRule: [M('AUTOGRAFA', 'ACCEPT')] })).toEqual(['ACCEPT']);
  });
});
