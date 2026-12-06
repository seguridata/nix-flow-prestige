import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * La firma multilateral se hace en el navegador: el BFF no debe tener ni siquiera código que abra una llave privada
 * o que reciba una contraseña de llave en el flujo de firma. Es un barrido estático (como el de TENANT_GUARD): si
 * alguien reintroduce ese camino, esta prueba falla antes de que llegue a producción.
 */
const SRC = join(__dirname, '..', '..');
const SCANNED = ['signature-requests', join('signing', 'multilateral'), join('signing', 'multilateral.adapter.ts')];
const FORBIDDEN = /privateKeyPem|multilateralPrivateKey|multilateralPassword|multilateralCertificate|createPrivateKey|signSha256/;

function files(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((name) => files(join(path, name)));
}

describe('el BFF no maneja llaves privadas en la firma multilateral', () => {
  const production = SCANNED.flatMap((p) => files(join(SRC, p))).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.fixture.ts'),
  );

  it('barre un conjunto no vacío de archivos', () => {
    expect(production.length).toBeGreaterThan(5);
  });

  it('ningún archivo de producción abre llaves ni recibe llave o contraseña', () => {
    const offenders = production
      .filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).replace(/\\/g, '/'));
    expect(offenders).toEqual([]);
  });
});
