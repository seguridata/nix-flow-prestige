import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Quién puede ver una solicitud de firma concreta (A-07). Es la misma regla que ya aplica `GET /signature-requests`:
 *  - `sender`, `admin` y `auditor` ven las del tenant;
 *  - cualquier otro, solo si la pidió, es firmante o delegado, o es dueño del expediente.
 * Antes, `/signature-requests/:id/status` y `/workflows/by-request/:id` solo filtraban por tenant, así que un firmante
 * podía leer el estado de cualquier solicitud de su tenant si conocía el id.
 */
export const REQUEST_PRIVILEGED_ROLES = ['sender', 'admin', 'auditor'] as const;

export interface RequestViewer {
  actorId: string;
  roles?: string[];
}

export const isRequestPrivileged = (viewer: RequestViewer) => REQUEST_PRIVILEGED_ROLES.some((r) => viewer.roles?.includes(r));

/** Filtro Prisma de participación (sin el tenant: quien lo usa debe sumarlo). */
export const participantWhere = (actorId: string) => ({
  OR: [
    { requestedBy: actorId },
    { signers: { some: { OR: [{ signerId: actorId }, { delegatedTo: actorId }] } } },
    { document: { case: { ownerId: actorId } } },
  ],
});

/** 404 (no 403, para no confirmar que existe) si el usuario no puede ver la solicitud. Sin `viewer` no restringe (uso interno). */
export async function assertCanViewRequest(prisma: PrismaService, id: string, tenantId: string, viewer?: RequestViewer): Promise<void> {
  if (!viewer || isRequestPrivileged(viewer)) return;
  const found = await prisma.signatureRequest.findFirst({ where: { id, tenantId, ...participantWhere(viewer.actorId) }, select: { id: true } });
  if (!found) throw new NotFoundException('Solicitud de firma no encontrada');
}
