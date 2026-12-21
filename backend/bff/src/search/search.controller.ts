import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { SEARCH_MAX_LIMIT, SearchService, type SearchFacets, type SearchResult } from './search.service';

class FacetsQueryDto {
  @IsOptional() @IsString() @MaxLength(500)
  q?: string;
}

class SearchQueryDto {
  /** Texto libre con criterios etiquetados: `factura firmado:2026 estado:completada firmante:"Olga Ruiz"`. */
  @IsOptional() @IsString() @MaxLength(500)
  q?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(SEARCH_MAX_LIMIT)
  limit?: number;

  @IsOptional() @IsString() @MaxLength(100)
  cursor?: string;
}

/**
 * `GET /search?q=` — búsqueda avanzada para todos los roles, siempre con el alcance de quien busca (tenant, rol, RLS y
 * participación; ver `SearchService`). La usan la página Buscar, la paleta (Ctrl+K) y el asistente de chat.
 */
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  run(@Query() query: SearchQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<SearchResult> {
    return this.search.search(user.tenantId, { actorId: user.actorId, roles: user.roles ?? [] }, query);
  }

  /** `GET /search/facets?q=` — conteos por estado, método, mes de firma y firmante para la página Buscar. */
  @Get('facets')
  facets(@Query() query: FacetsQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<SearchFacets> {
    return this.search.facets(user.tenantId, { actorId: user.actorId, roles: user.roles ?? [] }, query);
  }
}
