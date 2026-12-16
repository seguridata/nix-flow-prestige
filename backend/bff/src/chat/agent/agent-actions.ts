import type { ToolContext } from './agent-tools';

/**
 * Fase 2 — acciones que ESCRIBEN. El agente nunca las ejecuta.
 *
 *  1. El modelo pide una acción (`actions` en su JSON).
 *  2. El servidor la valida y la completa con consultas hechas con el token del usuario (`prepareAction`): si el usuario no
 *     ve el formato o la solicitud, la acción ni siquiera se propone.
 *  3. La web muestra una tarjeta con el resumen exacto. Solo el clic de la persona en «Confirmar» la ejecuta, y la ejecuta
 *     la web por su ruta de siempre (`POST /cases`, `POST /document-templates/:id/instantiate`,
 *     `POST /signature-requests/:id/actions/cancel`), con su sesión. El BFF vuelve a decidir permisos en ese momento.
 *
 * No existe ninguna acción de firmar, aprobar, rechazar, consentir, delegar ni completar tareas.
 */

export const ACTION_TYPES = ['crear_expediente', 'llenar_formato', 'cancelar_solicitud'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export const MAX_ACTIONS_PER_REPLY = 2;

export interface ActionField {
  key: string;
  label: string;
  type: 'text' | 'date' | 'number' | 'select';
  required: boolean;
  options?: string[];
  /** Valor sugerido por el asistente; la persona lo puede corregir en la tarjeta. Nunca se reconstruye un dato enmascarado. */
  value: string;
  /** El formato lo llena solo (nombre, correo, fecha de hoy) si se deja vacío. */
  prefill?: string;
}

export interface ActionAskStep {
  stepId: string;
  label: string;
  prompt: string;
  /** Nombre que mencionó la persona; solo es una pista para el buscador. La persona elige en el directorio. */
  hint?: string;
}

export interface PreparedAction {
  type: ActionType;
  title: string;
  summary: string[];
  warnings: string[];
  /** false = no se puede confirmar desde el chat; se ofrece `link` para terminar en la pantalla. */
  ready: boolean;
  destructive: boolean;
  link?: { label: string; href: string };
  /** Datos para la tarjeta y para la llamada que hará la web. */
  payload: Record<string, unknown>;
  fields?: ActionField[];
  askSteps?: ActionAskStep[];
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const enc = encodeURIComponent;
const MASKED = /\[(CURP|RFC|CORREO|CUENTA|CLAVE_ELECTOR|etiqueta)\]/;

export interface ActionRequest {
  type: string;
  args: Record<string, unknown>;
}

/** Lee `actions` del JSON del modelo. Tipos fuera de la lista blanca se descartan. */
export function parseActions(raw: unknown): { requests: ActionRequest[]; dropped: string[] } {
  if (!isObj(raw) || !Array.isArray(raw.actions)) return { requests: [], dropped: [] };
  const dropped: string[] = [];
  const requests: ActionRequest[] = [];
  for (const a of raw.actions.filter(isObj)) {
    const type = typeof a.type === 'string' ? a.type : '';
    if (!(ACTION_TYPES as readonly string[]).includes(type)) {
      dropped.push(`Acción no disponible desde el chat: ${type.slice(0, 40) || '(sin tipo)'}.`);
      continue;
    }
    if (requests.length < MAX_ACTIONS_PER_REPLY) requests.push({ type, args: isObj(a.args) ? a.args : {} });
  }
  return { requests, dropped };
}

const fail = (type: ActionType, title: string, reason: string, link?: PreparedAction['link']): PreparedAction => ({
  type, title, summary: [], warnings: [reason], ready: false, destructive: false, payload: {}, ...(link ? { link } : {}),
});

const denied = (status: number) =>
  status === 403 ? 'Tu cuenta no tiene permiso para esto.' : status === 404 ? 'No existe o no tienes acceso.' : 'Prestige no respondió como se esperaba.';

/** Valida y completa una acción con lo que el usuario puede ver. Nunca escribe. */
export async function prepareAction(ctx: ToolContext, req: ActionRequest): Promise<PreparedAction> {
  const type = req.type as ActionType;
  const a = req.args;

  if (type === 'crear_expediente') {
    const title = str(a.titulo, 200);
    if (title.length < 3) return fail(type, 'Crear expediente', 'El título debe tener entre 3 y 200 caracteres.');
    if (MASKED.test(title)) return fail(type, 'Crear expediente', 'El título trae datos que se ocultaron a la IA; escríbelo tú en Documentos.', { label: 'Documentos', href: '/documentos' });
    const folderId = typeof a.carpeta === 'string' && UUID.test(a.carpeta) ? a.carpeta : undefined;
    return {
      type, title: 'Crear expediente', summary: [`Título: ${title}`, folderId ? 'En la carpeta indicada' : 'En la raíz de Mis documentos'],
      warnings: [], ready: true, destructive: false, payload: { title, ...(folderId ? { folderId } : {}) },
    };
  }

  if (type === 'cancelar_solicitud') {
    const id = typeof a.solicitud === 'string' && ID.test(a.solicitud.trim()) ? a.solicitud.trim() : '';
    if (!id) return fail(type, 'Cancelar solicitud', 'Falta el id de la solicitud.');
    const r = await ctx.loopback.get(`/signature-requests/${enc(id)}/status`, ctx.creds);
    if (!r.ok || !isObj(r.body)) return fail(type, 'Cancelar solicitud', denied(r.status));
    const req2 = r.body;
    if (req2.status !== 'PENDIENTE' && req2.status !== 'EN_FIRMA') return fail(type, 'Cancelar solicitud', `La solicitud ya está ${String(req2.status).toLowerCase()}; no se puede cancelar.`);
    let docName = 'el documento';
    if (typeof req2.documentId === 'string' && ID.test(req2.documentId)) {
      const d = await ctx.loopback.get(`/documents/${enc(req2.documentId)}`, ctx.creds);
      if (d.ok && isObj(d.body) && typeof d.body.filename === 'string') docName = `«${d.body.filename.slice(0, 120)}»`;
    }
    const signers = (Array.isArray(req2.signers) ? req2.signers : []).filter(isObj);
    const pending = signers.filter((x) => x.status === 'PENDIENTE' || x.status === 'EN_PROCESO');
    return {
      type, title: `Cancelar la solicitud de ${docName}`,
      summary: [
        `Las ${pending.length} firmas pendientes quedan rechazadas y la solicitud deja de avanzar.`,
        signers.some((x) => x.status === 'FIRMADO') ? 'Las firmas que ya se hicieron se conservan en la evidencia.' : 'Nadie ha firmado todavía.',
        'No se puede deshacer.',
      ],
      warnings: [], ready: true, destructive: true, payload: { requestId: id },
      link: typeof req2.documentId === 'string' && ID.test(req2.documentId) ? { label: 'Ver documento', href: `/documents/${req2.documentId}` } : undefined,
    };
  }

  // llenar_formato
  const id = typeof a.formato === 'string' && ID.test(a.formato.trim()) ? a.formato.trim() : '';
  if (!id) return fail(type, 'Llenar formato', 'Falta el formato (búscalo con formatos_disponibles).', { label: 'Formatos', href: '/formatos' });
  const r = await ctx.loopback.get(`/document-templates/${enc(id)}`, ctx.creds);
  if (!r.ok || !isObj(r.body)) return fail(type, 'Llenar formato', denied(r.status), { label: 'Formatos', href: '/formatos' });
  const t = r.body;
  const link = { label: 'Abrir el formato', href: `/formatos/${id}` };
  if (t.published !== true) return fail(type, `Llenar «${str(t.name, 120)}»`, 'El formato no está publicado.', link);
  const flow = isObj(t.flow) ? t.flow : {};
  const fieldsMeta = (Array.isArray(t.fields) ? t.fields : []).filter(isObj);
  const values = isObj(a.valores) ? a.valores : {};
  const warnings: string[] = [];
  const fields: ActionField[] = (Array.isArray(flow.variables) ? flow.variables : []).filter(isObj).slice(0, 60).map((v) => {
    const key = str(v.key, 80);
    const type = (['text', 'date', 'number', 'select'].includes(String(v.type)) ? v.type : 'text') as ActionField['type'];
    const options = Array.isArray(v.options) ? v.options.filter((o): o is string => typeof o === 'string').slice(0, 100) : undefined;
    let value = str(values[key], 500);
    if (MASKED.test(value)) {
      warnings.push(`«${str(v.label, 80)}» se ocultó a la IA por ser un dato personal: escríbelo tú.`);
      value = '';
    }
    if (type === 'select' && value && options && !options.includes(value)) value = '';
    if (type === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) value = '';
    if (type === 'number' && value && Number.isNaN(Number(value))) value = '';
    const prefill = fieldsMeta.find((f) => f.key === key && typeof f.prefill === 'string')?.prefill as string | undefined;
    return { key, label: str(v.label, 120) || key, type, required: v.required === true, ...(options ? { options } : {}), value, ...(prefill ? { prefill } : {}) };
  });
  // Las variables con opciones dependientes o calculadas se llenan mejor en la pantalla del formato.
  const complex = (Array.isArray(flow.variables) ? flow.variables : []).filter(isObj).some((v) => v.dependsOn || v.lookup) || (Array.isArray(flow.derived) && flow.derived.length > 0);
  const suggested = isObj(a.firmantes) ? a.firmantes : {};
  const askSteps: ActionAskStep[] = (Array.isArray(flow.steps) ? flow.steps : []).filter(isObj)
    .filter((s) => isObj(s.who) && s.who.type === 'ask')
    .map((s) => {
      const stepId = str(s.id, 80);
      const hint = str(suggested[stepId], 80);
      return { stepId, label: str(s.label, 120), prompt: str(isObj(s.who) ? s.who.prompt : '', 200) || '¿Quién?', ...(hint && !MASKED.test(hint) ? { hint } : {}) };
    });
  const specs = Array.isArray(t.attachmentSpecs) ? t.attachmentSpecs.filter(isObj) : [];
  const needsFiles = specs.some((s) => s.required === true || Number(s.min ?? 0) > 0);
  if (needsFiles) warnings.push('Este formato pide anexos; adjúntalos en la pantalla del formato.');
  if (complex) warnings.push('Este formato tiene datos que dependen de otros o de tablas; termínalo en la pantalla del formato.');
  const title = str(a.titulo, 200);
  return {
    type,
    title: `Enviar «${str(t.name, 120)}»`,
    summary: [
      'Se crea el documento con estos datos y se envía a firma según el flujo del formato.',
      askSteps.length ? `Eliges a ${askSteps.length === 1 ? 'una persona' : `${askSteps.length} personas`} del directorio.` : 'El flujo ya sabe a quién enviarlo.',
      'Firmar lo hace cada persona desde su bandeja.',
    ],
    warnings,
    ready: !needsFiles && !complex,
    destructive: false,
    link,
    payload: { templateId: id, ...(title && !MASKED.test(title) ? { title } : {}) },
    fields,
    askSteps,
  };
}

/** Texto para el prompt del sistema. */
export const actionCatalog = () =>
  [
    '- crear_expediente { "titulo": "3 a 200 caracteres", "carpeta"?: "uuid" }',
    '- llenar_formato { "formato": "id", "valores": { "clave_de_variable": "valor" }, "firmantes"?: { "id_de_paso": "nombre que dijo la persona" }, "titulo"?: "texto" } (antes usa detalle_formato para conocer las claves)',
    '- cancelar_solicitud { "solicitud": "id" } (solo si la persona lo pidió de forma explícita)',
  ].join('\n');
