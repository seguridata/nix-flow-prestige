# Relay neutro de verificación de identidad

Intermediario sin dependencias entre el BFF y los proveedores de verificación (Verificamex, Veriff) para que ninguno
vea el dominio de la empresa. Detalle del diseño: [`MasterPlan/VERIFICACION-IDENTIDAD.md`](../../MasterPlan/VERIFICACION-IDENTIDAD.md).

| Ruta | Quién llama | Qué hace |
|---|---|---|
| `POST /out/:provider` | BFF (con `Authorization: Bearer RELAY_TOKEN`) | Reenvía al proveedor, solo a los hosts de `RELAY_ALLOW_<PROVIDER>`, sin Origin, Referer ni cookies |
| `POST /in/veriff` | Veriff (webhook de decisión) | Reenvía el cuerpo crudo con su firma HMAC al BFF (`RELAY_INBOUND_TARGET/idv-hooks/veriff`) |
| `GET /listo` | Navegador del firmante (Veriff en modo hosted) | Página de regreso: "puedes cerrar esta pestaña" |

## Opción A: Vercel (`*.vercel.app` o dominio propio)

1. Crear un proyecto de Vercel con **Root Directory** = `deploy/idv-relay` (framework: Other). No hay build.
2. Variables del proyecto: las de [`.env.example`](.env.example).
3. Si se usa un dominio propio, agregarlo al proyecto en Vercel; si no, queda en `https://<proyecto>.vercel.app`.
   Evitar que el nombre del proyecto o del equipo de Vercel incluya el nombre de la empresa: forma parte del dominio.

## Opción B: servidor propio

`node server.mjs` (Node 20+, puerto `PORT`, 8787 por omisión) detrás de Caddy/nginx con el certificado del dominio
neutro. El certificado no debe compartir SAN con el dominio de la empresa.

## BFF

```
IDV_RELAY_URL=https://<relay>
IDV_RELAY_TOKEN=<el mismo RELAY_TOKEN>
IDV_RELAY_INBOUND_SECRET=<el mismo RELAY_INBOUND_SECRET>
IDV_RETURN_URL=https://<relay>/listo        # solo VERIFF_MODE=hosted
```

En el portal de Veriff, la URL del webhook de decisión es `https://<relay>/in/veriff`.

## Pruebas

`node --test relay.test.mjs`
