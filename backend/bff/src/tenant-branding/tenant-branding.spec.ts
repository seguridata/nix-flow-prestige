import { describe, expect, it } from 'vitest';
import { templates } from '../notifications/templates';
import { MAX_LOGO_BYTES, parseTenantBranding } from './tenant-branding';
import { TenantBrandingService } from './tenant-branding.service';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('tenant.branding', () => {
  it('normaliza colores y acepta un logo PNG real', () => {
    expect(parseTenantBranding({ displayName: ' Acme ', primaryColor: '#0a1b2c', logoDataUrl: PNG, supportEmail: 'firma@acme.mx' })).toEqual({
      displayName: 'Acme',
      primaryColor: '#0A1B2C',
      accentColor: '#84BD00',
      logoDataUrl: PNG,
      supportEmail: 'firma@acme.mx',
    });
  });

  it.each([
    [{ displayName: '' }, /displayName/],
    [{ displayName: 'A<script>' }, /displayName/],
    [{ displayName: 'A', primaryColor: 'red' }, /primaryColor/],
    [{ displayName: 'A', logoDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }, /logoDataUrl/],
    [{ displayName: 'A', logoDataUrl: 'data:image/png;base64,' + Buffer.from('<html>').toString('base64') }, /no es la imagen/],
    [{ displayName: 'A', logoDataUrl: 'data:image/jpeg;base64,' + Buffer.alloc(MAX_LOGO_BYTES + 1, 0xff).toString('base64') }, /KB/],
    [{ displayName: 'A', supportEmail: 'no es correo' }, /supportEmail/],
    [{ displayName: 'A', css: 'x' }, /desconocido/],
  ])('rechaza %j', (value, re) => {
    expect(() => parseTenantBranding(value)).toThrow(re);
  });

  it('sin política, o con un valor que ya no valida, devuelve la marca de Prestige', async () => {
    const resolver = { toId: async () => 'uuid-1' };
    const prisma = (value: unknown) => ({ policy: { findUnique: async () => (value === undefined ? null : { value }) } });
    const svc = (value?: unknown) => new TenantBrandingService(prisma(value) as never, resolver as never);
    await expect(svc().get('acme')).resolves.toMatchObject({ displayName: 'Prestige', source: 'default' });
    await expect(svc({ displayName: '' }).get('acme')).resolves.toMatchObject({ source: 'default' });
    await expect(svc({ displayName: 'Acme' }).get('acme')).resolves.toMatchObject({ displayName: 'Acme', source: 'tenant' });
  });

  it('el correo usa el nombre y el color del tenant, escapados', () => {
    const t = templates.signInvite({
      documentTitle: 'Contrato',
      url: 'https://x/firmar/t',
      brand: { displayName: 'Acme & Hijos', primaryColor: '#123456', accentColor: '#ABCDEF', source: 'tenant' },
    });
    expect(t.html).toContain('Acme &amp; Hijos');
    expect(t.html).toContain('background:#123456');
    expect(templates.signInvite({ documentTitle: 'Contrato', url: 'https://x' }).html).toContain('PRESTIGE');
  });
});
