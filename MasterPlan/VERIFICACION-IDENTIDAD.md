# Verificación de identidad con proveedor (dic 2026)

Dos candados nuevos por solicitud (ADR-009: verificaciones separadas de las firmas). La firma sigue siendo de
Prestige: de cada proveedor solo se consume una verificación.

| Candado | Campo | Proveedor | Qué se consume |
|---|---|---|---|
| Validación de INE | `requireIneValidation` | Verificamex (API de identidad) | OCR de la INE, comparación facial con selfie, lista nominal y RENAPO |
| Prueba de vida | `requireLiveness` | Veriff | Biometric Liveness (decisión aprobada / rechazada) |

Se eligen al enviar (`/new`). Un proveedor sin configuración queda **apagado**: no se ofrece, crear la solicitud con
él da 400 y sus rutas dan 503. Nada simulado.

## Flujo del firmante

- **INE (Verificamex, API de identidad).** `POST …/identity/ine/start` abre un intento; el firmante toma en NUESTRA
  pantalla el frente y el reverso de su INE y una selfie, y `POST …/identity/ine/capture` (multipart `front`, `back`,
  `selfie`) las manda en una sola llamada a `POST https://api.verificamex.com/identity/v2/validations/basic`
  (`Authorization: Bearer`). Verificamex responde en esa misma llamada con el veredicto (`data.status`), la lectura OCR,
  cada revisión (`documentVerifications`, incluida `Biometrics_FaceMatching`) y una URL firmada del certificado PDF que
  caduca en 1 hora: el BFF lo descarga en el momento. `true` = aprobada; `false` = repetir las fotos, hasta 3 intentos
  por firmante y solicitud (al tercero, rechazada). Un fallo sin veredicto (red, token) no gasta intento. Cada
  validación cuesta 20 tokens de la cuenta de Verificamex. El navegador no habla con Verificamex.
- **Prueba de vida (Veriff).** Modo `api` (por defecto): la cámara la abre nuestra pantalla, se toman 3 fotos de la
  cara y el BFF las sube (`POST /sessions/{id}/media`, `face`) y envía (`PATCH submitted`). Modo `hosted`: se abre su
  flujo web en otra pestaña y regresa a la página neutra del relay. La decisión llega por webhook firmado (HMAC del
  cuerpo crudo) o se consulta (`GET /decision`, también firmado).
- **Firma.** `sign()`, la firma con sesión y el `begin` de MULTILATERAL exigen una fila `APPROVED` del proveedor en
  esa solicitud (409 `INE_VALIDATION_REQUIRED` / `LIVENESS_REQUIRED`). La bandeja por lotes informa por documento
  qué falta (`ineValidated`, `livenessPassed`).

## Datos y evidencia

- Tabla `SignerIdentityVerification` (RLS por tenant). Una fila por intento; la referencia que ve el proveedor
  (`publicRef`, `vendorData`, `endUserId`) es opaca.
- El resultado del proveedor (INE, RENAPO, decisión) es PII: va **cifrado** en storage
  (`evidence/<tenant>/idv/…json`), nunca en columnas; su SHA-256 entra a la bitácora con `IDENTITY_VERIFIED` o
  `IDENTITY_VERIFICATION_FAILED`. Las fotos (INE, selfie, prueba de vida) no se guardan aquí: solo su SHA-256. El certificado PDF de Verificamex
  va dentro del JSON cifrado.
- La exportación del tenant incluye el JSON descifrado en `archivos/verificaciones-identidad/`.

## Que los proveedores no vean el dominio de la empresa

1. **Llamadas salientes:** las hace el BFF (servidor a servidor): sin `Origin`, sin `Referer`, `User-Agent` genérico.
   Candado de salida: si la URL, una cabecera o el cuerpo contienen `IDV_FORBIDDEN_DOMAINS` (por defecto `seguridata`)
   la llamada no se hace (503 `IDV_DOMAIN_LEAK`).
2. **Relay neutro** (`deploy/idv-relay/`): con `IDV_RELAY_URL` toda llamada sale por él, así el proveedor ve la IP y el
   dominio del relay (uno propio aparte o un `*.vercel.app`), no los del servidor. Solo reenvía a los hosts permitidos.
3. **Webhook de Veriff:** en el portal de Veriff se registra `https://<relay>/in/veriff`; el relay lo reenvía crudo al
   BFF (`/idv-hooks/veriff`) con `x-relay-secret`.
4. **Navegador:** el navegador del firmante no habla con Verificamex ni, en modo `api`, con Veriff. El enlace alojado de
   Veriff hosted se abren en pestaña nueva sin Referer; una navegación así no manda `Origin`. La página de regreso de
   Veriff hosted es `https://<relay>/listo`.
5. **Datos del firmante:** a Verificamex solo le llegan las fotos (INE y selfie); ni nombre ni correo. A Veriff tampoco.
6. Lo que esto **no** cubre: la cuenta contratada con cada proveedor. Si el contrato y la cuenta están a nombre de la
   empresa, el proveedor sabe para quién trabaja.

## Lo que falta de fuera

- Verificamex: token de su API de identidad (`VERIFICAMEX_API_KEY`). No tiene ambiente de pruebas: cada validación
  consume tokens. Con relay, `RELAY_ALLOW_VERIFICAMEX` debe incluir `api.verificamex.com` y `storage.googleapis.com`
  (certificado PDF).
- Veriff: integración de **Biometric Liveness** (separada; la configura su Solutions Engineer), API key, llave secreta
  compartida y Base URL. Veriff marca esa solución como *legacy* y recomienda *Presence Verification*, que solo existe en
  su SDK/flujo web: con ella se usa `VERIFF_MODE=hosted`.
- El relay desplegado en el dominio neutro y sus variables (`deploy/idv-relay/README.md`).
