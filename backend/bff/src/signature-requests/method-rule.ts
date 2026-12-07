import { BadRequestException, ConflictException } from '@nestjs/common';
import type { SignatureMethod } from '@prisma/client';
import { PADES_METHODS, VISUAL_STAMP_METHODS, allowedMethodsForRequest } from './allowed-methods';

/**
 * Regla de métodos de un firmante (ADR-009): lista de PASOS que deben cumplirse todos (Y); en cada paso basta
 * uno de sus métodos (O). `[["DIGITAL"],["MULTILATERAL","AUTOGRAFA"]]` = DIGITAL y (MULTILATERAL o AUTÓGRAFA).
 * `null` en la base = comportamiento anterior: un solo paso con todos los métodos de la solicitud.
 */
export type MethodRule = SignatureMethod[][];

/** Métodos asíncronos (los cierra el reconciliador): solo en reglas de un paso. */
const ASYNC_METHODS: readonly SignatureMethod[] = ['BIOMETRICA'];

const ruleError = (error: string, message: string) => new BadRequestException({ error, message });

/** La regla efectiva: la guardada o, si no hay, un paso con todos los métodos de la solicitud. */
export function effectiveRule(stored: unknown, requestMethods: readonly SignatureMethod[]): MethodRule {
  if (Array.isArray(stored) && stored.length && stored.every((step) => Array.isArray(step) && step.length)) {
    return stored as MethodRule;
  }
  return [[...requestMethods]];
}

/** Valida la forma de una regla contra los métodos de la solicitud. Devuelve la regla sin duplicados internos. */
export function validateRule(rule: MethodRule, requestMethods: readonly SignatureMethod[], who: string): MethodRule {
  if (!rule.length) throw ruleError('INVALID_METHOD_RULE', `La regla de ${who} no tiene pasos`);
  const seen = new Set<SignatureMethod>();
  const clean = rule.map((step) => {
    const unique = [...new Set(step)];
    if (!unique.length) throw ruleError('INVALID_METHOD_RULE', `La regla de ${who} tiene un paso vacío`);
    for (const method of unique) {
      if (!requestMethods.includes(method)) {
        throw ruleError('INVALID_METHOD_RULE', `El método ${method} de ${who} no está autorizado en la solicitud`);
      }
      if (seen.has(method)) {
        throw ruleError('INVALID_METHOD_RULE', `El método ${method} aparece en dos pasos de la regla de ${who}`);
      }
      seen.add(method);
    }
    return unique;
  });
  // Fase 1: MULTILATERAL es todo o nada también dentro de la regla.
  if (seen.has('MULTILATERAL') && (clean.length > 1 || clean[0]!.length > 1)) {
    throw ruleError('MULTILATERAL_EXCLUSIVE', 'La firma multilateral no se puede combinar con otros métodos en la regla de un firmante');
  }
  if (clean.length > 1 && clean.some((step) => step.some((m) => ASYNC_METHODS.includes(m)))) {
    throw ruleError('INVALID_METHOD_RULE', `La biometría no puede ser parte de una regla de varios pasos (${who})`);
  }
  return clean;
}

const isVisualOnly = (step: readonly SignatureMethod[]) => step.every((m) => VISUAL_STAMP_METHODS.includes(m));
const requiresDigital = (rule: MethodRule) => rule.some((step) => step.length > 0 && step.every((m) => PADES_METHODS.includes(m)));

/**
 * En SECUENCIAL, un firmante que exige un paso solo visual (AUTÓGRAFA) después de alguien que exige DIGITAL nunca
 * podría cumplirlo: el estampado invalidaría el PAdES. Se rechaza al crear.
 */
export function assertRulesSatisfiable(order: string, rules: { who: string; rule: MethodRule }[]): void {
  if (order !== 'SECUENCIAL') return;
  let digitalBefore: string | null = null;
  for (const { who, rule } of rules) {
    if (digitalBefore && rule.some(isVisualOnly)) {
      throw ruleError(
        'RULE_UNSATISFIABLE',
        `${who} debe firmar con autógrafa después de que ${digitalBefore} firme digitalmente; la autógrafa invalidaría esa firma. Cambia el orden o la regla.`,
      );
    }
    if (requiresDigital(rule)) digitalBefore = who;
  }
}

/** Pasos que faltan, dados los métodos ya cumplidos. */
export function pendingSteps(rule: MethodRule, completed: readonly SignatureMethod[]): MethodRule {
  return rule.filter((step) => !step.some((m) => completed.includes(m)));
}

export function isRuleSatisfied(rule: MethodRule, completed: readonly SignatureMethod[]): boolean {
  return pendingSteps(rule, completed).length === 0;
}

interface RequestLike {
  methods: SignatureMethod[];
  signers: { status: string; usedMethod?: SignatureMethod | null; completedMethods?: SignatureMethod[] | null }[];
}
interface SignerLike {
  methodRule?: unknown;
  completedMethods?: SignatureMethod[] | null;
}

/**
 * Métodos que ESTE firmante puede usar ahora: los de sus pasos pendientes, permitidos por el estado del PDF, y sin
 * DIGITAL mientras le quede un paso solo visual (lo bloquearía para siempre).
 */
export function allowedMethodsForSigner(request: RequestLike, signer: SignerLike): SignatureMethod[] {
  const rule = effectiveRule(signer.methodRule, request.methods);
  const pending = pendingSteps(rule, signer.completedMethods ?? []);
  const byPdf = allowedMethodsForRequest(request);
  const visualPending = pending.some(isVisualOnly);
  return [...new Set(pending.flat())].filter((m) => byPdf.includes(m) && !(visualPending && PADES_METHODS.includes(m)));
}

/** Lanza el 409 adecuado si el firmante no puede usar `method` ahora. */
export function assertSignerCanUse(request: RequestLike, signer: SignerLike, method: SignatureMethod): void {
  const rule = effectiveRule(signer.methodRule, request.methods);
  const pending = pendingSteps(rule, signer.completedMethods ?? []);
  if (!pending.some((step) => step.includes(method))) {
    throw new ConflictException({
      error: 'METHOD_NOT_IN_RULE',
      message: `El método ${method} no es parte de lo que te falta por firmar`,
      allowedMethods: allowedMethodsForSigner(request, signer),
    });
  }
  if (PADES_METHODS.includes(method) && pending.some(isVisualOnly)) {
    throw new ConflictException({
      error: 'VISUAL_STEP_FIRST',
      message: 'Primero firma con autógrafa: estamparla después invalidaría tu firma digital',
      allowedMethods: allowedMethodsForSigner(request, signer),
    });
  }
}
