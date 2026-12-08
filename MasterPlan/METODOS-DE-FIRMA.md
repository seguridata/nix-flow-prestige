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

Se quitó por completo la política de re-verificación de 90 días (`kycPolicy`): columnas, contratos, UI y pruebas.

## Métodos de firma nuevos o cambiados

| Método | Qué hace | Evidencia (`ceremonies`) | Requiere |
|---|---|---|---|
| `CERTIFICADO_UNICO` | Tras OTP/TOTP o passkey, la CA emite un certificado X.509 para ese firmante con vigencia de minutos y firma PAdES con él. La llave privada se descarta en memoria. | `ONE_TIME_CERTIFICATE` (serie, huella, vigencia) | CA emisora en `ONE_TIME_CERT_CA_DIR` (por defecto la CA interna del volumen `pki`). Exige que la solicitud tenga OTP o passkey. |
| `PASSKEY` ligada | El reto WebAuthn deriva del hash del documento, la solicitud y el firmante; la aserción se verifica y se guarda completa. | `PASSKEY_DOCUMENT_BOUND` | Lo mismo que hoy (`WEBAUTHN_*`) |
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

## Lo que NO se hizo y por qué

- **NOM-151 en todos los documentos.** SeguriData no publica el contrato de su servicio de constancias NOM-151
  (WSDL/REST, autenticación, formato de respuesta). Sin eso, cualquier cliente sería inventado. Con la documentación
  y credenciales del servicio se integra en una tanda aparte; mientras tanto el expediente se sella con RFC 3161.
- **Binario ISO/IEC 19794-7.** La norma es de pago; sin el texto no se codifica. Se guarda el trazo en el formato
  documentado `prestige-dynsig/v1`.
- **Validar la INE.** Se pidió solo capturar y guardar; no hay OCR ni consulta al padrón.

## Migración

`prisma/migrations/20261207120000_metodos_firma_verificaciones/` crea las tablas nuevas con RLS (`tenant_isolation`) y retira
`kycPolicy`. Se aplica con `prisma migrate deploy` (nunca `migrate reset`).
