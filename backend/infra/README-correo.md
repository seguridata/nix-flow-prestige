> **Fuente de la verdad (17 oct 2026):** la [página de Notion de Prestige](https://app.notion.com/p/3fac115acdaa812884a9de319b704baa) manda sobre estado, pendientes y decisiones. El [espejo en el repo](../../MasterPlan/ESTADO-Y-PENDIENTES.md) lo replica; los documentos históricos y las especificaciones técnicas conservan su alcance.

# Correo saliente (M13)

El BFF **no** habla SMTP directo con Internet: encola cada mensaje en
`NotificationOutbox` y un despachador (`NotificationDispatcher`, cada 15 s) lo
entrega vía `nodemailer` contra `SMTP_*`. Reintentos con backoff exponencial
(1, 2, 4, 8, 16, 30 min); tras `maxAttempts` (6) el mensaje pasa a **DLQ** y se
inspecciona/reintenta desde `GET/POST /notifications/outbox*` (rol `admin`).

## Local

`docker compose … up -d` levanta **Mailpit**:

- SMTP: `localhost:1025` (sin auth, `MP_SMTP_AUTH_ACCEPT_ANY`)
- UI / API: <http://localhost:8025> (todos los correos, sin salir a Internet)

`.env` local:

```
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_SECURE=false
MAIL_FROM=Prestige <no-reply@prestige.seguridata.mx>
PUBLIC_WEB_URL=http://localhost:3001
```

## Producción

Usar un relay/MTA administrado (SES, Sendgrid, Postmark, o el MTA de SeguriData).
`SMTP_SECURE=true` + `SMTP_USER`/`SMTP_PASS`. El dominio de `MAIL_FROM` debe
publicar los tres registros de autenticación:

### SPF (TXT en el dominio de envío)

```
prestige.seguridata.mx.  IN TXT  "v=spf1 include:<relay-spf> -all"
```

Incluir el `include:` del proveedor (p. ej. `include:amazonses.com`). `-all`
(fail duro) una vez verificado que todo el correo legítimo pasa por el relay.

### DKIM (CNAME/TXT que da el proveedor)

Firmar con selector propio, clave ≥ 2048 bits. El proveedor entrega 1–3
registros `CNAME` (`<selector>._domainkey.prestige.seguridata.mx`) o un `TXT`
con `v=DKIM1; k=rsa; p=<pubkey>`. Rotar el selector al menos una vez al año.

### DMARC (TXT en `_dmarc`)

```
_dmarc.prestige.seguridata.mx.  IN TXT  "v=DMARC1; p=quarantine; rua=mailto:dmarc@seguridata.mx; ruf=mailto:dmarc@seguridata.mx; fo=1; adkim=s; aspf=s"
```

Empezar en `p=none` con `rua` para recibir reportes agregados; subir a
`quarantine` y luego `p=reject` cuando SPF y DKIM alineen el 100 % del volumen
legítimo durante 2–4 semanas.

### Operación

- Monitorear la DLQ (`GET /notifications/outbox/dlq`) y los reportes DMARC.
- `MAIL_FROM` con un buzón real que atienda rebotes y quejas (`abuse@`, `postmaster@`).
- Los enlaces de un solo uso (`OneTimeLink`) caducan a los 14 días por defecto
  (`ttlHours`); ajustar por política de la solicitud.

## Google Workspace con `no-reply@` (servidor dev y preproducción)

Hoy el servidor dev envía con un buzón personal **solo de prueba**. Para pasar al buzón definitivo no hay que tocar
código, solo `prestige.env`:

1. En la consola de Google Workspace, crear el usuario `no-reply@seguridata.com` (o el dominio que se decida) con
   verificación en dos pasos activa, y generarle una **contraseña de aplicación** (Cuenta de Google → Seguridad →
   Contraseñas de aplicaciones). Gmail solo deja enviar como la cuenta que se autentica o como un alias verificado
   de ella; por eso `SMTP_USER` y `MAIL_FROM` deben ser la misma dirección.
2. En `~/nix/deploy/server/prestige.env` (respaldarlo antes con `cp -p prestige.env prestige.env.bak-AAAAMMDD-correo`):

   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=no-reply@seguridata.com
   SMTP_PASS=<contraseña de aplicación de no-reply@, nunca en el repo ni en el chat>
   MAIL_FROM=Prestige <no-reply@seguridata.com>
   MAIL_REPLY_TO=soporte@seguridata.com   # opcional: a dónde llegan las respuestas de los firmantes
   ```
3. Recrear `bff` y `worker`: `docker compose --env-file prestige.env up -d --no-deps bff worker`.
4. Probar con un código OTP por correo a una cuenta propia y revisar la DLQ (`GET /notifications/outbox/dlq`).
5. **Revocar la contraseña de aplicación del buzón temporal** en la cuenta de prueba.

Google Workspace firma DKIM si se activa en Apps → Gmail → Autenticar correo; SPF del dominio debe incluir
`include:_spf.google.com`. Para volumen alto (más de ~2,000 envíos al día por usuario) conviene el *SMTP relay* de
Workspace (`smtp-relay.gmail.com`, autorizado por IP del servidor) en lugar de una cuenta con contraseña.
