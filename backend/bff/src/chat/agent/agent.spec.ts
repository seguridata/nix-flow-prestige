import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiQuotaService } from '../../ai/ai-quota.service';
import type { LlmProvider, LlmRequest } from '../../ai/llm.types';
import { assertCanViewRequest } from '../../common/request-visibility';
import { ChatDraftsStore } from '../chat-drafts.store';
import { ChatService, MAX_TOOL_ROUNDS, type ChatActor } from '../chat.service';
import { AGENT_TOOLS, computeBlockers, isAllowedLink } from './agent-tools';
import { BffLoopback, type CallerCredentials, type LoopbackResult } from './bff-loopback';

const memRedis = { client: () => null } as never;

/** Loopback falso: registra cada llamada y responde según la ruta. Si una herramienta intentara POST, se nota aquí. */
function fakeLoopback(routes: Record<string, LoopbackResult>) {
  const calls: { method: string; path: string; creds: CallerCredentials }[] = [];
  const lb = {
    request: vi.fn(async (method: string, path: string, creds: CallerCredentials) => {
      calls.push({ method, path, creds });
      const key = Object.keys(routes).find((k) => path.startsWith(k));
      return key ? routes[key]! : { ok: false, status: 404, body: { message: 'no' } };
    }),
    get(path: string, creds: CallerCredentials) {
      return lb.request('GET', path, creds);
    },
    // Igual que el real: solo la vista previa de formato.
    previewPost(path: string, creds: CallerCredentials) {
      if (!/^\/document-templates\/[A-Za-z0-9_-]+\/preview-flow$/.test(path)) throw new Error('Ruta POST no permitida');
      return lb.request('POST', path, creds);
    },
  };
  return { lb: lb as unknown as BffLoopback, calls };
}

function setup(turns: string[], routes: Record<string, LoopbackResult> = {}) {
  const requests: LlmRequest[] = [];
  let i = 0;
  const provider: LlmProvider = {
    name: 'fake',
    async complete(req) {
      requests.push({ ...req, messages: [...req.messages] });
      return { text: turns[Math.min(i++, turns.length - 1)]!, model: 'm', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const audit = { append: vi.fn().mockResolvedValue({}) };
  const { lb, calls } = fakeLoopback(routes);
  const process = { createFromFlow: vi.fn() };
  const svc = new ChatService(provider, new AiQuotaService(memRedis), audit as never, process as never, new ChatDraftsStore(memRedis), lb);
  return { svc, requests, calls, audit, process };
}

const creds: CallerCredentials = { authorization: 'Bearer user-token', tenant: 'acme', correlationId: 'c1' };
const actor = (roles: string[] = ['signer']): ChatActor => ({ tenantId: 'acme', actorId: 'luis', name: 'Luis', correlationId: 'c1', roles, creds });
const say = (o: Record<string, unknown>) => JSON.stringify(o);

beforeEach(() => {
  Object.assign(process.env, { AI_RPM_PER_TENANT: '100', AI_MONTHLY_PER_TENANT: '1000' });
});
afterEach(() => vi.restoreAllMocks());

describe('Agente de chat: herramientas con el alcance del usuario', () => {
  it('consulta el BFF con el token y tenant del usuario, sin cambiarlos, y responde con los datos', async () => {
    const { svc, calls, requests } = setup(
      [say({ reply: 'Lo reviso…', tool_calls: [{ name: 'mis_pendientes_de_firma', args: { limit: 5 } }] }), say({ reply: 'Tienes 1 pendiente: Contrato.', tool_calls: [] })],
      { '/me/inbox': { ok: true, status: 200, body: { items: [{ signatureRequestId: 'r1', documentId: 'd1', documentTitle: 'Contrato', myTurn: true, status: 'EN_FIRMA', signers: [] }] } } },
    );
    const r = await svc.converse(actor(), '¿qué tengo pendiente?');
    expect(r.reply).toBe('Tienes 1 pendiente: Contrato.');
    expect(calls).toEqual([{ method: 'GET', path: '/me/inbox?limit=5', creds }]);
    expect(r.links).toEqual([{ label: 'Firmar: Contrato', href: '/documents/d1/firmar' }]);
    expect(r.tools).toEqual(['mis_pendientes_de_firma']);
    // El segundo turno lleva los resultados como bloque de datos; el token nunca llega al modelo.
    const second = JSON.stringify(requests[1]!.messages);
    expect(second).toContain('<resultados>');
    expect(second).not.toContain('user-token');
    expect(JSON.stringify(requests[0])).not.toContain('user-token');
  });

  it('enmascara datos personales que vengan en los resultados', async () => {
    const { svc, requests } = setup(
      [say({ reply: '…', tool_calls: [{ name: 'mis_envios', args: {} }] }), say({ reply: 'Listo', tool_calls: [] })],
      { '/me/sent': { ok: true, status: 200, body: [{ signatureRequestId: 'r1', documentTitle: 'Alta GODE880101HDFRRN09', pendingSigners: ['ana@acme.mx'] }] } },
    );
    const r = await svc.converse(actor(), 'mis envíos');
    const sent = JSON.stringify(requests[1]!.messages);
    expect(sent).not.toContain('ana@acme.mx');
    expect(sent).not.toContain('GODE880101HDFRRN09');
    expect(r.warnings.join(' ')).toMatch(/CORREO/);
  });

  it('rechaza herramientas que no están en la lista blanca (no hay firmar, aprobar, cancelar ni rutas libres)', async () => {
    const { svc, calls } = setup([
      say({ reply: '…', tool_calls: [{ name: 'firmar', args: { solicitud: 'r1' } }, { name: 'http_post', args: { path: '/signature-requests/r1/actions/sign' } }] }),
      say({ reply: 'No puedo firmar por ti; aquí está el enlace.', tool_calls: [] }),
    ]);
    const r = await svc.converse(actor(), 'firma por mí');
    expect(calls).toEqual([]);
    expect(r.tools).toEqual([]);
    const names = AGENT_TOOLS.map((t) => t.name).join(' ');
    expect(names).not.toMatch(/firmar$|sign|aprobar|rechazar|cancel|delegar|complet/);
  });

  it('las herramientas solo hacen GET, salvo la vista previa sin efectos', async () => {
    const all = AGENT_TOOLS.map((t) => ({ name: t.name, args: { solicitud: 'r1', documento: 'd1', expediente: 'c1', formato: 't1', texto: 'x', consulta: 'firmado:2026' } }));
    const ok = { ok: true, status: 200, body: { items: [], id: 'r1', documentId: 'd1', signers: [] } };
    // Máximo 4 herramientas por ronda y MAX_TOOL_ROUNDS rondas por mensaje: se reparten en varias conversaciones.
    const chunks: (typeof all)[] = [];
    for (let i = 0; i < all.length; i += 4) chunks.push(all.slice(i, i + 4));
    const turns: string[] = [];
    for (let i = 0; i < chunks.length; i += MAX_TOOL_ROUNDS) {
      for (const c of chunks.slice(i, i + MAX_TOOL_ROUNDS)) turns.push(say({ reply: '…', tool_calls: c }));
      turns.push(say({ reply: 'fin', tool_calls: [] }));
    }
    const { svc, calls } = setup(turns, { '/': ok });
    for (let i = 0; i < chunks.length; i += MAX_TOOL_ROUNDS) await svc.converse(actor(), 'todo');
    expect(new Set(calls.map((c) => c.path.split('?')[0]!.split('/')[1])).size).toBeGreaterThan(5);
    expect(calls.some((c) => c.path.startsWith('/search?q=firmado%3A2026'))).toBe(true);
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual(['/document-templates/t1/preview-flow']);
    expect(calls.filter((c) => c.method !== 'GET').every((c) => /\/preview-flow$/.test(c.path))).toBe(true);
  });

  it('buscar: pasa la consulta al BFF con el token del usuario y solo enlaza rutas permitidas', async () => {
    const tool = AGENT_TOOLS.find((t) => t.name === 'buscar')!;
    const { lb, calls } = fakeLoopback({
      '/search': {
        ok: true,
        status: 200,
        body: {
          criterios: [{ etiqueta: 'Firmado: 2026' }],
          avisos: [],
          documentos: [{ id: 'd1', nombre: 'contrato.pdf', creado: '2026-03-02T18:00:00Z', expediente: { titulo: 'C' }, solicitud: { id: 'r1', estado: 'COMPLETADA', firmantes: [{ nombre: 'Olga', estado: 'FIRMADO', firmo: '2026-03-04T18:00:00Z' }] } }],
          personas: [],
          siguiente: null,
        },
      },
    });
    const creds = { authorization: 'Bearer t', tenantId: 'acme' } as unknown as CallerCredentials;
    const out = await tool.run({ creds, loopback: lb, actorId: 'olga' }, { consulta: 'firmado:2026 firmante:"Olga R"' });
    expect(calls[0]!.path).toBe(`/search?q=${encodeURIComponent('firmado:2026 firmante:"Olga R"')}&limit=10`);
    expect(calls[0]!.creds).toBe(creds);
    expect(out.ok).toBe(true);
    expect(JSON.stringify(out.data)).toContain('Olga: FIRMADO (2026-03-04)');
    expect(out.links!.map((l) => l.href)).toEqual([`/buscar?q=${encodeURIComponent('firmado:2026 firmante:"Olga R"')}`, '/documents/d1']);
    expect(out.links!.every((l) => isAllowedLink(l.href))).toBe(true);
    expect(isAllowedLink('/buscar?q=<script>')).toBe(false);
    expect((await tool.run({ creds, loopback: lb, actorId: 'olga' }, {})).ok).toBe(false);
  });

  it('el loopback real rechaza cualquier POST que no sea vista previa', async () => {
    const lb = new BffLoopback();
    expect(() => lb.previewPost('/signature-requests/r1/actions/sign', creds, {})).toThrow();
    expect(() => lb.previewPost('/document-templates/t1/instantiate', creds, {})).toThrow();
  });

  it('un 404/403 del BFF se le dice al modelo como "no tienes acceso", sin buscar por otro lado', async () => {
    const { svc, calls, requests } = setup(
      [say({ reply: '…', tool_calls: [{ name: 'estado_de_solicitud', args: { solicitud: 'ajena' } }] }), say({ reply: 'No tienes acceso a esa solicitud.', tool_calls: [] })],
      { '/signature-requests/ajena/status': { ok: false, status: 404, body: { message: 'Solicitud de firma no encontrada' } } },
    );
    await svc.converse(actor(), 'estado de ajena');
    expect(calls.map((c) => c.path)).toEqual(['/signature-requests/ajena/status']);
    expect(JSON.stringify(requests[1]!.messages)).toMatch(/no existe o no tienes acceso/);
  });

  it('los documentos de un expediente solo se listan si la puerta de participación del BFF lo permite', async () => {
    const { svc, calls } = setup(
      [say({ reply: '…', tool_calls: [{ name: 'documentos_de_expediente', args: { expediente: 'c9' } }] }), say({ reply: 'Sin acceso', tool_calls: [] })],
      { '/cases/c9/attachments': { ok: false, status: 404, body: {} }, '/documents': { ok: true, status: 200, body: [{ id: 'x' }] } },
    );
    await svc.converse(actor(), 'docs de c9');
    expect(calls.map((c) => c.path)).toEqual(['/cases/c9/attachments']);
  });

  it('acota las rondas de herramientas', async () => {
    const loop = say({ reply: '…', tool_calls: [{ name: 'mi_resumen', args: {} }] });
    const { svc, requests } = setup([loop], { '/me/snapshot': { ok: true, status: 200, body: { unread: 0 } } });
    await svc.converse(actor(), 'resumen');
    expect(requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
  });

  it('solo un admin recibe propuestas de borrador; el resto no', async () => {
    const flow = { order: 'SECUENCIAL', slaHours: 72, variables: [], steps: [{ id: 'a', label: 'Firma', role: 'FIRMANTE', who: { type: 'initiator' } }] };
    const answer = say({ reply: 'Propuesta', tool_calls: [], proposals: [{ kind: 'flow', name: 'Flujo X', description: 'x', flow }] });
    const signer = await setup([answer]).svc.converse(actor(['signer']), 'arma un flujo');
    expect(signer.proposals).toEqual([]);
    const admin = setup([answer]);
    const r = await admin.svc.converse(actor(['admin']), 'arma un flujo');
    expect(r.proposals).toHaveLength(1);
    expect(admin.requests[0]!.system).toMatch(/PROPONER borradores/);
  });

  it('el audit guarda nombres de herramienta, no argumentos ni resultados', async () => {
    const { svc, audit } = setup(
      [say({ reply: '…', tool_calls: [{ name: 'buscar_expedientes', args: { texto: 'Juan Pérez' } }] }), say({ reply: 'ok', tool_calls: [] })],
      { '/drive/cases': { ok: true, status: 200, body: [{ id: 'c1', title: 'Expediente Juan Pérez' }] } },
    );
    await svc.converse(actor(), 'busca Juan Pérez');
    const payload = JSON.stringify(audit.append.mock.calls[0]![0]);
    expect(payload).toContain('buscar_expedientes');
    expect(payload).not.toContain('Juan');
  });
});

describe('computeBlockers', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  it('dice de quién es el turno en orden secuencial y lo vencido', () => {
    const out = computeBlockers(
      {
        status: 'EN_FIRMA', order: 'SECUENCIAL', expiresAt: '2026-12-10T00:00:00Z',
        signers: [{ signerId: 'a', name: 'Ana', status: 'FIRMADO', sortOrder: 0 }, { signerId: 'b', name: 'Beto', status: 'PENDIENTE', sortOrder: 1 }, { signerId: 'luis', name: 'Luis', status: 'PENDIENTE', sortOrder: 2 }],
      },
      { tasks: [{ name: 'Revisión legal', status: 'ASIGNADA', signerId: 'b', dueAt: '2026-12-12T00:00:00Z' }], run: { status: 'ACTIVO' } },
      'luis',
      now,
    );
    expect(out).toEqual([
      'Venció el 2026-12-10 sin completarse.',
      'Es turno de Beto; después faltan 1.',
      'La tarea «Revisión legal» de b está vencida desde 2026-12-12.',
    ]);
  });
  it('reconoce cuando es tu turno y cuando ya terminó', () => {
    expect(computeBlockers({ status: 'EN_FIRMA', order: 'SECUENCIAL', signers: [{ signerId: 'luis', status: 'PENDIENTE' }] }, null, 'luis', now)).toEqual(['Es turno de ti; después faltan 0.']);
    expect(computeBlockers({ status: 'COMPLETADA', signers: [] }, null, 'luis', now)).toEqual([]);
    expect(computeBlockers({ status: 'RECHAZADA', signers: [] }, { run: { status: 'FALLIDO' } }, 'luis', now)).toHaveLength(2);
  });
});

describe('isAllowedLink', () => {
  it('solo acepta rutas internas conocidas', () => {
    expect(isAllowedLink('/documents/abc-1/firmar')).toBe(true);
    expect(isAllowedLink('/inbox')).toBe(true);
    for (const bad of ['https://evil.test', '//evil.test', '/documents/a/../admin', 'javascript:alert(1)', '/configuracion/seguridad']) expect(isAllowedLink(bad)).toBe(false);
  });
});

describe('BffLoopback', () => {
  it('reenvía solo Authorization, tenant y correlación, y rechaza rutas no internas', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"a":1}', { status: 200 }));
    vi.stubEnv('CHAT_LOOPBACK_URL', 'http://bff.internal:3000/');
    const lb = new BffLoopback();
    expect(await lb.get('/me/inbox', creds)).toEqual({ ok: true, status: 200, body: { a: 1 } });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://bff.internal:3000/me/inbox');
    expect(init!.headers).toEqual({ authorization: 'Bearer user-token', accept: 'application/json', 'x-tenant-id': 'acme', 'x-correlation-id': 'c1' });
    await expect(lb.get('https://evil.test/x', creds)).rejects.toThrow();
    await expect(lb.get('//evil.test/x', creds)).rejects.toThrow();
    await expect(lb.get('/a/../b', creds)).rejects.toThrow();
    vi.unstubAllEnvs();
  });
});

describe('assertCanViewRequest (A-07 en estado y bloqueantes)', () => {
  const prisma = (found: boolean) => ({ signatureRequest: { findFirst: vi.fn(async () => (found ? { id: 'r1' } : null)) } }) as never;
  it('emisor, admin y auditor ven las del tenant sin consulta extra', async () => {
    const p = prisma(false);
    await expect(assertCanViewRequest(p, 'r1', 'acme', { actorId: 'x', roles: ['sender'] })).resolves.toBeUndefined();
    expect((p as { signatureRequest: { findFirst: ReturnType<typeof vi.fn> } }).signatureRequest.findFirst).not.toHaveBeenCalled();
  });
  it('un firmante solo ve las suyas (404 si no participa)', async () => {
    await expect(assertCanViewRequest(prisma(true), 'r1', 'acme', { actorId: 'luis', roles: ['signer'] })).resolves.toBeUndefined();
    await expect(assertCanViewRequest(prisma(false), 'r1', 'acme', { actorId: 'luis', roles: ['signer'] })).rejects.toBeInstanceOf(NotFoundException);
  });
  it('filtra por tenant y por participación', async () => {
    const p = prisma(true);
    await assertCanViewRequest(p, 'r1', 'acme', { actorId: 'luis', roles: [] });
    const where = (p as { signatureRequest: { findFirst: ReturnType<typeof vi.fn> } }).signatureRequest.findFirst.mock.calls[0]![0].where;
    expect(where).toMatchObject({ id: 'r1', tenantId: 'acme' });
    expect(JSON.stringify(where.OR)).toContain('luis');
  });
});

describe('Acciones propuestas (fase 2): el agente prepara, la persona confirma', () => {
  const finalWith = (actions: unknown[]) => say({ reply: 'Quedó lista para que la confirmes.', tool_calls: [], actions });

  it('nunca escribe: preparar solo hace GET y devuelve una tarjeta', async () => {
    const { svc, calls } = setup([finalWith([{ type: 'crear_expediente', args: { titulo: 'Contrato proveedor 2027' } }])]);
    const r = await svc.converse(actor(), 'crea un expediente');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(r.actions).toEqual([expect.objectContaining({ type: 'crear_expediente', ready: true, destructive: false, payload: { title: 'Contrato proveedor 2027' } })]);
  });

  it('descarta tipos fuera de la lista (firmar, aprobar, delegar…) y lo dice', async () => {
    const { svc } = setup([finalWith([{ type: 'firmar', args: { solicitud: 'r1' } }, { type: 'aprobar_tarea', args: {} }])]);
    const r = await svc.converse(actor(), 'firma y aprueba');
    expect(r.actions).toEqual([]);
    expect(r.rejected.join(' ')).toMatch(/firmar/);
  });

  it('cancelar: si el usuario no ve la solicitud, no se propone', async () => {
    const { svc } = setup([finalWith([{ type: 'cancelar_solicitud', args: { solicitud: 'ajena' } }])], {
      '/signature-requests/ajena/status': { ok: false, status: 404, body: {} },
    });
    const r = await svc.converse(actor(['sender']), 'cancela la ajena');
    expect(r.actions[0]).toMatchObject({ ready: false, warnings: ['No existe o no tienes acceso.'] });
  });

  it('cancelar: tarjeta destructiva con resumen; cerrada no se puede', async () => {
    const open = setup([finalWith([{ type: 'cancelar_solicitud', args: { solicitud: 'r1' } }])], {
      '/signature-requests/r1/status': { ok: true, status: 200, body: { id: 'r1', status: 'EN_FIRMA', documentId: 'd1', signers: [{ status: 'FIRMADO' }, { status: 'PENDIENTE' }] } },
      '/documents/d1': { ok: true, status: 200, body: { filename: 'Contrato.pdf' } },
    });
    const r = await open.svc.converse(actor(['sender']), 'cancela r1');
    expect(r.actions[0]).toMatchObject({ ready: true, destructive: true, title: 'Cancelar la solicitud de «Contrato.pdf»', payload: { requestId: 'r1' } });
    const closed = setup([finalWith([{ type: 'cancelar_solicitud', args: { solicitud: 'r1' } }])], {
      '/signature-requests/r1/status': { ok: true, status: 200, body: { id: 'r1', status: 'COMPLETADA', signers: [] } },
    });
    expect((await closed.svc.converse(actor(['sender']), 'cancela r1')).actions[0]).toMatchObject({ ready: false });
  });

  it('formato: valores enmascarados u opciones inválidas se dejan vacíos para que la persona los escriba', async () => {
    const template = {
      id: 't1', name: 'Vacaciones', published: true, fields: [{ key: 'nombre', prefill: 'user.name' }],
      flow: {
        variables: [
          { key: 'nombre', label: 'Nombre', type: 'text', required: true },
          { key: 'rfc', label: 'RFC', type: 'text', required: true },
          { key: 'tipo', label: 'Tipo', type: 'select', required: true, options: ['Días', 'Medio día'] },
          { key: 'inicio', label: 'Inicio', type: 'date', required: true },
        ],
        steps: [{ id: 'jefe', label: 'Jefe', role: 'FIRMANTE', who: { type: 'ask', prompt: '¿Quién es tu jefe?' } }],
      },
    };
    const { svc } = setup(
      [finalWith([{ type: 'llenar_formato', args: { formato: 't1', valores: { rfc: '[RFC]', tipo: 'Semana', inicio: '2027-01-05' }, firmantes: { jefe: 'Beto' } } }])],
      { '/document-templates/t1': { ok: true, status: 200, body: template } },
    );
    const r = await svc.converse(actor(), 'pide vacaciones desde el 5 de enero, mi jefe es Beto');
    const a = r.actions[0]!;
    expect(a).toMatchObject({ type: 'llenar_formato', ready: true, payload: { templateId: 't1' }, askSteps: [{ stepId: 'jefe', hint: 'Beto', prompt: '¿Quién es tu jefe?' }] });
    const byKey = Object.fromEntries((a.fields ?? []).map((f) => [f.key, f]));
    expect(byKey.rfc!.value).toBe('');
    expect(byKey.tipo!.value).toBe('');
    expect(byKey.inicio!.value).toBe('2027-01-05');
    expect(byKey.nombre!.prefill).toBe('user.name');
    expect(a.warnings.join(' ')).toMatch(/RFC/);
  });

  it('formato con anexos obligatorios: no se confirma en el chat, se manda a la pantalla', async () => {
    const { svc } = setup([finalWith([{ type: 'llenar_formato', args: { formato: 't2' } }])], {
      '/document-templates/t2': { ok: true, status: 200, body: { id: 't2', name: 'Gasto', published: true, flow: { variables: [], steps: [] }, attachmentSpecs: [{ key: 'f', label: 'Factura', required: true }] } },
    });
    const a = (await svc.converse(actor(), 'gasto')).actions[0]!;
    expect(a).toMatchObject({ ready: false, link: { href: '/formatos/t2' } });
  });
});
