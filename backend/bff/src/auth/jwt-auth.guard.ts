import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { IS_PUBLIC_KEY } from './public.decorator';

/**
 * Claims que nos interesan del access token de Keycloak, ya normalizados
 * para el resto del backend. Keycloak agrega roles de realm bajo
 * `realm_access.roles` (no es un claim estándar de OIDC, es propio de KC).
 */
export interface AuthenticatedUser {
  sub: string;
  preferredUsername?: string;
  name?: string;
  email?: string;
  /** Identidad de negocio: hoy = preferred_username (los usuarios del realm son maria/carlos/roberto). */
  actorId: string;
  tenantId: string;
  /** UUID del `Tenant` elegido (lo fija `TenantContextGuard`); `TenantMembership` y `Policy` lo guardan en `tenantId`. */
  tenantUuid?: string;
  roles: string[];
  /** `auth_time` del token (epoch s): cuándo se autenticó el usuario. Para `A-11` step-up. */
  authTime?: number;
  raw: JWTPayload;
}

interface KeycloakAccessToken extends JWTPayload {
  preferred_username?: string;
  name?: string;
  email?: string;
  tenant?: string;
  azp?: string;
  auth_time?: number;
  realm_access?: { roles?: string[] };
}

/**
 * Guard global de autenticación contra Keycloak (realm "prestige").
 *
 * Verifica el access token (Bearer) usando las llaves públicas del realm
 * (JWKS), obtenidas y cacheadas automáticamente por `createRemoteJWKSet`
 * desde KEYCLOAK_ISSUER + "/protocol/openid-connect/certs".
 *
 * Se registra como APP_GUARD en AuthModule, por lo que protege TODAS las
 * rutas por default. Las rutas marcadas con @Public() (ver public.decorator.ts)
 * se saltan la verificación — hoy eso incluye prácticamente todos los
 * endpoints existentes, porque el frontend todavía no implementa el login
 * real contra Keycloak. La lógica de verificación en sí es real y funcional:
 * quitar @Public() de una ruta activa su protección de inmediato.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  private readonly issuer = process.env.KEYCLOAK_ISSUER;

  // createRemoteJWKSet cachea el JWKS internamente (y refresca ante un
  // kid desconocido), así que basta con una sola instancia para todo
  // el ciclo de vida del proceso.
  private readonly jwks = this.issuer
    ? createRemoteJWKSet(new URL(`${this.issuer}/protocol/openid-connect/certs`))
    : undefined;

  constructor(private readonly reflector: Reflector) {
    if (!this.issuer) {
      this.logger.warn(
        'KEYCLOAK_ISSUER no está definido: todas las rutas no marcadas @Public() fallarán con 401.',
      );
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const token = this.extractBearerToken(request.headers?.authorization);

    if (!token) {
      throw new UnauthorizedException('Falta el header Authorization: Bearer <token>');
    }
    if (!this.issuer || !this.jwks) {
      throw new UnauthorizedException('KEYCLOAK_ISSUER no configurado en el servidor');
    }

    try {
      const { payload } = await jwtVerify<KeycloakAccessToken>(token, this.jwks, {
        issuer: this.issuer,
      });
      assertAudience(payload);
      const tenantClaim = typeof payload.tenant === 'string' ? payload.tenant.trim() : '';
      // Fail-closed: sin claim `tenant` no hay aislamiento posible. Ya no se
      // asume 'seguridata'. El realm publica el claim (mapper `tenant`).
      if (!tenantClaim) {
        this.logger.warn(`Token sin claim tenant (sub=${payload.sub ?? '?'}): rechazado`);
        throw new UnauthorizedException('El token no trae el claim tenant');
      }

      request.user = {
        sub: payload.sub ?? '',
        preferredUsername: payload.preferred_username,
        name: payload.name,
        email: payload.email,
        actorId: payload.preferred_username ?? payload.sub ?? '',
        tenantId: tenantClaim,
        roles: payload.realm_access?.roles ?? [],
        authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
        raw: payload,
      } satisfies AuthenticatedUser;

      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.debug(`Verificación de JWT fallida: ${(err as Error).message}`);
      throw new UnauthorizedException('Token inválido o expirado');
    }
  }

  private extractBearerToken(authorizationHeader?: string): string | undefined {
    if (!authorizationHeader) return undefined;
    const [scheme, token] = authorizationHeader.split(' ');
    return scheme === 'Bearer' && token ? token : undefined;
  }
}

/** Cliente OAuth y scope del MCP (deploy/keycloak/provision-mcp.mjs). */
const MCP_CLIENT_ID = 'prestige-mcp-client';
const MCP_SCOPE = 'prestige:read';

/**
 * Validación de audiencia, compartida con el gateway realtime.
 *
 * Los tokens del MCP se rechazan SIEMPRE: los emite el mismo realm con los roles de la persona, pero ella solo consintió
 * lectura en `/mcp`. Aceptarlos aquí dejaría a un asistente enviar, firmar o administrar con ese permiso de lectura.
 *
 * Además, si `KEYCLOAK_AUDIENCE` está definida, el token debe traerla en `aud` o como `azp` (Keycloak suele emitir el
 * client id como `azp` y solo agrega `aud` con un audience mapper).
 */
export function assertAudience(payload: { aud?: string | string[]; azp?: string; scope?: unknown }): void {
  const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
  if (payload.azp === MCP_CLIENT_ID || scopes.includes(MCP_SCOPE)) {
    throw new UnauthorizedException('Token emitido solo para el MCP de lectura');
  }
  const expected = process.env.KEYCLOAK_AUDIENCE?.trim();
  if (!expected) return;
  const aud = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (aud.includes(expected) || payload.azp === expected) return;
  throw new UnauthorizedException('Token emitido para otra audiencia');
}
