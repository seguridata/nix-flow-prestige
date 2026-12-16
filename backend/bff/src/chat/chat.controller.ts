import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { AI_THROTTLE } from '../common/throttle-tracker';
import { CORRELATION_HEADER, resolveCorrelationId } from '../common/log-context';
import { ActionLogDto, ChatRequestDto, SaveDraftDto } from './chat.dto';
import { ChatService, type ChatActor } from './chat.service';

type ReqLike = { id?: unknown; headers?: Record<string, unknown> };

const header = (req: ReqLike, name: string) => {
  const v = req.headers?.[name];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

const actorOf = (u: AuthenticatedUser, req: ReqLike): ChatActor => {
  const correlationId = typeof req.id === 'string' && req.id ? req.id : resolveCorrelationId(req.headers?.[CORRELATION_HEADER]);
  const authorization = header(req, 'authorization');
  return {
    tenantId: u.tenantId,
    actorId: u.actorId,
    name: u.name,
    correlationId,
    roles: u.roles,
    // El agente consulta el BFF con ESTE token y ESTE tenant: mismos guards, roles y RLS que la web.
    creds: authorization ? { authorization, tenant: header(req, 'x-tenant-id') ?? u.tenantId, correlationId } : undefined,
  };
};

/**
 * Chat de IA. Cualquier usuario autenticado puede conversar: el agente consulta Prestige con el token del propio usuario,
 * así que ve exactamente lo que esa persona ve en la web. Guardar borradores de flujos/formatos sigue siendo de `admin`.
 * No hay ninguna ruta de publicar, firmar, enviar ni borrar.
 */
@Controller('chat')
@Throttle(AI_THROTTLE)
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  /** Responde (consultando con los permisos del usuario) y, si es admin, puede devolver propuestas validadas. No guarda nada. */
  @Post('messages')
  message(@Body() body: ChatRequestDto, @CurrentUser() user: AuthenticatedUser, @Req() req: ReqLike) {
    return this.chat.converse(actorOf(user, req), body.message, body.history, body.conversationId);
  }

  /** Constancia de que una acción propuesta en el chat se confirmó en la web (la ejecución va por la ruta normal). */
  @Post('actions/log')
  logAction(@Body() body: ActionLogDto, @CurrentUser() user: AuthenticatedUser, @Req() req: ReqLike) {
    return this.chat.recordAction(actorOf(user, req), body);
  }

  /** Guarda una propuesta como borrador (flujo sin publicar o borrador de formato). */
  @Roles('admin')
  @Post('drafts')
  save(@Body() body: SaveDraftDto, @CurrentUser() user: AuthenticatedUser, @Req() req: ReqLike) {
    return this.chat.saveDraft(actorOf(user, req), body);
  }

  @Roles('admin')
  @Get('drafts/templates')
  templates(@CurrentUser() user: AuthenticatedUser, @Req() req: ReqLike) {
    return this.chat.listTemplateDrafts(actorOf(user, req));
  }
}
