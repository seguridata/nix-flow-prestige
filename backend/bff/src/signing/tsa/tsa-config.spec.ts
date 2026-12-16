import { describe, expect, it } from 'vitest';
import { tsaConfigFromEnv, tsaRequired } from './rfc3161';

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;

describe('tsaConfigFromEnv — TSA de SeguriData (SNotary)', () => {
  it('sin TSA_URL ni NOM151_URL no hay TSA', () => {
    expect(tsaConfigFromEnv(env({}))).toBeNull();
  });

  it('TSA_URL manda sobre NOM151_URL', () => {
    const cfg = tsaConfigFromEnv(env({ TSA_URL: 'https://tsa/a', TSA_USERNAME: 'u', NOM151_URL: 'https://snotary/b' }));
    expect(cfg).toMatchObject({ url: 'https://tsa/a', username: 'u' });
  });

  it('sin TSA_URL usa NOM151_URL con sus credenciales y política', () => {
    const cfg = tsaConfigFromEnv(
      env({
        NOM151_URL: ' https://snotary/b ',
        NOM151_USERNAME: 'prestige',
        NOM151_PASSWORD: 'x',
        NOM151_POLICY_OID: '2.16.484.101.10.316.2.5.1.2.2.1.2',
        TSA_TRUST_PEM_FILE: './pki/tsa-trust.pem',
      }),
    );
    expect(cfg).toEqual({
      url: 'https://snotary/b',
      username: 'prestige',
      password: 'x',
      policyOid: '2.16.484.101.10.316.2.5.1.2.2.1.2',
      trustPemFile: './pki/tsa-trust.pem',
    });
  });

  it('TSA_POLICY_OID manda sobre NOM151_POLICY_OID', () => {
    const cfg = tsaConfigFromEnv(env({ NOM151_URL: 'https://snotary/b', NOM151_POLICY_OID: '2.16.484.1', TSA_POLICY_OID: '1.2.3' }));
    expect(cfg?.policyOid).toBe('1.2.3');
  });
});

describe('tsaRequired — ninguna solicitud se cierra sin sello', () => {
  it('obligatorio en producción, opcional fuera', () => {
    expect(tsaRequired(env({ NODE_ENV: 'production' }))).toBe(true);
    expect(tsaRequired(env({ NODE_ENV: 'development' }))).toBe(false);
  });
  it('TSA_REQUIRED lo fuerza en ambos sentidos', () => {
    expect(tsaRequired(env({ NODE_ENV: 'development', TSA_REQUIRED: 'true' }))).toBe(true);
    expect(tsaRequired(env({ NODE_ENV: 'production', TSA_REQUIRED: 'false' }))).toBe(false);
  });
});
