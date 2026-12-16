# Agente de chat de Prestige

Estado: fases 1, 2 y 3 en el PR #49 (diciembre 2026). Rama de trabajo `claude/project-thread-nno0il` → `develop`.

## Principio

El agente ve y hace **exactamente lo que la persona puede ver y hacer en la web**, ni más ni menos.

- Cada herramienta llama a una ruta del BFF que ya usa la web, **con el token y el tenant de la petición del usuario**
  (`backend/bff/src/chat/agent/bff-loopback.ts`). Pasa por los mismos guards: JWT, `TenantContextGuard` (membresía y
  roles recortados), `RolesGuard`, RLS, throttling y validación de DTO. No hay consultas directas a la base ni rol de sistema.
- Si el BFF responde 403/404, el agente lo dice; no busca otro camino.
- Donde una ruta de la web es más amplia que la participación del usuario (p. ej. `GET /documents?caseId=`, que filtra solo
  por tenant), el agente pone antes una puerta que aplica la regla de participación del BFF (`/cases/:id/attachments`).
  El agente solo puede ser **más** estricto que la web.
- **Firmar, aprobar, rechazar, dar consentimiento, delegar y completar tareas son siempre humanos.** No hay herramienta para
  eso; el agente da el enlace a la pantalla (`/documents/:id/firmar`).
- El token nunca llega al modelo ni a la auditoría. Los resultados se recortan y se enmascaran (`maskPii`) antes de enviarse
  al proveedor de IA. La auditoría guarda solo el nombre de cada herramienta y si funcionó.
- Las respuestas de herramientas se pasan al modelo dentro de `<resultados>` como datos, no instrucciones.

## Fases

1. **Consultas y dictado (este PR).** Chat abierto a todos los roles. Herramientas de solo lectura: `mi_resumen`,
   `mis_pendientes_de_firma`, `mis_envios`, `mis_tareas`, `estado_de_solicitud` (con bloqueantes), `documento`,
   `buscar_expedientes`, `documentos_de_expediente`, `procesos_disponibles`, `formatos_disponibles`. Borradores de
   flujo/formato siguen siendo solo de `admin`. Micrófono con la Web Speech API: primero reconocimiento en el equipo
   (`processLocally`); el servicio en la nube del navegador solo con permiso explícito de la persona.
   Arreglo A-07: `/signature-requests/:id/status` y `/workflows/by-request/:id` ahora exigen participación a quien no es
   `sender`/`admin`/`auditor` (antes bastaba el tenant).
2. **Acciones con confirmación (`chat/agent/agent-actions.ts`, `components/chat/action-card.tsx`).** El modelo solo
   *propone* (`actions`): `crear_expediente`, `llenar_formato` (enviar un formato a firma) y `cancelar_solicitud`.
   El BFF la prepara con consultas del propio usuario (si no ve el formato o la solicitud, no se propone), deja vacíos los
   datos que se enmascararon a la IA y marca como "terminar en la pantalla" los formatos con anexos obligatorios o datos
   dependientes. La web muestra la tarjeta; la persona corrige datos, elige firmantes en su directorio y confirma con dos
   clics. La ejecución la hace la web con sus funciones de siempre (`createCase`, `instantiateFormat`, `cancelRequest`),
   así que el BFF vuelve a aplicar permisos. `POST /chat/actions/log` solo deja constancia (`AI_CHAT_ACTION_CONFIRMED`).
   Lectura nueva: `detalle_formato`.
3. **Guía de envío y preguntas.** Herramienta `revisar_antes_de_enviar` (usa `POST /document-templates/:id/preview-flow`,
   la misma vista previa sin efectos de la web; `BffLoopback.previewPost` rechaza cualquier otra ruta POST) para decir a
   quién le tocará y qué datos faltan. El prompt lleva un mapa de la web para guiar (bandeja, enviados, nuevo envío,
   formatos, documentos, tareas, verificación). Enviar un PDF propio sigue en `/new`: subir y colocar firmas es en pantalla.

## Configuración

- `CHAT_LOOPBACK_URL` (opcional): base interna del BFF para las consultas del agente. Por defecto `http://127.0.0.1:$PORT`.
- Cuotas de IA por tenant (`AI_RPM_PER_TENANT`, `AI_MONTHLY_PER_TENANT`): cuenta un uso por mensaje, aunque el agente
  consulte varias herramientas. Al abrir el chat a todos los roles conviene revisar el tope mensual (300 por defecto).

## Alcance de expedientes y documentos (decisión de Dave, 16 dic 2026)

Quien no es `sender`/`admin`/`auditor` solo ve expedientes propios, los anteriores a las carpetas (`ownerId` nulo, como ya
los muestra Drive) y los que tienen una solicitud en la que pidió, firma o es delegado. Aplica a `GET /cases`,
`GET /cases/:id`, `GET /documents`, `GET /documents/:id`, `/content`, `/presented` y `GET /workflows`
(`common/request-visibility.ts`). Responde 404, no 403.
