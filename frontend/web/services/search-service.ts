import { apiClient } from "@/services/api-client";

/**
 * Búsqueda avanzada (`GET /search`). La gramática de criterios vive en el BFF (`search-query.ts`): la web solo arma el
 * texto y pinta lo que el BFF reconoció (`criterios`) y lo que no entendió (`avisos`). Así la página, la paleta y el
 * asistente usan exactamente la misma búsqueda y el mismo alcance.
 */

export interface SearchCriterion {
  campo: string;
  valor: string;
  etiqueta: string;
}

export interface SearchSigner {
  nombre: string;
  estado: string;
  firmo: string | null;
}

export interface SearchDocument {
  id: string;
  nombre: string;
  creado: string;
  esAnexo: boolean;
  expediente: { id: string; titulo: string; estado: string };
  solicitud: {
    id: string;
    folio?: string | null;
    estado: string;
    envia: string | null;
    enviada: string;
    vence: string | null;
    metodos: string[];
    proceso: string | null;
    firmantes: SearchSigner[];
  } | null;
  solicitudes: number;
}

export interface SearchPerson {
  tipo: "firmante" | "alta";
  id: string;
  nombre: string;
  correo: string | null;
  detalle: string | null;
}

export interface SearchResult {
  consulta: string;
  criterios: SearchCriterion[];
  texto: string[];
  avisos: string[];
  documentos: SearchDocument[];
  personas: SearchPerson[];
  siguiente: string | null;
}

export function searchAll(q: string, opts: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<SearchResult> {
  const params = new URLSearchParams({ q });
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.cursor) params.set("cursor", opts.cursor);
  return apiClient.get<SearchResult>(`/search?${params.toString()}`, { signal: opts.signal });
}

export interface FacetCount {
  valor: string;
  etiqueta: string;
  n: number;
}

/** Conteos por faceta (`GET /search/facets`): cada faceta se cuenta sin su propio criterio, para poder cambiarlo. */
export interface SearchFacets {
  total: number;
  estado: FacetCount[];
  metodo: FacetCount[];
  /** Últimos 12 meses (`2026-03`), del más viejo al actual. */
  firmado: { mes: string; n: number }[];
  firmantes: FacetCount[];
}

export function fetchFacets(q: string, opts: { signal?: AbortSignal } = {}): Promise<SearchFacets> {
  return apiClient.get<SearchFacets>(`/search/facets?${new URLSearchParams({ q }).toString()}`, { signal: opts.signal });
}

// ---------------------------------------------------------------------------------------------------------------------
// Edición del texto de búsqueda desde los filtros (sin reescribir lo que la persona tecleó).

/** Mismos alias que el BFF, solo para reconocer qué ficha corresponde a qué criterio al quitarla o reemplazarla. */
const FIELD_ALIASES: Record<string, string> = {
  estado: "estado", status: "estado",
  metodo: "metodo", method: "metodo",
  firmante: "firmante", firma: "firmante", persona: "firmante", signer: "firmante",
  emisor: "emisor", envia: "emisor", remitente: "emisor", de: "emisor",
  expediente: "expediente", caso: "expediente",
  proceso: "proceso",
  creado: "creado", subido: "creado",
  enviado: "enviado",
  firmado: "firmado",
  vence: "vence", vencimiento: "vence",
  anexos: "anexos",
};

const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function tokenize(input: string): string[] {
  return [...input.matchAll(/(?:[^\s"]+:"[^"]*"?|"[^"]*"?|[^\s]+)/g)].map((m) => m[0]);
}

function fieldOf(token: string): { campo: string; valor: string } | null {
  const colon = token.indexOf(":");
  if (colon <= 0 || token.startsWith('"')) return null;
  const campo = FIELD_ALIASES[fold(token.slice(0, colon))];
  return campo ? { campo, valor: token.slice(colon + 1).replace(/^"|"$/g, "") } : null;
}

const quote = (v: string) => (/\s/.test(v) ? `"${v.replace(/"/g, "")}"` : v);

/** Quita un criterio (o un solo valor de una lista `estado:a,b`). */
export function removeCriterion(q: string, campo: string, valor: string): string {
  const out: string[] = [];
  for (const token of tokenize(q)) {
    const f = fieldOf(token);
    if (!f || f.campo !== campo) {
      out.push(token);
      continue;
    }
    const rest = f.valor.split(",").filter((v) => fold(v.trim()) !== fold(valor.trim()));
    if (rest.length && rest.length !== f.valor.split(",").length) out.push(`${token.slice(0, token.indexOf(":"))}:${quote(rest.join(","))}`);
    else if (rest.length) out.push(token);
  }
  return out.join(" ");
}

/** Fija un criterio: quita los que ya hubiera de ese campo y agrega `campo:valor` al final (vacío = solo quitar). */
export function setCriterion(q: string, campo: string, valor: string): string {
  const kept = tokenize(q).filter((t) => fieldOf(t)?.campo !== campo);
  const v = valor.trim();
  if (v) kept.push(`${campo}:${quote(v)}`);
  return kept.join(" ");
}

/** Agrega o quita un valor de un criterio de lista (`estado:completada,en-firma`), sin tocar lo demás. */
export function toggleListValue(q: string, campo: string, valor: string): string {
  const current = criterionValue(q, campo)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const has = current.some((v) => fold(v) === fold(valor));
  const next = has ? current.filter((v) => fold(v) !== fold(valor)) : [...current, valor];
  return setCriterion(q, campo, next.join(","));
}

/** ¿El criterio de lista incluye este valor? */
export function hasListValue(q: string, campo: string, valor: string): boolean {
  return criterionValue(q, campo)
    .split(",")
    .some((v) => fold(v.trim()) === fold(valor));
}

/** Valor actual de un criterio en el texto (el último, como en el BFF). */
export function criterionValue(q: string, campo: string): string {
  let found = "";
  for (const t of tokenize(q)) {
    const f = fieldOf(t);
    if (f?.campo === campo) found = f.valor;
  }
  return found;
}

export const STATUS_OPTIONS = [
  { value: "pendiente", label: "Pendiente" },
  { value: "en-firma", label: "En firma" },
  { value: "completada", label: "Completada" },
  { value: "rechazada", label: "Rechazada o cancelada" },
  { value: "expirada", label: "Vencida" },
  { value: "sin-enviar", label: "Sin enviar" },
] as const;

export const METHOD_OPTIONS = [
  { value: "digital", label: "Firma digital" },
  { value: "autografa", label: "Autógrafa" },
  { value: "biometrica", label: "Biométrica" },
  { value: "aceptar", label: "Aceptación" },
  { value: "passkey", label: "Passkey" },
  { value: "avanzada", label: "Firma avanzada (e.firma)" },
  { value: "ssh", label: "Llave SSH" },
  { value: "certificado-unico", label: "Certificado único" },
  { value: "videofirma", label: "Videofirma" },
] as const;

export const DATE_FIELD_OPTIONS = [
  { value: "firmado", label: "Firmado" },
  { value: "enviado", label: "Enviado" },
  { value: "creado", label: "Creado" },
  { value: "vence", label: "Vence" },
] as const;

export const PERIOD_PRESETS = [
  { value: "hoy", label: "Hoy" },
  { value: "esta-semana", label: "Esta semana" },
  { value: "semana-pasada", label: "Semana pasada" },
  { value: "este-mes", label: "Este mes" },
  { value: "mes-pasado", label: "Mes pasado" },
  { value: "30d", label: "Últimos 30 días" },
  { value: "este-año", label: "Este año" },
  { value: "año-pasado", label: "Año pasado" },
] as const;

/** `2026-03-01` y `2026-03-15` → `2026-03-01..2026-03-15`; un extremo vacío deja el rango abierto. */
export function rangeValue(from: string, to: string): string {
  if (from && to && from === to) return from;
  if (!from && !to) return "";
  return `${from}..${to}`;
}

/** Valor de `<input type="week">` (`2026-W11`) → `2026-S11`. */
export function weekValue(week: string): string {
  const m = week.match(/^(\d{4})-W(\d{1,2})$/);
  return m ? `${m[1]}-S${m[2]}` : "";
}
