import type { BffLoopback, CallerCredentials, LoopbackResult } from './bff-loopback';

/**
 * Herramientas del agente de chat: SOLO CONSULTA. Las acciones que escriben están en `agent-actions.ts` y no se ejecutan aquí.
 *
 * Reglas que no se relajan:
 *  - Cada herramienta llama a una ruta del BFF que ya usa la web, con el token del usuario (ver `BffLoopback`).
 *    El alcance (tenant, rol, RLS, participación) lo decide el BFF, no el agente; el agente solo puede ser MÁS estricto.
 *  - Ninguna herramienta firma, aprueba, rechaza, consiente, delega ni completa tareas. Esas acciones son humanas:
 *    el agente solo da el enlace a la pantalla donde la persona las hace.
 *  - Lo que se devuelve al modelo se recorta a lo necesario (sin hashes, llaves, objectKey, correos completos…).
 */

export interface ToolContext {
  // `loopback.previewPost` solo admite rutas de vista previa sin efectos (lista cerrada en BffLoopback).
  creds: CallerCredentials;
  loopback: BffLoopback;
  /** Usuario de la sesión (solo para decir "es tu turno"; el alcance lo decide el BFF). */
  actorId: string;
  now?: Date;
}

export interface ToolOutcome {
  ok: boolean;
  /** Datos compactos para el modelo. */
  data: unknown;
  /** Enlaces internos de la web que el usuario puede abrir (se validan otra vez antes de mostrarlos). */
  links?: ChatLink[];
}

export interface ChatLink {
  label: string;
  href: string;
}

export interface AgentTool {
  name: string;
  description: string;
  /** Descripción corta de los argumentos para el prompt. */
  args: string;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome>;
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const items = (body: unknown): unknown[] => (Array.isArray(body) ? body : isObj(body) && Array.isArray(body.items) ? body.items : []);
const s = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : v == null ? null : String(v).slice(0, max));
const limitOf = (args: Record<string, unknown>, def = 10) => {
  const n = Number(args.limit);
  return Number.isInteger(n) && n >= 1 && n <= 25 ? n : def;
};
const idArg = (args: Record<string, unknown>, key: string): string | undefined => {
  const v = args[key];
  return typeof v === 'string' && ID.test(v.trim()) ? v.trim() : undefined;
};
const enc = encodeURIComponent;

/** Rutas internas que el chat puede ofrecer como enlace. Cualquier otra se descarta. */
const LINK_PATTERNS: RegExp[] = [
  /^\/documents\/[A-Za-z0-9_-]{1,100}(\/(firmar|evidence))?$/,
  /^\/formatos\/[A-Za-z0-9_-]{1,100}$/,
  /^\/(inbox|sent|tasks|documentos|new|overview|formatos|flujos)$/,
  /^\/documentos\?folder=[A-Za-z0-9_-]{1,100}$/,
  /^\/buscar(\?q=[A-Za-z0-9%._~*'()!-]{1,1500})?$/,
];
export const isAllowedLink = (href: unknown): href is string => typeof href === 'string' && LINK_PATTERNS.some((re) => re.test(href));

/** Error del BFF convertido en algo útil y sin detalles internos. */
function failure(r: LoopbackResult, what: string): ToolOutcome {
  const reason =
    r.status === 401 ? 'la sesión expiró; vuelve a iniciar sesión'
    : r.status === 403 ? 'tu cuenta no tiene permiso para esto'
    : r.status === 404 ? 'no existe o no tienes acceso'
    : r.status === 429 ? 'demasiadas consultas seguidas; espera un momento'
    : 'Prestige no respondió como se esperaba';
  return { ok: false, data: { error: `No se pudo ${what}: ${reason}.`, status: r.status } };
}

const isPending = (status: unknown) => status === 'PENDIENTE' || status === 'EN_PROCESO';
const openRequest = (status: unknown) => status === 'PENDIENTE' || status === 'EN_FIRMA';

/**
 * Calcula qué detiene una solicitud a partir de lo que el BFF ya devolvió al usuario (no consulta nada extra).
 */
export function computeBlockers(
  request: Record<string, unknown>,
  workflow: Record<string, unknown> | null,
  me: string,
  now: Date,
): string[] {
  const out: string[] = [];
  const signers = (Array.isArray(request.signers) ? request.signers : []).filter(isObj);
  const status = request.status;
  if (status === 'COMPLETADA') return out;
  // Cancelar una solicitud la deja RECHAZADA con todos los pendientes rechazados (ver `cancel`).
  if (status === 'RECHAZADA') out.push('La solicitud fue rechazada o cancelada; ya no avanza.');
  if (status === 'EXPIRADA') out.push('La solicitud expiró; ya no avanza.');
  const expires = typeof request.expiresAt === 'string' ? new Date(request.expiresAt) : null;
  if (expires && !Number.isNaN(expires.getTime()) && expires < now && openRequest(status)) out.push(`Venció el ${expires.toISOString().slice(0, 10)} sin completarse.`);
  for (const x of signers.filter((x) => x.status === 'RECHAZADO')) out.push(`${s(x.name) ?? s(x.signerId)} rechazó firmar.`);
  const pending = signers.filter((x) => isPending(x.status));
  if (pending.length && openRequest(status)) {
    if (request.order === 'SECUENCIAL') {
      const next = [...pending].sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0))[0]!;
      const who = next.signerId === me || next.delegatedTo === me ? 'ti' : (s(next.delegatedToName) ?? s(next.name) ?? s(next.signerId));
      out.push(`Es turno de ${who}${next.status === 'EN_PROCESO' ? ' (su firma está en proceso)' : ''}; después faltan ${pending.length - 1}.`);
    } else {
      out.push(`Faltan ${pending.length}: ${pending.map((x) => s(x.delegatedToName) ?? s(x.name) ?? s(x.signerId)).join(', ')}.`);
    }
  }
  const tasks = (workflow && Array.isArray(workflow.tasks) ? workflow.tasks : []).filter(isObj);
  for (const t of tasks) {
    if (t.status !== 'CREADA' && t.status !== 'ASIGNADA') continue;
    const due = typeof t.dueAt === 'string' ? new Date(t.dueAt) : null;
    if (due && due < now) out.push(`La tarea «${s(t.name)}» de ${s(t.signerId)} está vencida desde ${due.toISOString().slice(0, 10)}.`);
  }
  const run = workflow && isObj(workflow.run) ? workflow.run : null;
  if (run && run.status === 'FALLIDO') out.push('El proceso automático falló; hay que revisarlo en Procesos.');
  return out;
}

const signRoute = (documentId: unknown) => (typeof documentId === 'string' && ID.test(documentId) ? `/documents/${documentId}/firmar` : undefined);
const docRoute = (documentId: unknown) => (typeof documentId === 'string' && ID.test(documentId) ? `/documents/${documentId}` : undefined);

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: 'mi_resumen',
    description: 'Cuántas firmas, tareas y notificaciones tiene pendientes el usuario.',
    args: '{}',
    async run(ctx) {
      const r = await ctx.loopback.get('/me/snapshot', ctx.creds);
      if (!r.ok) return failure(r, 'leer tu resumen');
      return { ok: true, data: r.body, links: [{ label: 'Bandeja', href: '/inbox' }] };
    },
  },
  {
    name: 'mis_pendientes_de_firma',
    description: 'Solicitudes donde el usuario es firmante o revisor: si es su turno, quién falta y el enlace para firmar.',
    args: '{ "limit"?: 1-25 }',
    async run(ctx, args) {
      const r = await ctx.loopback.get(`/me/inbox?limit=${limitOf(args)}`, ctx.creds);
      if (!r.ok) return failure(r, 'leer tu bandeja');
      const rows = items(r.body).filter(isObj);
      const links: ChatLink[] = [];
      const data = rows.map((x) => {
        const href = x.myTurn ? signRoute(x.documentId) : docRoute(x.documentId);
        if (href && links.length < 5) links.push({ label: `${x.myTurn ? 'Firmar' : 'Ver'}: ${s(x.documentTitle, 60)}`, href });
        return {
          solicitud: x.signatureRequestId, documento: x.documentId, titulo: s(x.documentTitle), expediente: s(x.caseTitle),
          envia: s(x.requestedByName), estado: x.status, miEstado: x.myStatus, esMiTurno: x.myTurn === true, vence: x.expiresAt,
          firmantes: (Array.isArray(x.signers) ? x.signers : []).filter(isObj).map((f) => `${s(f.name) ?? s(f.signerId)}: ${s(f.status)}`),
        };
      });
      return { ok: true, data, links };
    },
  },
  {
    name: 'mis_envios',
    description: 'Solicitudes que envió el usuario, con quién falta por firmar.',
    args: '{ "limit"?: 1-25 }',
    async run(ctx, args) {
      const r = await ctx.loopback.get(`/me/sent?limit=${limitOf(args)}`, ctx.creds);
      if (!r.ok) return failure(r, 'leer tus envíos');
      const data = items(r.body).filter(isObj).map((x) => ({
        solicitud: x.signatureRequestId, documento: x.documentId, titulo: s(x.documentTitle), expediente: s(x.caseTitle),
        estado: x.status, avance: x.myStatus, faltan: Array.isArray(x.pendingSigners) ? x.pendingSigners.map((p) => s(p)) : [],
        creada: x.createdAt, vence: x.expiresAt,
      }));
      return { ok: true, data, links: [{ label: 'Enviados', href: '/sent' }] };
    },
  },
  {
    name: 'mis_tareas',
    description: 'Tareas de proceso asignadas al usuario (revisiones, pasos humanos), por vencimiento.',
    args: '{ "limit"?: 1-25 }',
    async run(ctx, args) {
      const r = await ctx.loopback.get(`/tasks?limit=${limitOf(args)}`, ctx.creds);
      if (!r.ok) return failure(r, 'leer tus tareas');
      const data = items(r.body).filter(isObj).map((t) => ({
        tarea: t.id, nombre: s(t.name), estado: t.status, solicitud: t.signatureRequestId, vence: t.dueAt, prioridad: t.priority,
      }));
      return { ok: true, data, links: [{ label: 'Tareas', href: '/tasks' }] };
    },
  },
  {
    name: 'estado_de_solicitud',
    description: 'Estado, firmantes y BLOQUEANTES de una solicitud (quién falta, turnos, vencimientos, tareas vencidas).',
    args: '{ "solicitud": "id de la solicitud" }',
    async run(ctx, args) {
      const id = idArg(args, 'solicitud');
      if (!id) return { ok: false, data: { error: 'Falta el id de la solicitud (búscalo con mis_envios o mis_pendientes_de_firma).' } };
      const r = await ctx.loopback.get(`/signature-requests/${enc(id)}/status`, ctx.creds);
      if (!r.ok || !isObj(r.body)) return failure(r, 'leer esa solicitud');
      const req = r.body;
      const wf = await ctx.loopback.get(`/workflows/by-request/${enc(id)}`, ctx.creds);
      const workflow = wf.ok && isObj(wf.body) ? wf.body : null;
      const me = ctx.actorId;
      const signers = (Array.isArray(req.signers) ? req.signers : []).filter(isObj);
      const mine = signers.find((x) => x.signerId === me || x.delegatedTo === me);
      const blockers = computeBlockers(req, workflow, me, ctx.now ?? new Date());
      const links: ChatLink[] = [];
      const doc = docRoute(req.documentId);
      if (mine && isPending(mine.status) && openRequest(req.status)) {
        const sign = signRoute(req.documentId);
        if (sign) links.push({ label: 'Ir a firmar (lo haces tú)', href: sign });
      }
      if (doc) links.push({ label: 'Ver documento', href: doc });
      return {
        ok: true,
        links,
        data: {
          solicitud: req.id, documento: req.documentId, estado: req.status, orden: req.order, vence: req.expiresAt, metodos: req.methods,
          firmantes: [...signers]
            .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0))
            .map((x) => ({ nombre: s(x.name) ?? s(x.signerId), rol: x.role, estado: x.status, firmo: x.signedAt ?? null, delegadoA: s(x.delegatedToName) ?? s(x.delegatedTo) })),
          proceso: workflow && isObj(workflow.run) ? { clave: workflow.run.processKey, estado: workflow.run.status } : null,
          tareasAbiertas: (workflow && Array.isArray(workflow.tasks) ? workflow.tasks : [])
            .filter(isObj)
            .filter((t) => t.status === 'CREADA' || t.status === 'ASIGNADA')
            .map((t) => ({ nombre: s(t.name), asignada: s(t.signerId), vence: t.dueAt })),
          bloqueantes: blockers,
          soyFirmante: Boolean(mine),
        },
      };
    },
  },
  {
    name: 'documento',
    description: 'Datos de un documento al que el usuario tiene acceso (nombre, versión, si está congelado, expediente).',
    args: '{ "documento": "id del documento" }',
    async run(ctx, args) {
      const id = idArg(args, 'documento');
      if (!id) return { ok: false, data: { error: 'Falta el id del documento.' } };
      const r = await ctx.loopback.get(`/documents/${enc(id)}`, ctx.creds);
      if (!r.ok || !isObj(r.body)) return failure(r, 'leer ese documento');
      const d = r.body;
      return {
        ok: true,
        data: { documento: d.id, nombre: s(d.filename), expediente: d.caseId, version: d.version, congelado: d.locked === true, tipo: d.mimeType, tamanoBytes: d.sizeBytes, creado: d.createdAt, esAnexo: Boolean(d.attachmentKey) },
        links: [{ label: `Abrir ${s(d.filename, 60)}`, href: `/documents/${id}` }].filter((l) => isAllowedLink(l.href)),
      };
    },
  },
  {
    name: 'buscar',
    description:
      'Búsqueda avanzada de documentos y personas con el alcance del usuario. Traduce la pregunta a criterios: texto libre + ' +
      'estado:(pendiente|en-firma|completada|rechazada|expirada|sin-enviar) metodo:(digital|autografa|passkey|avanzada|ssh|…) ' +
      'firmante:"nombre" emisor:"quien envía" expediente:"título" proceso:clave y fechas creado:/enviado:/firmado:/vence: con ' +
      'valor 2026, 2026-03, 2026-03-10, 2026-S11 (semana ISO), 2026-03-01..2026-03-15, hoy, ayer, esta-semana, semana-pasada, ' +
      'este-mes, mes-pasado, 30d. Ej.: "todo lo firmado en 2026" → firmado:2026; "lo que Olga firmó la semana 11" → firmante:olga firmado:2026-S11.',
    args: '{ "consulta": "texto con criterios", "limit"?: 1-25 }',
    async run(ctx, args) {
      const q = typeof args.consulta === 'string' ? args.consulta.trim().slice(0, 500) : '';
      if (!q) return { ok: false, data: { error: 'Falta la consulta (p. ej. firmado:2026 estado:completada).' } };
      const r = await ctx.loopback.get(`/search?q=${enc(q)}&limit=${limitOf(args)}`, ctx.creds);
      if (!r.ok || !isObj(r.body)) return failure(r, 'buscar');
      const b = r.body;
      const docs = (Array.isArray(b.documentos) ? b.documentos : []).filter(isObj);
      const data = {
        criterios: (Array.isArray(b.criterios) ? b.criterios : []).filter(isObj).map((c) => s(c.etiqueta)),
        avisos: Array.isArray(b.avisos) ? b.avisos.map((a) => s(a, 300)) : [],
        documentos: docs.map((d) => {
          const sol = isObj(d.solicitud) ? d.solicitud : null;
          const exp = isObj(d.expediente) ? d.expediente : {};
          return {
            documento: d.id, nombre: s(d.nombre), creado: d.creado, expediente: s(exp.titulo),
            solicitud: sol ? { id: sol.id, estado: sol.estado, envia: s(sol.envia), enviada: sol.enviada, vence: sol.vence,
              firmantes: (Array.isArray(sol.firmantes) ? sol.firmantes : []).filter(isObj).map((f) => `${s(f.nombre)}: ${s(f.estado)}${f.firmo ? ` (${String(f.firmo).slice(0, 10)})` : ''}`) } : null,
          };
        }),
        hayMas: Boolean(b.siguiente),
        personas: (Array.isArray(b.personas) ? b.personas : []).filter(isObj).map((p) => ({ tipo: p.tipo, nombre: s(p.nombre) })),
      };
      const links: ChatLink[] = [{ label: 'Ver la búsqueda completa', href: `/buscar?q=${enc(q)}` }];
      for (const d of docs.slice(0, 4)) {
        const href = docRoute(d.id);
        if (href) links.push({ label: `Abrir ${s(d.nombre, 60)}`, href });
      }
      return { ok: true, data, links: links.filter((l) => isAllowedLink(l.href)) };
    },
  },
  {
    name: 'buscar_expedientes',
    description: 'Busca expedientes propios del usuario por título (como en Documentos).',
    args: '{ "texto"?: "parte del título" }',
    async run(ctx, args) {
      const q = typeof args.texto === 'string' ? args.texto.trim().slice(0, 100) : '';
      const r = await ctx.loopback.get(`/drive/cases${q ? `?q=${enc(q)}` : ''}`, ctx.creds);
      if (!r.ok) return failure(r, 'buscar expedientes');
      const data = items(r.body).filter(isObj).slice(0, 25).map((c) => ({
        expediente: c.id, titulo: s(c.title), estado: c.status, carpeta: s(c.folderName), documentos: c.documentCount, creado: c.createdAt,
      }));
      return { ok: true, data, links: [{ label: 'Documentos', href: '/documentos' }] };
    },
  },
  {
    name: 'documentos_de_expediente',
    description: 'Documentos y anexos de un expediente en el que el usuario participa (dueño, firmante o destinatario).',
    args: '{ "expediente": "id del expediente" }',
    async run(ctx, args) {
      const id = idArg(args, 'expediente');
      if (!id) return { ok: false, data: { error: 'Falta el id del expediente (búscalo con buscar_expedientes).' } };
      // Puerta: esta ruta aplica la regla de participación del BFF (404 para quien no participa). Solo si pasa se listan
      // los documentos, para que el agente nunca vea más que la web aunque `/documents?caseId=` sea por tenant.
      const gate = await ctx.loopback.get(`/cases/${enc(id)}/attachments`, ctx.creds);
      if (!gate.ok) return failure(gate, 'abrir ese expediente');
      const docs = await ctx.loopback.get(`/documents?caseId=${enc(id)}&limit=25`, ctx.creds);
      if (!docs.ok) return failure(docs, 'listar los documentos del expediente');
      const data = {
        documentos: items(docs.body).filter(isObj).filter((d) => !d.attachmentKey).map((d) => ({ documento: d.id, nombre: s(d.filename), version: d.version, congelado: d.locked === true })),
        anexos: items(gate.body).filter(isObj).map((a) => ({ documento: a.documentId, nombre: s(a.filename), clave: s(a.attachmentKey) })),
      };
      const links = data.documentos.slice(0, 5).map((d) => ({ label: `Abrir ${s(d.nombre, 60)}`, href: `/documents/${String(d.documento)}` })).filter((l) => isAllowedLink(l.href));
      return { ok: true, data, links };
    },
  },
  {
    name: 'procesos_disponibles',
    description: 'Procesos publicados que el usuario puede iniciar, con sus pasos.',
    args: '{}',
    async run(ctx) {
      const r = await ctx.loopback.get('/process-definitions?published=true', ctx.creds);
      if (!r.ok) return failure(r, 'listar procesos');
      const data = items(r.body).filter(isObj).filter((p) => p.published !== false).slice(0, 30).map((p) => {
        const flow = isObj(p.flow) ? p.flow : {};
        return {
          clave: p.key, nombre: s(p.name), descripcion: s(p.description, 300), version: p.version,
          pasos: (Array.isArray(flow.steps) ? flow.steps : []).filter(isObj).map((st) => `${s(st.label)} (${s(st.role)})`),
          datos: (Array.isArray(flow.variables) ? flow.variables : []).filter(isObj).map((v) => `${s(v.label)}${v.required ? ' *' : ''}`),
        };
      });
      return { ok: true, data, links: [{ label: 'Nuevo envío', href: '/new' }] };
    },
  },
  {
    name: 'detalle_formato',
    description: 'Datos que pide un formato (clave, etiqueta, tipo, opciones) y sus pasos, para poder proponer llenarlo.',
    args: '{ "formato": "id del formato" }',
    async run(ctx, args) {
      const id = idArg(args, 'formato');
      if (!id) return { ok: false, data: { error: 'Falta el id del formato (búscalo con formatos_disponibles).' } };
      const r = await ctx.loopback.get(`/document-templates/${enc(id)}`, ctx.creds);
      if (!r.ok || !isObj(r.body)) return failure(r, 'leer ese formato');
      const t = r.body;
      const flow = isObj(t.flow) ? t.flow : {};
      return {
        ok: true,
        links: [{ label: `Abrir ${s(t.name, 60)}`, href: `/formatos/${id}` }].filter((l) => isAllowedLink(l.href)),
        data: {
          formato: t.id, nombre: s(t.name), publicado: t.published === true, descripcion: s(t.description, 300),
          datos: (Array.isArray(flow.variables) ? flow.variables : []).filter(isObj).map((v) => ({
            clave: v.key, etiqueta: s(v.label), tipo: v.type, obligatorio: v.required === true,
            ...(Array.isArray(v.options) ? { opciones: v.options.slice(0, 50) } : {}),
            ...(v.dependsOn || v.lookup ? { depende: true } : {}),
          })),
          pasos: (Array.isArray(flow.steps) ? flow.steps : []).filter(isObj).map((st) => ({
            paso: st.id, nombre: s(st.label), rol: st.role, quien: isObj(st.who) ? (st.who.type === 'ask' ? `pregunta: ${s(st.who.prompt)}` : st.who.type) : null,
          })),
          anexos: (Array.isArray(t.attachmentSpecs) ? t.attachmentSpecs : []).filter(isObj).map((a) => ({ nombre: s(a.label), obligatorio: a.required === true })),
        },
      };
    },
  },
  {
    name: 'revisar_antes_de_enviar',
    description: 'Vista previa de un formato con ciertos datos: qué pasos se activan, a quién le tocaría y qué datos obligatorios faltan. No envía nada.',
    args: '{ "formato": "id", "valores": { "clave": "valor" } }',
    async run(ctx, args) {
      const id = idArg(args, 'formato');
      if (!id) return { ok: false, data: { error: 'Falta el id del formato.' } };
      const raw = isObj(args.valores) ? args.valores : {};
      const values = Object.fromEntries(
        Object.entries(raw).slice(0, 60).filter(([k, v]) => /^[A-Za-z0-9_]{1,80}$/.test(k) && (typeof v === 'string' || typeof v === 'number')).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 500) : v]),
      );
      const r = await ctx.loopback.previewPost(`/document-templates/${enc(id)}/preview-flow`, ctx.creds, { values });
      if (!r.ok || !isObj(r.body)) return failure(r, 'revisar ese formato');
      const steps = (Array.isArray(r.body.steps) ? r.body.steps : []).filter(isObj);
      return {
        ok: true,
        links: [{ label: 'Abrir el formato', href: `/formatos/${id}` }].filter((l) => isAllowedLink(l.href)),
        data: {
          faltanObligatorios: Array.isArray(r.body.missing) ? r.body.missing.map((k) => s(k)) : [],
          pasos: steps.map((st) => ({
            paso: st.stepId, nombre: s(st.label), rol: st.role, activo: st.active !== false,
            quien: isObj(st.resolved) ? s(st.resolved.name) ?? 'resuelto por tabla' : st.unresolved ? 'la tabla no encontró a nadie' : Array.isArray(st.awaiting) ? 'faltan datos para saberlo' : isObj(st.who) ? s(st.who.type) : null,
          })),
        },
      };
    },
  },
  {
    name: 'formatos_disponibles',
    description: 'Formatos publicados que el usuario puede llenar y enviar (p. ej. vacaciones, gastos).',
    args: '{}',
    async run(ctx) {
      const r = await ctx.loopback.get('/document-templates', ctx.creds);
      if (!r.ok) return failure(r, 'listar formatos');
      const rows = items(r.body).filter(isObj).filter((t) => t.published === true).slice(0, 30);
      const data = rows.map((t) => ({ formato: t.id, nombre: s(t.name), descripcion: s(t.description, 300), categoria: s(t.category), campos: t.fieldCount, pasos: t.stepCount, anexos: t.attachmentCount }));
      const links = rows.slice(0, 5).map((t) => ({ label: `Llenar ${s(t.name, 60)}`, href: `/formatos/${String(t.id)}` })).filter((l) => isAllowedLink(l.href));
      return { ok: true, data, links };
    },
  },
];

export const TOOL_BY_NAME = new Map(AGENT_TOOLS.map((t) => [t.name, t]));

/** Texto de las herramientas para el prompt del sistema. */
export const toolCatalog = () => AGENT_TOOLS.map((t) => `- ${t.name} ${t.args}: ${t.description}`).join('\n');
