# Verificaciones y métodos de firma (tanda dic 2026)

Referencia técnica de lo que se agregó y de cómo se configura. Regla de la tanda: nada simulado. Si falta la
configuración de un método, ese método responde un error claro (503 o 409) y la web lo dice; nunca "firma de mentiras".

## Verificaciones (candados por solicitud, ADR-009)

Se eligen al crear la solicitud, la plantilla de sobre o el formato. Son independientes del método de firma.

| Verificación | Campo | Cómo funciona | Requiere |
|---|---|---|---|
| Código por correo | `otpChannel: EMAIL` | 6 dígitos, vence en 10 min, 5 intentos, reenvío cada 60 s y máx. 5 por hora. En la base solo queda su SHA-256 ligado al reto. La verificación se gasta al firmar (un solo uso). | SMTP real (`SMTP_*`, `MAIL_FROM`) |
| Código de app (TOTP) | `otpChannel: TOTP` | RFC 6238 (SHA-1, 6 dígitos, 30 s, ±1 ventana). El usuario interno lo da de alta en **Mi seguridad** con un QR. Secreto cifrado con `STORAGE_MASTER_KEY`. | Solo usuarios internos; `TOTP_ISSUER` opcional |
| Escaneo de INE | `requireIdScan: true` | Foto de frente y reverso (cámara o archivo, JPEG ≤ 1600 px). Se cifran en el almacenamiento, **no se validan** (sin OCR ni padrón) y van al expediente en `identificacion/` (con un `LEEME.txt` que lo advierte) y su SHA-256 en el manifiesto (`kind=ID_SCAN`). | Nada extra |
| Validación de INE | `requireIneValidation: true` | Verificamex valida la INE (lista nominal, RENAPO) en su página; se exige aprobada antes de firmar. Detalle en `VERIFICACION-IDENTIDAD.md`. | API key de Verificamex |
| Prueba de vida | `requireLiveness: true` | Veriff Biometric Liveness con fotos tomadas en nuestra pantalla (o su flujo web); se exige aprobada antes de firmar. | Integración y llaves de Veriff |

Se quitó por completo la política de re-verificación de 90 días (`kycPolicy`): columnas, contratos, UI y pruebas.

## Sesión de firma: passkey y código una sola vez

Antes, passkey y código se gastaban en cada firma: cada documento (y cada paso de una regla Y/O) los pedía de nuevo,
y el tope de 5 correos por hora se alcanzaba rápido. Ahora se verifican **una vez por sesión de firma**:

- **Qué es.** `SigningSession` (tabla nueva, con RLS) ata tenant + firmante actuante + un lote fijo de 1 a 50 solicitudes.
  Al abrirla se guarda cada solicitud con el hash del PDF congelado y `manifestHash` =
  sha256 hex de las líneas `signatureRequestId:documentHash` ordenadas por solicitud y unidas con `\n`. El lote no
  se puede cambiar después. Dura `SIGNING_SESSION_MINUTES` (30 por omisión, entre 5 y 120); cerrarla o que venza
  invalida su código.
- **Passkey del lote.** Una sola aserción WebAuthn con challenge
  `base64url(sha256("prestige-signing-session/v1|" + manifestHash + "|" + nonce))`. Cada expediente guarda la prueba
  `PASSKEY_SESSION_BOUND` (lista del lote, nonce, challenge, aserción cruda y llave pública): cualquiera comprueba sin
  el BFF que ESE documento estaba en el lote que la persona aprobó con su passkey. El verificador del manifiesto la
  re-verifica. Una aserción de sesión no sirve como aserción de un solo documento, ni al revés.
- **Código.** Un correo (o código TOTP) por sesión; vale para todo el lote hasta que la sesión venza. La prueba `OTP`
  de cada expediente dice cuándo se verificó y de qué sesión. Tope extra de 15 correos por firmante y hora.
- **INE.** En «firmar varios» se toma una vez y se guarda cifrada en cada solicitud del lote que la exige.
- **Firma.** `POST /signature-requests/:id/actions/sign` (y `multilateral/begin`) acepta `signingSessionId` en lugar
  de `passkeyAssertionId`/`otpVerificationId`: el BFF comprueba que la sesión es del firmante, está vigente, incluye
  la solicitud con el mismo hash de PDF y tiene verificado lo que la solicitud exige. No gasta nada.
- **Pantallas.** La firma de un documento abre la sesión para ese documento y los demás que el firmante tenga
  pendientes en su turno, y la reutiliza al pasar al siguiente. `/inbox/firmar` firma varios juntos con el mismo
  método (Acepto, Passkey, Autógrafa, Firma digital, Certificado de un solo uso); SSH, videofirma, firma avanzada y
  biométrica se firman en su pantalla porque piden algo distinto por documento. El portal externo usa una sesión para
  la solicitud del enlace (todos los pasos de la regla con una verificación).
- **Rutas.** Internas: `POST /signing-sessions`, `GET /signing-sessions/:id`, `.../passkey/begin|finish`,
  `.../otp/send|verify`, `.../id-capture`, `.../close`. Enlace: `POST /public/links/:token/session` y
  `/public/links/:token/session/:sid/...` (passkey y código).
- Los caminos anteriores (`passkeyAssertionId`, `otpVerificationId` de un solo uso) siguen funcionando.
- **Autenticación reciente (A-11) al empezar, no a la mitad.** La re-autenticación de los últimos 5 min se exige al
  abrir la sesión (`POST /signing-sessions`), no en cada firma: antes, a quien llevaba más de 5 min conectado se le
  mandaba al login de Keycloak a la mitad del lote. Si el lote exige passkey o código, ese factor (obligatorio antes
  de firmar) cumple. La firma o `multilateral/begin` SIN `signingSessionId` mantienen la regla de 5 min.
- **Sesión web.** Mientras el usuario esté activo (clic, tecla, trazo) la web toca `/api/auth/me` cada 4 min, que
  renueva el token y reinicia el «SSO Session Idle» de Keycloak; sin actividad, vence con los tiempos del realm. Un
  fallo pasajero al renovar responde 503 y se reintenta; solo un `invalid_grant` cierra la sesión. Las renovaciones
  simultáneas se juntan en una y conservan la misma `sid` en Redis.

## Métodos de firma nuevos o cambiados

| Método | Qué hace | Evidencia (`ceremonies`) | Requiere |
|---|---|---|---|
| `CERTIFICADO_UNICO` | Tras OTP/TOTP o passkey, la CA emite un certificado X.509 para ese firmante con vigencia de minutos y firma PAdES con él. La llave privada se descarta en memoria. | `ONE_TIME_CERTIFICATE` (serie, huella, vigencia) | CA emisora en `ONE_TIME_CERT_CA_DIR` (por defecto la CA interna del volumen `pki`). Exige que la solicitud tenga OTP o passkey. |
| `PASSKEY` ligada | El reto WebAuthn deriva del hash del documento, la solicitud y el firmante (o, con sesión de firma, del manifiesto del lote); la aserción se verifica y se guarda completa. | `PASSKEY_DOCUMENT_BOUND` / `PASSKEY_SESSION_BOUND` | Lo mismo que hoy (`WEBAUTHN_*`) |
| `SSH` | El firmante descarga un mensaje, lo firma con `ssh-keygen -Y sign -n prestige-firma@seguridata` y pega el `.sig`. Se verifica SSHSIG (ed25519, RSA, ECDSA P-256/384) sin dependencias. Internos: la llave debe estar registrada en Mi seguridad. Enlace público: se acepta y queda la llave pública en la evidencia. | `SSH_SIGNATURE` | Nada extra |
| `VIDEOFIRMA` (fase 1) | Frase aleatoria de 6 palabras, se graba leyéndola (máx. 30 s), el servidor transcribe con Whisper propio y compara (≥ 80 %). El video se guarda cifrado con su SHA-256; si no coincide se borra. Queda sellado por el RFC 3161 del expediente. | `VIDEO_SIGNATURE` | `VIDEOSIGN_STT_URL` (servidor compatible con `/v1/audio/transcriptions`, p. ej. speaches) |
| `AUTOGRAFA` dinámica | Además del PNG, el trazo (x, y, t, presión) cifrado para la llave de custodia y adjunto al PDF. Ver [firma-dinamica.md](FIRMA-DINAMICA.md). | `DYNAMIC_SIGNATURE` | `DYNSIG_ESCROW_PUBLIC_KEY` (si falta, solo PNG) |

## Verificador público por QR

Cada solicitud nueva recibe un código aleatorio de 96 bits; si `PUBLIC_WEB_URL` está definido, la copia de ceremonia
lleva un QR a `<PUBLIC_WEB_URL>/verificar/<código>` antes de cualquier firma. La página muestra estado, firmantes,
métodos y la validez de la evidencia, y deja comparar el SHA-256 de un PDF en el navegador (el archivo no se sube).
Ruta del BFF: `GET /public/verify/:code` (pública, solo lectura, con límite de peticiones).

## Plazo para firmar

`slaHours` acepta de 1 a 8760 (un año). La web deja escribirlo en horas o en días y lo convierte a horas.

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | — / 587 / — / — / false | Notificaciones y código por correo |
| `MAIL_FROM` | `Prestige <no-reply@seguridata.site>` | Remitente |
| `PUBLIC_WEB_URL` | — | Enlaces de firma y QR del verificador |
| `TOTP_ISSUER` | `Prestige` | Nombre en la app autenticadora |
| `SIGNING_SESSION_MINUTES` | 30 (5 a 120) | Cuánto vale una verificación de passkey y código en la sesión de firma |
| `ONE_TIME_CERT_MINUTES` | 10 (1 a 60) | Vigencia del certificado de un solo uso |
| `ONE_TIME_CERT_CA_DIR` | `PKI_DIR/ca` | CA emisora (`root.cert.pem`, `intermediate.cert.pem`, `intermediate.key.pem`) |
| `DYNSIG_ESCROW_PUBLIC_KEY` / `_FILE` | — | Llave pública de custodia de la firma dinámica |
| `VIDEOSIGN_STT_URL` | — | Servidor de transcripción |
| `VIDEOSIGN_STT_MODEL` | `Systran/faster-whisper-small` | Modelo |
| `VIDEOSIGN_STT_API_KEY` | — | Si el servidor pide `Authorization: Bearer` |
| `VIDEOSIGN_STT_LANGUAGE` | `es` | Idioma |
| `VIDEOSIGN_STT_TIMEOUT_MS` | 120000 | Tiempo máximo por transcripción |
| `VIDEOSIGN_MIN_MATCH` | 0.8 | Parecido mínimo frase/transcripción |
| `TSA_URL` | `https://freetsa.org/tsr` | Sello RFC 3161 del expediente |
| `NOM151_URL` / `_USERNAME` / `_PASSWORD` / `_POLICY_OID` | vacío (apagado) | Constancia NOM-151 de SeguriData para cualquier método |

## Lo que NO se hizo y por qué

- **NOM-151 en todos los documentos (15 dic: listo para encender).** La constancia que entrega SeguriSign resultó
  ser un `TimeStampResp` RFC 3161 con política 2.16.484.… sobre el SHA-256 del PDF. Con ese formato quedó un cliente
  (`backend/bff/src/signing/nom151/`) que, al emitir la evidencia de cualquier solicitud sin constancia, la pide a
  `NOM151_URL` y la guarda como prueba `NOM151_CONSTANCIA` (verificada por el manifiesto y en el paquete como `.tsr`).
  Apagado mientras no haya `NOM151_URL`; si el servicio falla, la evidencia se emite igual y se avisa en el log. Si el
  servicio de SeguriData usa otra interfaz, se agrega un adaptador ahí mismo (ver `deploy/server/DATOS-PENDIENTES.md`).
- **Binario ISO/IEC 19794-7.** La norma es de pago; sin el texto no se codifica. Se guarda el trazo en el formato
  documentado `prestige-dynsig/v1`.
- **Validar la INE.** Se pidió solo capturar y guardar; no hay OCR ni consulta al padrón.

## Migración

`prisma/migrations/20261207120000_metodos_firma_verificaciones/` crea las tablas nuevas con RLS (`tenant_isolation`) y retira
`kycPolicy`. Se aplica con `prisma migrate deploy` (nunca `migrate reset`).
