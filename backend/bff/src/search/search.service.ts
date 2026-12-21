import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { caseVisibleWhere, isRequestPrivileged, participantWhere, restrictsCases, type RequestViewer } from '../common/request-visibility';
import { parseFolio, formatFolio } from '../signature-requests/folio';
import type { SignatureMethod } from '@prisma/client';
import { DEFAULT_TIME_ZONE, localYmd, parseSearch, zonedMidnight, type Criterion, type DateRange, type SearchCriteria, type SearchStatus } from './search-query';

/**
 * Búsqueda avanzada (texto libre + criterios con etiqueta + rangos de fecha) sobre documentos y personas.
 *
 * Alcance — nunca más de lo que la persona ya ve en la web:
 *  - tenant: todas las consultas fijan `tenantId` (la guarda ADR-004 lo exige y RLS lo vuelve a aplicar en Postgres);
 *  - expedientes: quien no es `sender`/`admin`/`auditor` solo ve los suyos, los sin dueño y aquellos donde participa
 *    (`caseVisibleWhere`, la misma regla de `/cases` y `/documents`);
 *  - solicitudes: para esas mismas personas, los filtros y el resumen de solicitudes solo consideran las solicitudes en
 *    las que participan (`participantWhere`, la misma regla de `/signature-requests/:id/status`);
 *  - altas de identidad: solo para `rh` y `admin` (los roles de `/onboarding`).
 */

export interface SearchSigner {
  nombre: string;
  estado: string;
  firmo: string | null;
}

export interface SearchRequestSummary {
  id: string;
  /** Folio corto por empresa (PRS-000156) o null en solicitudes sin folio. */
  folio: string | null;
  estado: string;
  envia: string | null;
  enviada: string;
  vence: string | null;
  metodos: string[];
  proceso: string | null;
  firmantes: SearchSigner[];
}

export interface SearchDocument {
  id: string;
  nombre: string;
  creado: string;
  esAnexo: boolean;
  expediente: { id: string; titulo: string; estado: string };
  /** Última solicitud visible para quien busca (null si nunca se envió o no participa en ninguna). */
  solicitud: SearchRequestSummary | null;
  /** Cuántas solicitudes visibles tiene el documento. */
  solicitudes: number;
}

export interface SearchPerson {
  tipo: 'firmante' | 'alta';
  id: string;
  nombre: string;
  correo: string | null;
  /** Para altas de identidad: su estado; para firmantes: cuántos documentos visibles comparten. */
  detalle: string | null;
}

export interface SearchResult {
  consulta: string;
  criterios: Criterion[];
  texto: string[];
  avisos: string[];
  documentos: SearchDocument[];
  personas: SearchPerson[];
  siguiente: string | null;
}

export interface FacetCount {
  /** Valor tal como se escribe en la consulta (`estado:completada`, `metodo:passkey`, `firmante:"Olga Ruiz"`). */
  valor: string;
  etiqueta: string;
  n: number;
}

export interface MonthCount {
  /** `2026-03`, listo para `firmado:2026-03`. */
  mes: string;
  n: number;
}

/**
 * Conteos para la búsqueda por facetas. Cada faceta se cuenta sin su propio criterio (facetado disyuntivo): con
 * `estado:completada` puesto, la faceta de estado sigue mostrando cuántos hay en firma o rechazados, para poder cambiar.
 */
export interface SearchFacets {
  total: number;
  estado: FacetCount[];
  metodo: FacetCount[];
  /** Documentos con alguna firma en cada uno de los últimos 12 meses, del más viejo al actual. */
  firmado: MonthCount[];
  /** Quienes más aparecen como firmantes en los resultados (máximo 6). */
  firmantes: FacetCount[];
}

const FACET_STATUSES: { valor: string; etiqueta: string; status: SearchStatus }[] = [
  { valor: 'en-firma', etiqueta: 'En firma', status: 'EN_FIRMA' },
  { valor: 'pendiente', etiqueta: 'Pendiente', status: 'PENDIENTE' },
  { valor: 'completada', etiqueta: 'Firmado', status: 'COMPLETADA' },
  { valor: 'rechazada', etiqueta: 'Rechazado o cancelado', status: 'RECHAZADA' },
  { valor: 'expirada', etiqueta: 'Vencido', status: 'EXPIRADA' },
  { valor: 'sin-enviar', etiqueta: 'Sin enviar', status: 'SIN_ENVIAR' },
];

const FACET_METHODS: { valor: string; etiqueta: string; method: SignatureMethod }[] = [
  { valor: 'aceptacion', etiqueta: 'Aceptación', method: 'ACCEPT' },
  { valor: 'passkey', etiqueta: 'Passkey', method: 'PASSKEY' },
  { valor: 'autografa', etiqueta: 'Autógrafa', method: 'AUTOGRAFA' },
  { valor: 'digital', etiqueta: 'Digital (PAdES)', method: 'DIGITAL' },
  { valor: 'biometrica', etiqueta: 'Biométrica', method: 'BIOMETRICA' },
  { valor: 'multilateral', etiqueta: 'e.firma multilateral', method: 'MULTILATERAL' },
  { valor: 'certificado-unico', etiqueta: 'Certificado único', method: 'CERTIFICADO_UNICO' },
  { valor: 'ssh', etiqueta: 'Llave SSH', method: 'SSH' },
  { valor: 'videofirma', etiqueta: 'Videofirma', method: 'VIDEOFIRMA' },
];

const FACET_MONTHS = 12;
const FACET_SIGNERS = 6;

export interface SearchViewer extends RequestViewer {
  roles: string[];
}

export const SEARCH_DEFAULT_LIMIT = 25;
export const SEARCH_MAX_LIMIT = 50;
const PEOPLE_LIMIT = 8;
const ONBOARDING_ROLES = ['rh', 'admin'];

const ci = (v: string) => ({ contains: v, mode: 'insensitive' as const });
const range = (r: DateRange) => ({ ...(r.gte ? { gte: r.gte } : {}), ...(r.lt ? { lt: r.lt } : {}) });
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(
    tenantId: string,
    viewer: SearchViewer,
    input: { q?: string; limit?: number; cursor?: string; now?: Date },
  ): Promise<SearchResult> {
    const consulta = String(input.q ?? '').trim();
    const c = parseSearch(consulta, { now: input.now });
    const base: SearchResult = { consulta, criterios: c.criteria, texto: c.words, avisos: c.warnings, documentos: [], personas: [], siguiente: null };
    // Sin tenant no hay alcance: falla cerrado sin consultar (Prisma ignoraría `tenantId: undefined`).
    if (!tenantId) return base;
    const limit = Math.min(SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(input.limit ?? SEARCH_DEFAULT_LIMIT) || SEARCH_DEFAULT_LIMIT));

    const [docs, personas] = await Promise.all([
      this.findDocuments(tenantId, viewer, c, limit, input.cursor),
      this.findPeople(tenantId, viewer, c),
    ]);
    return { ...base, documentos: docs.items, siguiente: docs.next, personas };
  }

  /** Conteos por faceta con el mismo alcance que `search` (ver `SearchFacets`). */
  async facets(tenantId: string, viewer: SearchViewer, input: { q?: string; now?: Date; timeZone?: string }): Promise<SearchFacets> {
    const empty: SearchFacets = { total: 0, estado: [], metodo: [], firmado: [], firmantes: [] };
    if (!tenantId) return empty;
    const now = input.now ?? new Date();
    const tz = input.timeZone ?? DEFAULT_TIME_ZONE;
    const c = parseSearch(String(input.q ?? '').trim(), { now, timeZone: tz });
    const count = (criteria: SearchCriteria) => this.prisma.document.count({ where: this.documentWhere(tenantId, viewer, criteria) });

    const sinEstado: SearchCriteria = { ...c, statuses: [] };
    const sinMetodo: SearchCriteria = { ...c, methods: [] };
    const sinFirmado: SearchCriteria = { ...c, dates: { ...c.dates, firmado: undefined } };
    const sinFirmante: SearchCriteria = { ...c, text: { ...c.text, firmante: undefined } };

    const today = localYmd(now, tz);
    const months = Array.from({ length: FACET_MONTHS }, (_, i) => {
      const m0 = today.m - (FACET_MONTHS - 1 - i);
      const from = zonedMidnight({ y: today.y, m: m0, d: 1 }, tz);
      const to = zonedMidnight({ y: today.y, m: m0 + 1, d: 1 }, tz);
      const ymd = localYmd(from, tz);
      return { mes: `${ymd.y}-${String(ymd.m).padStart(2, '0')}`, range: { gte: from, lt: to } };
    });

    const scope = this.requestScope(tenantId, viewer);
    const [total, estados, metodos, firmado, firmantes] = await Promise.all([
      count(c),
      Promise.all(FACET_STATUSES.map((s) => count({ ...sinEstado, statuses: [s.status] }))),
      Promise.all(FACET_METHODS.map((m) => count({ ...sinMetodo, methods: [m.method] }))),
      Promise.all(months.map((m) => count({ ...sinFirmado, dates: { ...sinFirmado.dates, firmado: m.range } }))),
      this.prisma.signer.groupBy({
        by: ['name'],
        where: { name: { not: null }, signatureRequest: { ...scope, document: this.documentWhere(tenantId, viewer, sinFirmante) } },
        _count: { _all: true },
        orderBy: { _count: { name: 'desc' } },
        take: FACET_SIGNERS,
      }),
    ]);

    return {
      total,
      estado: FACET_STATUSES.map((s, i) => ({ valor: s.valor, etiqueta: s.etiqueta, n: estados[i] })),
      metodo: FACET_METHODS.map((m, i) => ({ valor: m.valor, etiqueta: m.etiqueta, n: metodos[i] })).filter((m) => m.n > 0),
      firmado: months.map((m, i) => ({ mes: m.mes, n: firmado[i] })),
      firmantes: firmantes
        .filter((f): f is typeof f & { name: string } => Boolean(f.name))
        .map((f) => ({ valor: f.name, etiqueta: f.name, n: f._count._all })),
    };
  }

  /** Solicitudes que cuentan para quien busca: todas las del tenant (roles con vista completa) o en las que participa. */
  requestScope(tenantId: string, viewer: SearchViewer): Prisma.SignatureRequestWhereInput {
    return isRequestPrivileged(viewer) ? { tenantId } : { tenantId, ...participantWhere(viewer.actorId) };
  }

  /** `where` de los documentos. Exportado para las pruebas: aquí vive todo el alcance. */
  documentWhere(tenantId: string, viewer: SearchViewer, c: SearchCriteria): Prisma.DocumentWhereInput {
    const and: Prisma.DocumentWhereInput[] = [{ tenantId }];
    if (restrictsCases(viewer)) and.push({ case: { tenantId, ...caseVisibleWhere(viewer.actorId) } });
    if (!c.includeAttachments) and.push({ attachmentKey: null });
    if (c.dates.creado) and.push({ createdAt: range(c.dates.creado) });
    if (c.text.expediente) {
      const v = c.text.expediente;
      and.push({ case: { tenantId, OR: [{ title: ci(v) }, ...(/^[0-9a-f-]{8,36}$/i.test(v) ? [{ id: { startsWith: v.toLowerCase() } }] : [])] } });
    }

    const scope = this.requestScope(tenantId, viewer);
    // Cada palabra libre debe aparecer en el documento, el expediente o alguna solicitud visible (quien envía o firma).
    for (const w of c.words) {
      // «PRS-000156» o «156» también busca por folio de la solicitud.
      const folio = parseFolio(w);
      and.push({
        OR: [
          ...(folio ? [{ signatureRequests: { some: { ...scope, folio } } }] : []),
          { filename: ci(w) },
          { case: { tenantId, title: ci(w) } },
          { signatureRequests: { some: { ...scope, OR: [{ requestedByName: ci(w) }, { requestedBy: ci(w) }, { signers: { some: signerMatches(w) } }] } } },
        ],
      });
    }

    // Criterios de solicitud: TODOS los cumple una misma solicitud ("lo que Olga firmó en marzo" = la firma de Olga cae en marzo).
    const statuses = c.statuses.filter((s) => s !== 'SIN_ENVIAR') as Prisma.EnumRequestStatusFilter['in'];
    const unsent = c.statuses.includes('SIN_ENVIAR');
    const req: Prisma.SignatureRequestWhereInput[] = [];
    if (c.methods.length) req.push({ methods: { hasSome: c.methods } });
    if (c.text.emisor) req.push({ OR: [{ requestedByName: ci(c.text.emisor) }, { requestedBy: ci(c.text.emisor) }] });
    if (c.dates.enviado) req.push({ createdAt: range(c.dates.enviado) });
    if (c.dates.vence) req.push({ expiresAt: range(c.dates.vence) });
    if (c.text.proceso) req.push({ workflowRun: { is: { tenantId, processKey: ci(c.text.proceso) } } });
    if (c.dates.firmado) {
      req.push({ signers: { some: { status: 'FIRMADO', signedAt: range(c.dates.firmado), ...(c.text.firmante ? signerMatches(c.text.firmante) : {}) } } });
    } else if (c.text.firmante) {
      req.push({ signers: { some: signerMatches(c.text.firmante) } });
    }
    const hasRequestCriteria = req.length > 0 || (statuses?.length ?? 0) > 0;

    if (unsent && !hasRequestCriteria) {
      // Solo "sin enviar": ninguna solicitud en todo el documento (no solo entre las visibles).
      and.push({ signatureRequests: { none: {} } });
    } else if (unsent) {
      // "sin enviar" junto con estados: o no tiene solicitudes, o alguna cumple.
      and.push({ OR: [{ signatureRequests: { none: {} } }, { signatureRequests: { some: { ...scope, AND: [...req, ...(statuses?.length ? [{ status: { in: statuses } }] : [])] } } }] });
    } else if (hasRequestCriteria) {
      and.push({ signatureRequests: { some: { ...scope, AND: [...req, ...(statuses?.length ? [{ status: { in: statuses } }] : [])] } } });
    }
    return { AND: and };
  }

  private async findDocuments(tenantId: string, viewer: SearchViewer, c: SearchCriteria, limit: number, cursor?: string) {
    const scope = this.requestScope(tenantId, viewer);
    const rows = await this.prisma.document.findMany({
      where: this.documentWhere(tenantId, viewer, c),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        filename: true,
        createdAt: true,
        attachmentKey: true,
        case: { select: { id: true, title: true, status: true } },
        _count: { select: { signatureRequests: { where: scope } } },
        signatureRequests: {
          where: scope,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: {
            id: true,
            folio: true,
            status: true,
            requestedByName: true,
            requestedBy: true,
            createdAt: true,
            expiresAt: true,
            methods: true,
            workflowRun: { select: { processKey: true } },
            signers: { orderBy: { sortOrder: 'asc' }, select: { name: true, signerId: true, status: true, signedAt: true } },
          },
        },
      },
    });
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const items: SearchDocument[] = page.map((d) => {
      const r = d.signatureRequests[0];
      return {
        id: d.id,
        nombre: d.filename,
        creado: d.createdAt.toISOString(),
        esAnexo: Boolean(d.attachmentKey),
        expediente: { id: d.case.id, titulo: d.case.title, estado: d.case.status },
        solicitudes: d._count.signatureRequests,
        solicitud: r
          ? {
              id: r.id,
              folio: formatFolio(r.folio),
              estado: r.status,
              envia: r.requestedByName ?? r.requestedBy ?? null,
              enviada: r.createdAt.toISOString(),
              vence: iso(r.expiresAt),
              metodos: r.methods,
              proceso: r.workflowRun?.processKey ?? null,
              firmantes: r.signers.map((s) => ({ nombre: s.name ?? s.signerId, estado: s.status, firmo: iso(s.signedAt) })),
            }
          : null,
      };
    });
    return { items, next: more ? page[page.length - 1].id : null };
  }

  /** Personas: firmantes de solicitudes visibles y, para RH/admin, altas de identidad. Solo con texto libre o `firmante:`. */
  private async findPeople(tenantId: string, viewer: SearchViewer, c: SearchCriteria): Promise<SearchPerson[]> {
    const terms = [...c.words, ...(c.text.firmante ? [c.text.firmante] : [])];
    if (!terms.length) return [];
    const scope = this.requestScope(tenantId, viewer);
    const signers = await this.prisma.signer.findMany({
      where: { signatureRequest: scope, AND: terms.map((t) => signerMatches(t)) },
      distinct: ['signerId'],
      orderBy: { signerId: 'asc' },
      take: PEOPLE_LIMIT,
      select: { signerId: true, name: true, email: true },
    });
    const out: SearchPerson[] = signers.map((s) => ({ tipo: 'firmante', id: s.signerId, nombre: s.name ?? s.signerId, correo: s.email ?? null, detalle: null }));
    if (viewer.roles.some((r) => ONBOARDING_ROLES.includes(r))) {
      const altas = await this.prisma.onboardingCase.findMany({
        where: { tenantId, AND: terms.map((t) => ({ OR: [{ fullName: ci(t) }, { email: ci(t) }, { curp: ci(t) }, { username: ci(t) }] })) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: PEOPLE_LIMIT,
        select: { id: true, fullName: true, email: true, status: true },
      });
      out.push(...altas.map((a) => ({ tipo: 'alta' as const, id: a.id, nombre: a.fullName, correo: a.email, detalle: a.status })));
    }
    return out;
  }
}

/** Un firmante (o su delegado) coincide por nombre, correo o usuario. */
function signerMatches(v: string): Prisma.SignerWhereInput {
  return { OR: [{ name: ci(v) }, { email: ci(v) }, { signerId: ci(v) }, { delegatedToName: ci(v) }, { delegatedTo: ci(v) }] };
}
