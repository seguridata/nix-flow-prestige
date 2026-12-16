# Datos que faltan para encender lo que ya está programado

Todo lo de esta lista ya está en el código y en el compose. Solo falta el dato (que **nunca** va al repo, a Notion ni
al chat: va en `~/nix/deploy/server/prestige.env`, con permisos 600). Antes de cada cambio:
`cp -p prestige.env prestige.env.bak-AAAAMMDD-<tema>`; después: `docker compose --env-file prestige.env up -d --no-deps bff worker`.

| # | Qué | Variables / archivo | Qué pasa mientras falte |
|---|-----|---------------------|-------------------------|
| 1 | **URL de SNotary** (TSA y constancias NOM-151 de SeguriData; es el servidor que firma la constancia NOM2016 de SeguriSign) | `NOM151_URL`, `NOM151_USERNAME`, `NOM151_PASSWORD`, `NOM151_POLICY_OID` (el sello de tiempo los reutiliza si `TSA_URL` está vacía); raíz e intermedias de SNotary en `./pki/tsa-trust.pem` (`TSA_TRUST_PEM_FILE`) | El BFF arranca igual. Las firmas se guardan y la solicitud se completa, pero su expediente queda **pendiente de sello**; el reconciliador lo reintenta cada 30 s y lo emite (con su correo de «completado») en cuanto SNotary responde. |
| 2 | **Llave del modo sistema de RLS** (PR 44) | `RLS_SYSTEM_KEY` (`openssl rand -base64 48`) y registrar su huella: `psql "$MIGRATE_DATABASE_URL" -v system_key="$RLS_SYSTEM_KEY" -v label=dev-AAAAMMDD -f backend/bff/prisma/rls/system-key.sql` | Con el PR 44 y RLS activo el BFF no arranca. La puedo generar y registrar yo en el despliegue; no es un dato externo. |
| 3 | **HSM** (custodia por hardware) | `KEY_CUSTODIAN=pkcs11`, `PKCS11_MODULE` (ruta del `.so` del fabricante montado en el contenedor), `PKCS11_SLOT`, `PKCS11_PIN`, `PKCS11_KEY_LABEL=prestige-{tenant}` (una llave por empresa) | La custodia sigue en software (`KEY_CUSTODIAN=software`). Falta además meter el módulo del fabricante y `graphene-pk11` en la imagen; con el `.so` y su versión lo agrego. |
| 4 | **Constancia NOM-151 para todos los métodos** | Las mismas de la fila 1 (`NOM151_*`) | Solo la firma avanzada trae constancia (la de SeguriSign). El resto de los métodos cierra sin ella. |
| 5 | **Buzón definitivo `no-reply@`** | `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, opcional `MAIL_REPLY_TO`. Pasos en `backend/infra/README-correo.md` | Se sigue enviando con el buzón personal de prueba. Al cambiar, revocar esa contraseña de aplicación. |
| 6 | **Recordatorios** | `REMINDERS_PAUSED=false` | Apagados a propósito; se encienden cuando se decida (idealmente ya con `no-reply@`). |

## NOM-151: lo que se supuso

El cliente (`backend/bff/src/signing/nom151/`) habla **RFC 3161**: manda el SHA-256 de la copia presentada del documento,
con nonce y, si se configura, la política; acepta la constancia solo si está concedida, su firma CMS verifica, sella
exactamente esa huella, la política es del árbol 2.16.484 (NOM-151) y el nonce es el de la petición. Es el mismo formato
de la constancia `NOM2016` que ya entrega SeguriSign. Si el servicio de constancias de SeguriData usa otra interfaz
(SOAP/REST con su propio sobre), con su documentación se agrega un adaptador en ese mismo módulo; el resto (prueba
`NOM151_CONSTANCIA`, verificación del manifiesto y `.tsr` en el paquete de evidencia) no cambia.

## Lo que no es un dato sino una decisión

- ~~Rol de sistema de RLS~~: decidido el 14 dic, versión estricta (`RLS_SYSTEM_KEY`, PR 44 fusionado en develop).
- **Purga por empresa (ADR-007):** días de retención tras la baja, quién confirma y si se exporta antes. Es irreversible;
  no se programa sin estas reglas.
- **Notion:** compartir la página de Prestige con la integración de Claude (en Notion: ••• → Conexiones) y confirmar
  el resumen. Mientras tanto el corte vive en los reportes PDF.
- **Espejo `MasterPlan/ESTADO-Y-PENDIENTES.md`:** se actualiza solo con confirmación.
