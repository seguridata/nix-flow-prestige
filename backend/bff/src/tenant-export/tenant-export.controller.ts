import { Controller, Get, Logger, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { RlsSystemForPlatformAdmin } from '../prisma/rls-tenant.interceptor';
import { ControlPlaneService } from '../control-plane/control-plane.service';
import { TenantExportService, type ExportSink } from './tenant-export.service';

/**
 * Exportación de los datos de un tenant en ZIP (portabilidad / salida del cliente). El admin del tenant exporta el
 * suyo; el operador de plataforma, cualquiera. El ZIP se transmite mientras se arma: no se guarda en el servidor.
 */
@ApiTags('control-plane')
@Roles('admin')
@RlsSystemForPlatformAdmin('Exportación de un tenant por el operador de plataforma')
@Controller('admin')
export class TenantExportController {
  private readonly log = new Logger(TenantExportController.name);

  constructor(
    private readonly cp: ControlPlaneService,
    private readonly exporter: TenantExportService,
  ) {}

  /** `?archivos=false` exporta solo los datos (sin documentos ni capturas). */
  @Get('tenants/:tenant/export')
  async export(
    @Param('tenant') tenantParam: string,
    @Query('archivos') archivos: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ): Promise<void> {
    await this.cp.assertOwnTenant(tenantParam, user);
    const tenant = await this.exporter.findTenant(tenantParam);
    const stamp = new Date().toISOString().slice(0, 10);

    const zip = new ZipArchive({ zlib: { level: 6 } });
    zip.on('warning', (e: Error) => this.log.warn(`ZIP de ${tenant.slug}: ${e.message}`));
    res
      .status(200)
      .setHeader('Content-Type', 'application/zip')
      .setHeader('Cache-Control', 'no-store')
      .setHeader('Content-Disposition', `attachment; filename="prestige-${tenant.slug}-${stamp}.zip"`);
    zip.pipe(res);

    // Una entrada a la vez: se espera a que el ZIP la procese antes de leer la siguiente (no se acumula en memoria).
    const sink: ExportSink = {
      add: (path, data) =>
        new Promise<void>((resolve, reject) => {
          const onError = (e: Error) => reject(e);
          zip.once('error', onError);
          zip.once('entry', () => {
            zip.off('error', onError);
            resolve();
          });
          zip.append(data, { name: path });
        }),
    };

    try {
      await this.exporter.export(tenant.id, user.actorId, sink, { files: archivos !== 'false' });
      await zip.finalize();
    } catch (e) {
      // Los encabezados ya salieron: se corta la conexión para que el cliente no reciba un ZIP truncado como válido.
      this.log.error(`Exportación de ${tenant.slug} falló: ${(e as Error).message}`);
      zip.abort();
      res.destroy(e as Error);
    }
  }
}
