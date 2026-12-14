import { describe, expect, it, vi } from 'vitest';
import { SigningRouter } from './signing.router';
import { MULTILATERAL_CLOSE_PREFIX } from './multilateral.adapter';
import type { SignCommand } from './signer-adapter';

const stub = (name: string) => ({
  capabilities: () => ({ configured: true }),
  sign: vi.fn(),
  reconcile: vi.fn(async () => ({ status: 'pending' as const, reason: name })),
});

function router() {
  const a = {
    digital: stub('DIGITAL'),
    autograph: stub('AUTOGRAFA'),
    biometric: stub('BIOMETRICA'),
    accept: stub('ACCEPT'),
    passkey: stub('PASSKEY'),
    multilateral: { ...stub('MULTILATERAL'), closeForRequest: vi.fn(async () => ({ skipped: true as const })) },
    ssh: stub('SSH'),
    oneTime: stub('CERTIFICADO_UNICO'),
    video: stub('VIDEOFIRMA'),
  };
  const r = new SigningRouter(a.digital as never, a.autograph as never, a.biometric as never, a.accept as never, a.passkey as never, a.multilateral as never, a.ssh as never, a.oneTime as never, a.video as never);
  return { r, a };
}

const command = { method: 'ACCEPT' } as SignCommand;

describe('SigningRouter — cierre remoto de la firma avanzada', () => {
  it('un pendingRef de cierre remoto lo reconcilia la firma avanzada aunque el firmante usara otro método', async () => {
    const { r, a } = router();
    await r.reconcile('ACCEPT', `${MULTILATERAL_CLOSE_PREFIX}ml-1`, command);
    expect(a.multilateral.reconcile).toHaveBeenCalledWith(`${MULTILATERAL_CLOSE_PREFIX}ml-1`, command);
    expect(a.accept.reconcile).not.toHaveBeenCalled();
  });

  it('cualquier otro pendingRef va al adaptador del método usado', async () => {
    const { r, a } = router();
    await r.reconcile('BIOMETRICA', 'bio-1', command);
    expect(a.biometric.reconcile).toHaveBeenCalledWith('bio-1', command);
    expect(a.multilateral.reconcile).not.toHaveBeenCalled();
  });

  it('multilateralClose delega en el adaptador de firma avanzada', async () => {
    const { r, a } = router();
    await expect(r.multilateralClose('ml-1', 'sr-1', 't-1')).resolves.toEqual({ skipped: true });
    expect(a.multilateral.closeForRequest).toHaveBeenCalledWith('ml-1', 'sr-1', 't-1');
  });
});
