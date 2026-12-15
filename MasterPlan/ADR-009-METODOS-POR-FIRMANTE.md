# ADR-009 — Métodos de firma por firmante (reglas Y/O)

Estado: **aceptado para Fase 1** (6 dic 2026). Las tres preguntas abiertas se tomaron con la interpretación propuesta; si el dueño decide otra cosa, este ADR se corrige antes de la Fase 2.

## Contexto

Hasta hoy la solicitud tiene una lista de métodos (`SignatureRequest.methods`) y **cada firmante elige uno** (O). Los candados Y son fijos y por solicitud (`requirePasskey`, `kycPolicy`). Se pidió enviar un documento a N personas y definir **por firmante** con qué método(s) firma, con combinaciones O/Y:

1. `DIGITAL o MULTILATERAL`
2. `MULTILATERAL o AUTÓGRAFA`
3. `DIGITAL y (MULTILATERAL o AUTÓGRAFA)`
4. Atajo: todos con `DIGITAL y MULTILATERAL`.

## Decisiones

1. **Por fases.** Fase 1: reglas Y/O por firmante con los métodos locales (DIGITAL, AUTOGRAFA, ACCEPT, PASSKEY). MULTILATERAL sigue todo-o-nada (`MULTILATERAL_EXCLUSIVE`): el PDF final lo entrega el servicio remoto y mezclarlo no se puede probar sin el servicio real. Fase 2: mezclar MULTILATERAL cuando haya credenciales y ambiente de SeguriSign. **Fase 2 hecha (dic 2026), ver «Firma avanzada combinada».**
2. **El 3.er ejemplo** se lee como `DIGITAL y (MULTILATERAL o AUTÓGRAFA)`.
3. **Firmas y verificaciones van separadas.** Una regla combina *firmas* (lo que deja marca en el documento o en la evidencia). Las *verificaciones* (passkey como candado, KYC/prueba de vida, OTP futuro) siguen siendo candados por solicitud y se exigen antes de cada paso de firma. PASSKEY como *método de firma* sigue disponible dentro de una regla.

## Modelo

- `Signer.methodRule Json?`: regla en forma normal conjuntiva, una lista de **pasos**; cada paso es una lista de métodos de los que basta uno. `[["DIGITAL"],["MULTILATERAL","AUTOGRAFA"]]` = `DIGITAL y (MULTILATERAL o AUTÓGRAFA)`. `null` = comportamiento anterior: un paso con todos los métodos de la solicitud.
- `Signer.completedMethods SignatureMethod[]`: avance. El firmante queda `FIRMADO` solo cuando cada paso tiene un método cumplido; mientras tanto sigue `PENDIENTE` y su turno no avanza.
- `SignatureRequest.methods` es la unión de los métodos de todas las reglas (lo que ya validan política, capacidades y `MULTILATERAL_WITH_PADES`).
- Atajo «todos»: `signerRule` en el cuerpo de creación se aplica a los firmantes sin regla propia.

## Reglas de validación

- Cada paso no vacío; un método no se repite entre pasos; todos los métodos pertenecen a `methods` de la solicitud.
- MULTILATERAL no va en la misma solicitud que DIGITAL o CERTIFICADO_UNICO (400 `MULTILATERAL_WITH_PADES`); con los demás se combina en Y y en O.
- BIOMETRICA (asíncrona, la cierra el reconciliador) solo en reglas de un paso.
- **Orden**: AUTÓGRAFA reescribe el PDF e invalidaría un PAdES previo. Un firmante no puede usar DIGITAL mientras tenga pendiente un paso que solo admite métodos visuales (409 `VISUAL_STEP_FIRST`). Al crear, en orden SECUENCIAL, se rechaza (400 `RULE_UNSATISFIABLE`) la regla de un firmante que exige un paso solo visual después de un firmante cuya regla exige DIGITAL; en PARALELO queda como advertencia.
- Métodos que el firmante puede usar ahora = los de sus pasos pendientes ∩ los permitidos por el estado del PDF.

## Firma avanzada combinada (Fase 2, dic 2026)

Probado contra el servicio real de SeguriSign (ambiente de pruebas, e.firma de pruebas del SAT):

- Al cerrar (`finalize/{id}/false`) el servicio entrega SU PDF: reescrito completo (no incremental), con una leyenda del hash y su propio sello incrustado. El contenido de la página se conserva (texto e imágenes: una autógrafa estampada antes de crear el proceso sale en el PDF final).
- Un PAdES aplicado antes de crear el proceso queda en el archivo pero ya no verifica (la integridad del ByteRange se rompe). Sobre el PDF que entrega el servicio no se puede anexar otro PAdES (su xref no admite la actualización incremental). Por eso DIGITAL y CERTIFICADO_UNICO quedan fuera; los ejemplos 3 y 4 de arriba no son posibles.
- El servicio cierra aunque falten firmas, así que el cierre lo decide Prestige.

Reglas:

- ACEPTAR, PASSKEY, BIOMETRICA, SSH y VIDEOFIRMA no tocan el PDF: se combinan libremente.
- AUTÓGRAFA solo antes de abrir el proceso remoto (el primer `begin`, que sube el PDF). Abrirlo se hace con la fila del documento bloqueada; mientras alguien pendiente deba estampar una autógrafa obligatoria, no se abre (409 `MULTILATERAL_WAITING_AUTOGRAPH`). Con el proceso abierto, `allowedMethodsForRequest` ya no ofrece métodos que toquen el PDF. Dentro de una regla, la autógrafa va antes que MULTILATERAL (`VISUAL_STEP_FIRST`); en SECUENCIAL se rechaza una autógrafa obligatoria después de una firma avanzada obligatoria (`RULE_UNSATISFIABLE`).
- El proceso remoto se cierra con el paso que termina la solicitud, sea del método que sea. Si lo termina otro método, `SigningRouter.multilateralClose` finaliza y el PDF del servicio queda como copia presentada (con su constancia NOM-151). Sin ninguna firma avanzada registrada no se cierra (no se reemplaza el PDF). Si el servicio no entrega el PDF, el firmante queda `PENDIENTE` con `pendingRef = multilateral-close:<proceso>` y el reconciliador lo reintenta con el adaptador de firma avanzada. Una biometría asíncrona que termina la solicitud espera al cierre remoto antes de completarse.

## Evidencia y auditoría

Cada paso deja su evento de auditoría (`SIGNATURE_STEP_APPLIED` con el método) en la cadena con `prevHash`. El manifiesto conserva su forma (método final por firmante) para no romper la verificación de manifiestos existentes; el sello RFC 3161 por evento se emite al completar la regla. Agregar todos los métodos al manifiesto queda para cuando se versione su formato.

## Consecuencias

- Las solicitudes existentes no cambian (regla `null`).
- La UI de envío muestra, por firmante, «Cualquiera de los métodos» o pasos personalizados, y un atajo para aplicar la misma regla a todos. La pantalla de firma muestra los pasos y cuáles faltan.
