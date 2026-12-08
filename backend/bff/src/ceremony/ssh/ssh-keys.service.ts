import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CollaborationService } from '../../collaboration/collaboration.service';
import { SshSigError, parsePublicKeyLine } from './sshsig';

/** Llaves públicas SSH de los usuarios internos para el método de firma SSH. */
@Injectable()
export class SshKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collab: CollaborationService,
  ) {}

  list(user: { tenantId: string; actorId: string }) {
    return this.prisma.sshPublicKey.findMany({
      where: { tenantId: user.tenantId, userId: user.actorId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, label: true, algorithm: true, fingerprint: true, publicKey: true, createdAt: true },
    });
  }

  async add(user: { tenantId: string; actorId: string }, body: { label: string; publicKey: string }) {
    let parsed;
    try {
      parsed = parsePublicKeyLine(body.publicKey);
    } catch (error) {
      throw new BadRequestException(error instanceof SshSigError ? error.message : 'Llave SSH inválida');
    }
    const count = await this.prisma.sshPublicKey.count({ where: { tenantId: user.tenantId, userId: user.actorId } });
    if (count >= 10) throw new ConflictException('Ya tienes 10 llaves registradas; elimina alguna');
    try {
      const row = await this.prisma.sshPublicKey.create({
        data: {
          tenantId: user.tenantId,
          userId: user.actorId,
          label: body.label.trim().slice(0, 80) || parsed.algorithm,
          algorithm: parsed.algorithm,
          publicKey: parsed.line,
          fingerprint: parsed.fingerprint,
        },
        select: { id: true, label: true, algorithm: true, fingerprint: true, publicKey: true, createdAt: true },
      });
      await this.collab.audit({ actorId: user.actorId, action: 'SSH_KEY_ADDED', payload: { fingerprint: parsed.fingerprint, algorithm: parsed.algorithm }, tenantId: user.tenantId });
      return row;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ error: 'SSH_KEY_TAKEN', message: 'Esa llave ya está registrada en este tenant' });
      }
      throw error;
    }
  }

  async remove(user: { tenantId: string; actorId: string }, id: string) {
    const removed = await this.prisma.sshPublicKey.deleteMany({ where: { id, tenantId: user.tenantId, userId: user.actorId } });
    if (removed.count !== 1) throw new NotFoundException('Llave no encontrada');
    await this.collab.audit({ actorId: user.actorId, action: 'SSH_KEY_REMOVED', payload: { id }, tenantId: user.tenantId });
    return { ok: true };
  }

  /** ¿La llave (por huella) es de este usuario en este tenant? */
  async isRegistered(tenantId: string, userId: string, fingerprint: string): Promise<boolean> {
    const n = await this.prisma.sshPublicKey.count({ where: { tenantId, userId, fingerprint } });
    return n === 1;
  }
}
