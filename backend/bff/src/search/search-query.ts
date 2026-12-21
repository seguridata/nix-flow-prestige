import type { RequestStatus, SignatureMethod } from '@prisma/client';

/**
 * Búsqueda avanzada: convierte el texto que escribe la persona (o el asistente) en criterios.
 *
 *   factura firmado:2026 estado:completada firmante:"Olga Ruiz"
 *   enviado:2026-S11 emisor:javier
 *   creado:2026-03-01..2026-03-15 metodo:passkey
 *
 * Lo que no lleva etiqueta es texto libre (todas las palabras deben aparecer en el nombre del documento, el título del
 * expediente, quien envía o algún firmante). Una etiqueta desconocida o un valor inválido no rompe la búsqueda: se
 * ignora y se devuelve un aviso. Es puro (sin base de datos) para poder probarlo y para que la web y el asistente usen
 * exactamente la misma gramática.
 *
 * Las fechas se interpretan en la zona del negocio (por defecto America/Mexico_City): "firmado:2026" es del 1 de enero
 * a las 00:00 al 1 de enero de 2027 a las 00:00 hora de México, con el fin EXCLUSIVO.
 */

export const DATE_FIELDS = ['creado', 'enviado', 'firmado', 'vence'] as const;
export type DateField = (typeof DATE_FIELDS)[number];

export const TEXT_FIELDS = ['firmante', 'emisor', 'expediente', 'proceso'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

/** Estado del documento para la búsqueda: el de alguna de sus solicitudes, o que nunca se envió. */
export type SearchStatus = RequestStatus | 'SIN_ENVIAR';

export interface DateRange {
  /** Inicio inclusivo (UTC). */
  gte?: Date;
  /** Fin exclusivo (UTC). */
  lt?: Date;
}

export interface Criterion {
  campo: string;
  valor: string;
  /** Lo que se muestra en la web ("Firmado: 2026", "Estado: completada"). */
  etiqueta: string;
}

export interface SearchCriteria {
  /** Palabras de texto libre (en minúsculas tal como se escribieron, sin comillas). */
  words: string[];
  statuses: SearchStatus[];
  methods: SignatureMethod[];
  text: Partial<Record<TextField, string>>;
  dates: Partial<Record<DateField, DateRange>>;
  /** Incluir anexos de expediente (por defecto solo documentos principales). */
  includeAttachments: boolean;
  /** Criterios reconocidos, para que la web los pinte como etiquetas. */
  criteria: Criterion[];
  warnings: string[];
}

const FIELD_ALIASES: Record<string, string> = {
  estado: 'estado', status: 'estado',
  metodo: 'metodo', método: 'metodo', method: 'metodo',
  firmante: 'firmante', firma: 'firmante', persona: 'firmante', signer: 'firmante',
  emisor: 'emisor', envia: 'emisor', envía: 'emisor', remitente: 'emisor', de: 'emisor',
  expediente: 'expediente', caso: 'expediente',
  proceso: 'proceso',
  creado: 'creado', subido: 'creado',
  enviado: 'enviado',
  firmado: 'firmado',
  vence: 'vence', vencimiento: 'vence',
  anexos: 'anexos',
};

const STATUS_ALIASES: Record<string, SearchStatus> = {
  pendiente: 'PENDIENTE', pendientes: 'PENDIENTE',
  'en-firma': 'EN_FIRMA', en_firma: 'EN_FIRMA', enfirma: 'EN_FIRMA', 'en-proceso': 'EN_FIRMA',
  completada: 'COMPLETADA', completadas: 'COMPLETADA', completo: 'COMPLETADA', firmada: 'COMPLETADA', firmadas: 'COMPLETADA', terminada: 'COMPLETADA',
  rechazada: 'RECHAZADA', rechazadas: 'RECHAZADA', cancelada: 'RECHAZADA', canceladas: 'RECHAZADA',
  expirada: 'EXPIRADA', expiradas: 'EXPIRADA', vencida: 'EXPIRADA', vencidas: 'EXPIRADA',
  'sin-enviar': 'SIN_ENVIAR', sin_enviar: 'SIN_ENVIAR', borrador: 'SIN_ENVIAR', 'no-enviado': 'SIN_ENVIAR',
};

const STATUS_LABEL: Record<SearchStatus, string> = {
  PENDIENTE: 'pendiente', EN_FIRMA: 'en firma', COMPLETADA: 'completada', RECHAZADA: 'rechazada o cancelada', EXPIRADA: 'expirada', SIN_ENVIAR: 'sin enviar',
};

const METHOD_ALIASES: Record<string, SignatureMethod> = {
  digital: 'DIGITAL', pades: 'DIGITAL',
  autografa: 'AUTOGRAFA', autógrafa: 'AUTOGRAFA', trazo: 'AUTOGRAFA',
  biometrica: 'BIOMETRICA', biométrica: 'BIOMETRICA',
  aceptar: 'ACCEPT', aceptacion: 'ACCEPT', aceptación: 'ACCEPT', accept: 'ACCEPT',
  passkey: 'PASSKEY', llave: 'PASSKEY',
  multilateral: 'MULTILATERAL', avanzada: 'MULTILATERAL', 'e.firma': 'MULTILATERAL', efirma: 'MULTILATERAL',
  ssh: 'SSH',
  'certificado-unico': 'CERTIFICADO_UNICO', 'certificado-único': 'CERTIFICADO_UNICO', certificado: 'CERTIFICADO_UNICO',
  videofirma: 'VIDEOFIRMA', video: 'VIDEOFIRMA',
};

const FIELD_LABEL: Record<string, string> = {
  estado: 'Estado', metodo: 'Tipo de firma', firmante: 'Firmante', emisor: 'Envía', expediente: 'Expediente', proceso: 'Proceso',
  creado: 'Creado', enviado: 'Enviado', firmado: 'Firmado', vence: 'Vence', anexos: 'Anexos',
};

export const DEFAULT_TIME_ZONE = 'America/Mexico_City';
const MAX_WORDS = 8;
const MAX_VALUE = 100;

/** Separa en fichas respetando comillas: `firmante:"Olga Ruiz"` es una sola. */
export function tokenize(input: string): string[] {
  const out: string[] = [];
  const re = /(?:[^\s"]+:"[^"]*"?|"[^"]*"?|[^\s]+)/g;
  for (const m of input.matchAll(re)) out.push(m[0]);
  return out;
}

const unquote = (v: string) => v.replace(/^"|"$/g, '').trim();
const fold = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function parseSearch(input: string, opts: { now?: Date; timeZone?: string } = {}): SearchCriteria {
  const now = opts.now ?? new Date();
  const tz = opts.timeZone ?? DEFAULT_TIME_ZONE;
  const c: SearchCriteria = { words: [], statuses: [], methods: [], text: {}, dates: {}, includeAttachments: false, criteria: [], warnings: [] };
  for (const token of tokenize(String(input ?? '').slice(0, 500))) {
    const colon = token.indexOf(':');
    const rawField = colon > 0 && !token.startsWith('"') ? token.slice(0, colon) : '';
    const field = rawField ? FIELD_ALIASES[rawField.toLowerCase()] ?? FIELD_ALIASES[fold(rawField)] : undefined;
    if (!field) {
      if (rawField && !/^\d/.test(rawField)) c.warnings.push(`No conozco el criterio «${rawField}»; lo busqué como texto.`);
      const w = unquote(token).slice(0, MAX_VALUE);
      if (w) c.words.push(w);
      continue;
    }
    const value = unquote(token.slice(colon + 1)).slice(0, MAX_VALUE);
    if (!value) {
      c.warnings.push(`«${rawField}:» no tiene valor.`);
      continue;
    }
    applyField(c, field, value, now, tz);
  }
  if (c.words.length > MAX_WORDS) {
    c.warnings.push(`Solo se usan las primeras ${MAX_WORDS} palabras.`);
    c.words = c.words.slice(0, MAX_WORDS);
  }
  return c;
}

function applyField(c: SearchCriteria, field: string, value: string, now: Date, tz: string): void {
  const push = (valor: string, shown = valor) => c.criteria.push({ campo: field, valor, etiqueta: `${FIELD_LABEL[field]}: ${shown}` });
  switch (field) {
    case 'estado': {
      for (const part of value.split(',')) {
        const st = STATUS_ALIASES[fold(part.trim())];
        if (!st) { c.warnings.push(`Estado «${part}» no existe (usa pendiente, en-firma, completada, rechazada, expirada o sin-enviar).`); continue; }
        if (!c.statuses.includes(st)) { c.statuses.push(st); push(part.trim(), STATUS_LABEL[st]); }
      }
      return;
    }
    case 'metodo': {
      for (const part of value.split(',')) {
        const m = METHOD_ALIASES[fold(part.trim())] ?? METHOD_ALIASES[part.trim().toLowerCase()];
        if (!m) { c.warnings.push(`Tipo de firma «${part}» no existe.`); continue; }
        if (!c.methods.includes(m)) { c.methods.push(m); push(part.trim()); }
      }
      return;
    }
    case 'anexos': {
      c.includeAttachments = ['si', 'sí', 'true', '1', 'incluir'].includes(value.toLowerCase());
      push(value, c.includeAttachments ? 'incluidos' : 'no');
      return;
    }
    case 'creado':
    case 'enviado':
    case 'firmado':
    case 'vence': {
      const range = parseDateRange(value, now, tz);
      if (!range) { c.warnings.push(`No entendí la fecha «${value}» de «${field}». Ejemplos: 2026, 2026-03, 2026-03-10, 2026-S11, 2026-03-01..2026-03-15, esta-semana.`); return; }
      c.dates[field] = range;
      push(value);
      return;
    }
    default: {
      c.text[field as TextField] = value;
      push(value);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Fechas

export interface Ymd { y: number; m: number; d: number }

/** Desfase (ms) de `tz` respecto a UTC en el instante `at`. */
function offsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at)
    .reduce<Record<string, number>>((acc, p) => (p.type === 'literal' ? acc : { ...acc, [p.type]: Number(p.value) }), {});
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Medianoche local de `ymd` en `tz`, como instante UTC. Normaliza desbordes (día 32 → mes siguiente). */
export function zonedMidnight(ymd: Ymd, tz: string): Date {
  const guess = Date.UTC(ymd.y, ymd.m - 1, ymd.d);
  const first = guess - offsetMs(new Date(guess), tz);
  // Segunda pasada por si el desfase cambia entre la suposición y el resultado (horario de verano).
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** Fecha local (año, mes, día) de un instante en `tz`. */
export function localYmd(at: Date, tz: string): Ymd {
  const local = new Date(at.getTime() + offsetMs(at, tz));
  return { y: local.getUTCFullYear(), m: local.getUTCMonth() + 1, d: local.getUTCDate() };
}

const addDays = (p: Ymd, n: number): Ymd => {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
/** Lunes de la semana de `p` (semanas ISO: empiezan en lunes). */
const mondayOf = (p: Ymd): Ymd => {
  const dow = (new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() + 6) % 7;
  return addDays(p, -dow);
};
/** Lunes de la semana ISO `w` del año `y`. */
const isoWeekMonday = (y: number, w: number): Ymd => addDays(mondayOf({ y, m: 1, d: 4 }), (w - 1) * 7);
const validYmd = (p: Ymd) => {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d));
  return t.getUTCFullYear() === p.y && t.getUTCMonth() === p.m - 1 && t.getUTCDate() === p.d;
};

/** Periodo local [inicio, fin) que nombra un valor suelto, en días locales. */
function period(value: string, now: Date, tz: string): { from: Ymd; to: Ymd } | null {
  const v = fold(value.trim());
  const today = localYmd(now, tz);
  let m: RegExpMatchArray | null;
  if ((m = v.match(/^(\d{4})$/))) {
    const y = Number(m[1]);
    return { from: { y, m: 1, d: 1 }, to: { y: y + 1, m: 1, d: 1 } };
  }
  if ((m = v.match(/^(\d{4})-(\d{1,2})$/))) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    return { from: { y, m: mo, d: 1 }, to: mo === 12 ? { y: y + 1, m: 1, d: 1 } : { y, m: mo + 1, d: 1 } };
  }
  if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    const p = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
    if (!validYmd(p)) return null;
    return { from: p, to: addDays(p, 1) };
  }
  // Semana ISO: 2026-S11 o 2026-W11.
  if ((m = v.match(/^(\d{4})-?[sw](\d{1,2})$/))) {
    const w = Number(m[2]);
    if (w < 1 || w > 53) return null;
    const from = isoWeekMonday(Number(m[1]), w);
    return { from, to: addDays(from, 7) };
  }
  // Últimos N días (incluye hoy): 7d, 30d.
  if ((m = v.match(/^(\d{1,4})d$/))) {
    const n = Number(m[1]);
    if (n < 1) return null;
    return { from: addDays(today, -(n - 1)), to: addDays(today, 1) };
  }
  switch (v) {
    case 'hoy': return { from: today, to: addDays(today, 1) };
    case 'ayer': return { from: addDays(today, -1), to: today };
    case 'esta-semana': { const mon = mondayOf(today); return { from: mon, to: addDays(mon, 7) }; }
    case 'semana-pasada': { const mon = addDays(mondayOf(today), -7); return { from: mon, to: addDays(mon, 7) }; }
    case 'este-mes': return { from: { ...today, d: 1 }, to: today.m === 12 ? { y: today.y + 1, m: 1, d: 1 } : { y: today.y, m: today.m + 1, d: 1 } };
    case 'mes-pasado': {
      const from = today.m === 1 ? { y: today.y - 1, m: 12, d: 1 } : { y: today.y, m: today.m - 1, d: 1 };
      return { from, to: { ...today, d: 1 } };
    }
    case 'este-ano': case 'este-anio': return { from: { y: today.y, m: 1, d: 1 }, to: { y: today.y + 1, m: 1, d: 1 } };
    case 'ano-pasado': case 'anio-pasado': return { from: { y: today.y - 1, m: 1, d: 1 }, to: { y: today.y, m: 1, d: 1 } };
    default: return null;
  }
}

/**
 * Rango de fechas: un periodo suelto (`2026`, `2026-03`, `2026-03-10`, `2026-S11`, `hoy`, `30d`…) o dos unidos con `..`
 * (`2026-03-01..2026-03-15`, del inicio del primero al FIN del segundo). Un extremo vacío deja el rango abierto
 * (`2026-03-01..`, `..2026-03-31`).
 */
export function parseDateRange(value: string, now: Date, tz: string = DEFAULT_TIME_ZONE): DateRange | null {
  const toRange = (from?: Ymd, to?: Ymd): DateRange => ({ ...(from ? { gte: zonedMidnight(from, tz) } : {}), ...(to ? { lt: zonedMidnight(to, tz) } : {}) });
  if (value.includes('..')) {
    const [a, b] = value.split('..', 2).map((s) => s.trim());
    if (!a && !b) return null;
    const pa = a ? period(a, now, tz) : null;
    const pb = b ? period(b, now, tz) : null;
    if ((a && !pa) || (b && !pb)) return null;
    const r = toRange(pa?.from, pb?.to);
    if (r.gte && r.lt && r.gte >= r.lt) return null;
    return r;
  }
  const p = period(value, now, tz);
  return p ? toRange(p.from, p.to) : null;
}
