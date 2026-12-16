import { describe, expect, it } from 'vitest';
import { parseDateRange, parseSearch, tokenize } from './search-query';

// 16 dic 2026, 10:00 en Ciudad de México (UTC-6).
const NOW = new Date('2026-12-16T16:00:00Z');
const at = (s: string) => new Date(s).toISOString();

describe('tokenize', () => {
  it('respeta comillas en valores y en texto suelto', () => {
    expect(tokenize('firmante:"Olga Ruiz" factura "contrato marco"')).toEqual(['firmante:"Olga Ruiz"', 'factura', '"contrato marco"']);
  });
});

describe('parseSearch', () => {
  it('separa texto libre y criterios etiquetados', () => {
    const c = parseSearch('factura firmado:2026 estado:completada firmante:"Olga Ruiz"', { now: NOW });
    expect(c.words).toEqual(['factura']);
    expect(c.statuses).toEqual(['COMPLETADA']);
    expect(c.text.firmante).toBe('Olga Ruiz');
    expect(c.dates.firmado).toEqual({ gte: new Date('2026-01-01T06:00:00Z'), lt: new Date('2027-01-01T06:00:00Z') });
    expect(c.criteria.map((x) => x.etiqueta)).toEqual(['Firmado: 2026', 'Estado: completada', 'Firmante: Olga Ruiz']);
    expect(c.warnings).toEqual([]);
  });

  it('acepta sinónimos y acentos (envía, método, vencida, sin-enviar)', () => {
    const c = parseSearch('envía:javier método:autógrafa,passkey estado:vencida,sin-enviar', { now: NOW });
    expect(c.text.emisor).toBe('javier');
    expect(c.methods).toEqual(['AUTOGRAFA', 'PASSKEY']);
    expect(c.statuses).toEqual(['EXPIRADA', 'SIN_ENVIAR']);
  });

  it('avisa sin romper: criterio desconocido va como texto; valores inválidos se ignoran', () => {
    const c = parseSearch('color:rojo estado:feliz firmado:ayerr metodo:fax', { now: NOW });
    expect(c.words).toEqual(['color:rojo']);
    expect(c.statuses).toEqual([]);
    expect(c.dates.firmado).toBeUndefined();
    expect(c.warnings).toHaveLength(4);
  });

  it('una hora (12:30) es texto, sin aviso', () => {
    const c = parseSearch('12:30', { now: NOW });
    expect(c.words).toEqual(['12:30']);
    expect(c.warnings).toEqual([]);
  });

  it('anexos:si los incluye; por defecto no', () => {
    expect(parseSearch('x', { now: NOW }).includeAttachments).toBe(false);
    expect(parseSearch('anexos:si', { now: NOW }).includeAttachments).toBe(true);
  });
});

describe('parseDateRange (zona America/Mexico_City)', () => {
  it('mes y día con fin exclusivo', () => {
    expect(parseDateRange('2026-03', NOW)).toEqual({ gte: new Date('2026-03-01T06:00:00Z'), lt: new Date('2026-04-01T06:00:00Z') });
    expect(parseDateRange('2026-12', NOW)!.lt!.toISOString()).toBe(at('2027-01-01T06:00:00Z'));
    expect(parseDateRange('2026-03-10', NOW)).toEqual({ gte: new Date('2026-03-10T06:00:00Z'), lt: new Date('2026-03-11T06:00:00Z') });
  });

  it('semana ISO (S o W): lunes a lunes', () => {
    // Semana 11 de 2026: lunes 9 de marzo.
    expect(parseDateRange('2026-S11', NOW)).toEqual({ gte: new Date('2026-03-09T06:00:00Z'), lt: new Date('2026-03-16T06:00:00Z') });
    expect(parseDateRange('2026-w11', NOW)).toEqual(parseDateRange('2026-S11', NOW));
    // Semana 1 de 2026 empieza el lunes 29 dic 2025.
    expect(parseDateRange('2026-S01', NOW)!.gte!.toISOString()).toBe(at('2025-12-29T06:00:00Z'));
  });

  it('rangos con .. (fin del segundo periodo) y abiertos', () => {
    expect(parseDateRange('2026-03-01..2026-03-07', NOW)).toEqual({ gte: new Date('2026-03-01T06:00:00Z'), lt: new Date('2026-03-08T06:00:00Z') });
    expect(parseDateRange('2026-03..', NOW)).toEqual({ gte: new Date('2026-03-01T06:00:00Z') });
    expect(parseDateRange('..2026-03', NOW)).toEqual({ lt: new Date('2026-04-01T06:00:00Z') });
    expect(parseDateRange('2026-04..2026-03', NOW)).toBeNull();
  });

  it('relativas a hoy (miércoles 16 dic 2026 en México)', () => {
    expect(parseDateRange('hoy', NOW)).toEqual({ gte: new Date('2026-12-16T06:00:00Z'), lt: new Date('2026-12-17T06:00:00Z') });
    expect(parseDateRange('esta-semana', NOW)!.gte!.toISOString()).toBe(at('2026-12-14T06:00:00Z'));
    expect(parseDateRange('semana-pasada', NOW)).toEqual({ gte: new Date('2026-12-07T06:00:00Z'), lt: new Date('2026-12-14T06:00:00Z') });
    expect(parseDateRange('mes-pasado', NOW)).toEqual({ gte: new Date('2026-11-01T06:00:00Z'), lt: new Date('2026-12-01T06:00:00Z') });
    expect(parseDateRange('este-año', NOW)!.gte!.toISOString()).toBe(at('2026-01-01T06:00:00Z'));
    expect(parseDateRange('7d', NOW)).toEqual({ gte: new Date('2026-12-10T06:00:00Z'), lt: new Date('2026-12-17T06:00:00Z') });
  });

  it('"hoy" usa el día de México aunque en UTC ya sea mañana', () => {
    const lateNight = new Date('2026-12-17T03:00:00Z'); // 16 dic, 21:00 en México
    expect(parseDateRange('hoy', lateNight)!.gte!.toISOString()).toBe(at('2026-12-16T06:00:00Z'));
  });

  it('rechaza fechas imposibles', () => {
    expect(parseDateRange('2026-02-30', NOW)).toBeNull();
    expect(parseDateRange('2026-13', NOW)).toBeNull();
    expect(parseDateRange('2026-S60', NOW)).toBeNull();
    expect(parseDateRange('..', NOW)).toBeNull();
  });
});
