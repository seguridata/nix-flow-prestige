import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertCanReview, openStatus, reviewBlock } from './review-policy';

const REF = { key: 'k' };

describe('openStatus', () => {
  it.each([
    ['sin pruebas', {}, 'DATOS'],
    ['solo el frente', { ineFront: REF }, 'DATOS'],
    ['INE completa', { ineFront: REF, ineBack: REF }, 'INE'],
    ['solo selfie', { selfie: REF }, 'PRUEBA_VIDA'],
    ['todo', { ineFront: REF, ineBack: REF, selfie: REF }, 'EN_REVISION'],
    ['todo, con algo por corregir', { ineFront: REF, ineBack: REF, selfie: REF, correctionItems: ['SELFIE'] }, 'CORRECCION'],
  ])('%s', (_name, patch, expected) => {
    expect(openStatus({ ineFront: null, ineBack: null, selfie: null, ...patch })).toBe(expected);
  });
});

describe('quién puede decidir', () => {
  const row = { requestedBy: 'Ana.RH', username: 'erosas' };

  it('otra persona sí', () => {
    expect(reviewBlock(row, 'luis')).toBeNull();
    expect(() => assertCanReview(row, 'luis')).not.toThrow();
  });

  it('quien la pidió no, sin importar mayúsculas', () => {
    expect(reviewBlock(row, 'ana.rh')).toBe('REQUESTER');
    expect(() => assertCanReview(row, 'ana.rh')).toThrow(ForbiddenException);
  });

  it('la propia persona tampoco', () => {
    expect(reviewBlock(row, 'erosas')).toBe('SELF');
  });
});
