import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { assertRlsEffective, rlsExtension, wrapTransaction } from './rls';
import { tenantGuardExtension } from './tenant-guard';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(PrismaService.name);

  constructor() {
    super();
    // ADR-004: la guarda de tenant vive en una extensión; se devuelve el cliente extendido
    // (conserva los métodos de esta clase y también aplica dentro de $transaction).
    // RLS (segunda cerradura): fija `app.tenant` en cada consulta; solo actúa con RLS_ENABLED=true (ver ./rls.ts).
    const guarded = this.$extends(tenantGuardExtension());
    const withRls = guarded.$extends(rlsExtension(this));
    // eslint-disable-next-line no-constructor-return
    return wrapTransaction(withRls) as unknown as this;
  }

  async onModuleInit() {
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      try {
        await this.$connect();
        this.log.log('Postgres conectado');
        await assertRlsEffective(this);
        return;
      } catch (error) {
        if ((error as Error).message.includes('RLS_ENABLED')) throw error;
        this.log.warn(
          `Postgres no disponible (intento ${attempt}/30): ${(error as Error).message}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    throw new Error('No se pudo conectar a Postgres en DATABASE_URL');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
