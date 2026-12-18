import { describe, expect, it } from 'vitest';
import { formatFolio, parseFolio } from './folio';

describe('folio de la solicitud', () => {
  it('se muestra con prefijo y seis dígitos', () => {
    expect(formatFolio(156)).toBe('PRS-000156');
    expect(formatFolio(1)).toBe('PRS-000001');
    expect(formatFolio(1_234_567)).toBe('PRS-1234567');
  });
  it('sin folio (o inválido) no inventa uno', () => {
    expect(formatFolio(null)).toBeNull();
    expect(formatFolio(undefined)).toBeNull();
    expect(formatFolio(0)).toBeNull();
    expect(formatFolio(1.5)).toBeNull();
  });
  it('entiende el folio escrito de varias formas', () => {
    for (const t of ['PRS-000156', 'prs156', 'PRS 156', '000156', '156', ' prs-156 ']) expect(parseFolio(t)).toBe(156);
    for (const t of ['', 'PRS-', 'abc', '0', 'SEG-000156', '12a']) expect(parseFolio(t)).toBeNull();
  });
});
