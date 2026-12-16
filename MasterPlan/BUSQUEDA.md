# Búsqueda avanzada (dic 2026)

`GET /search?q=` busca documentos y personas con texto libre y criterios con etiqueta. La usan la página **Buscar**
(`/buscar`), la paleta **Ctrl+K** y la herramienta `buscar` del asistente de chat. La gramática vive solo en el BFF
(`backend/bff/src/search/search-query.ts`); la web y el asistente mandan texto y pintan lo que el BFF reconoció.

## Gramática

| Criterio | Valores | Ejemplo |
| --- | --- | --- |
| texto sin etiqueta | cada palabra debe aparecer en el nombre del documento, el expediente, quien envía o un firmante | `contrato marco` |
| `estado:` | pendiente, en-firma, completada, rechazada (incluye canceladas), expirada, sin-enviar; varios con coma | `estado:pendiente,en-firma` |
| `metodo:` | digital, autografa, biometrica, aceptar, passkey, avanzada (multilateral), ssh, certificado-unico, videofirma | `metodo:passkey` |
| `firmante:` `emisor:` (`envia:`) `expediente:` `proceso:` | parte del nombre, correo o usuario; comillas si hay espacios | `firmante:"Olga Ruiz"` |
| `creado:` `enviado:` `firmado:` `vence:` | `2026`, `2026-03`, `2026-03-10`, `2026-S11` (semana ISO), `2026-03-01..2026-03-15`, `2026-03..`, `hoy`, `ayer`, `esta-semana`, `semana-pasada`, `este-mes`, `mes-pasado`, `este-año`, `año-pasado`, `30d` | `firmado:2026` |
| `anexos:si` | incluye anexos de expediente (por defecto no) | |

- Las fechas son días de **hora de México** (America/Mexico_City), fin exclusivo: `firmado:2026` = 1 ene 2026 00:00 a 1 ene 2027 00:00.
- Los criterios de solicitud los cumple **una misma solicitud**; `firmante:` + `firmado:` exigen que **ese** firmante haya firmado en el periodo.
- Un criterio desconocido o una fecha inválida no rompen la búsqueda: se ignoran y se devuelve un aviso.

## Alcance (no se relaja)

- Tenant en todas las consultas (guarda ADR-004) y RLS en Postgres.
- Quien no es `sender`/`admin`/`auditor`: solo expedientes visibles (`caseVisibleWhere`) y, dentro de ellos, solo solicitudes donde participa (`participantWhere`), las mismas reglas de `common/request-visibility.ts`.
- Altas de identidad solo para `rh` y `admin`.
- El asistente llama a `/search` por loopback con el token del usuario: mismo tenant y mismo alcance.

## Índices

Migración `20261216180000_busqueda_avanzada` (solo índices): `SignatureRequest(tenantId, status, createdAt)`,
`SignatureRequest(requestedBy)` y `Signer(status, signedAt)`. El texto usa `ILIKE`; si el volumen lo pide, el siguiente
paso es `pg_trgm` (requiere crear la extensión en el servidor).
