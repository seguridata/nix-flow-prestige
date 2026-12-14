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
  if (clean.length > 1 && clean.some((step) => step.some((m) => ASYNC_METHODS.includes(m)))) {
    throw ruleError('INVALID_METHOD_RULE', `La biometría no puede ser parte de una regla de varios pasos (${who})`);
  }
  return clean;
}

const isVisualOnly = (step: readonly SignatureMethod[]) => step.every((m) => VISUAL_STAMP_METHODS.includes(m));
/**
 * Métodos tras los cuales ya no se puede estampar: un PAdES (el estampado lo invalidaría) y la firma avanzada (el
 * servicio remoto ya tiene su copia del PDF y al cerrar entrega la suya).
 */
const LOCKS_PDF: readonly SignatureMethod[] = [...PADES_METHODS, 'MULTILATERAL'];
const locksPdf = (rule: MethodRule) => rule.some((step) => step.length > 0 && step.every((m) => LOCKS_PDF.includes(m)));

/**
 * En SECUENCIAL, un firmante que exige un paso solo visual (AUTÓGRAFA) después de alguien que exige DIGITAL o firma
 * avanzada nunca podría cumplirlo: el estampado invalidaría el PAdES o se perdería en el PDF que entrega el servicio
 * de firma avanzada. Se rechaza al crear.
 */
export function assertRulesSatisfiable(order: string, rules: { who: string; rule: MethodRule }[]): void {
  if (order !== 'SECUENCIAL') return;
  let lockedBy: { who: string; how: string } | null = null;
  for (const { who, rule } of rules) {
    if (lockedBy && rule.some(isVisualOnly)) {
      throw ruleError(
        'RULE_UNSATISFIABLE',
        lockedBy.how === 'MULTILATERAL'
          ? `${who} debe firmar con autógrafa después de que ${lockedBy.who} firme con firma avanzada; la autógrafa no quedaría en el PDF final. Cambia el orden o la regla.`
          : `${who} debe firmar con autógrafa después de que ${lockedBy.who} firme digitalmente; la autógrafa invalidaría esa firma. Cambia el orden o la regla.`,
      );
    }
    if (!lockedBy && locksPdf(rule)) {
      const step = rule.find((s) => s.length > 0 && s.every((m) => LOCKS_PDF.includes(m)))!;
      lockedBy = { who, how: step.every((m) => m === 'MULTILATERAL') ? 'MULTILATERAL' : 'DIGITAL' };
    }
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
  multilateralProcessId?: string | null;
  signers: { status: string; usedMethod?: SignatureMethod | null; completedMethods?: SignatureMethod[] | null }[];
}
interface SignerLike {
  methodRule?: unknown;
  status?: string;
  name?: string | null;
  signerId?: string;
  completedMethods?: SignatureMethod[] | null;
}

/**
 * Métodos que ESTE firmante puede usar ahora: los de sus pasos pendientes, permitidos por el estado del PDF, y sin
 * DIGITAL ni firma avanzada mientras le quede un paso solo visual (lo bloquearían para siempre).
 */
export function allowedMethodsForSigner(request: RequestLike, signer: SignerLike): SignatureMethod[] {
  const rule = effectiveRule(signer.methodRule, request.methods);
  const pending = pendingSteps(rule, signer.completedMethods ?? []);
  const byPdf = allowedMethodsForRequest(request);
  const visualPending = pending.some(isVisualOnly);
  return [...new Set(pending.flat())].filter((m) => byPdf.includes(m) && !(visualPending && LOCKS_PDF.includes(m)));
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
  if (LOCKS_PDF.includes(method) && pending.some(isVisualOnly)) {
    throw new ConflictException({
      error: 'VISUAL_STEP_FIRST',
      message:
        method === 'MULTILATERAL'
          ? 'Primero firma con autógrafa: después de la firma avanzada ya no se puede estampar'
          : 'Primero firma con autógrafa: estamparla después invalidaría tu firma digital',
      allowedMethods: allowedMethodsForSigner(request, signer),
    });
  }
}

/**
 * Antes de abrir el proceso remoto de la firma avanzada (el primer `begin`): el servicio se queda con el PDF de ese
 * momento, así que nadie puede tener todavía una autógrafa obligatoria por estampar (incluido quien abre). Con el
 * proceso ya abierto no aplica: la autógrafa dejó de estar permitida para todos (`allowedMethodsForRequest`).
 */
export function assertMultilateralCanStart(request: {
  methods: SignatureMethod[];
  multilateralProcessId?: string | null;
  signers: (SignerLike & { status: string })[];
}): void {
  if (request.multilateralProcessId) return;
  const waiting = request.signers.filter(
    (s) => s.status === 'PENDIENTE' && pendingSteps(effectiveRule(s.methodRule, request.methods), s.completedMethods ?? []).some(isVisualOnly),
  );
  if (!waiting.length) return;
  throw new ConflictException({
    error: 'MULTILATERAL_WAITING_AUTOGRAPH',
    message:
      `Antes de la firma avanzada falta que estampe su autógrafa: ${waiting.map((s) => s.name || s.signerId || 'un firmante').join(', ')}. ` +
      'El servicio de firma avanzada se queda con el PDF al iniciar, así que una autógrafa posterior no quedaría en el documento.',
  });
}
