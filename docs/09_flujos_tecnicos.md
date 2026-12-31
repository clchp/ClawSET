# 09. Flujos técnicos detallados de ClawSET

**Versión:** 2.0  
**Estado:** Diseño técnico consolidado  
**Proyecto:** ClawSET

---

## 1. Objetivo

Describir el recorrido técnico completo de los principales procesos de ClawSET desde la interfaz hasta PostgreSQL, el almacenamiento privado de imágenes y el motor de inteligencia, garantizando coherencia con `02_arquitectura_modular.md`, `05_modelo_datos.md`, `06_arquitectura_tecnica.md`, `07_contratos_api.md` y `08_motor_inteligencia.md`.

## 2. Convenciones generales

Todos los flujos cumplen estas reglas transversales:

1. El frontend se comunica exclusivamente con el backend vía `/api/v1` enviando cookies (`credentials: 'include'`) y, en operaciones que modifican estado (`POST`, `PUT`, `PATCH`, `DELETE`), el token CSRF (patrón Synchronizer Token) en la cabecera `X-CSRF-Token` obtenido de `GET /api/v1/auth/csrf-token`. Tras `login` o `register` (donde se regenera la sesión), el frontend obtiene un nuevo token CSRF asociado a la nueva sesión antes de ejecutar futuras operaciones protegidas.
2. El backend valida todos los datos recibidos incluso si el frontend ya aplicó validaciones.
3. Las operaciones privadas requieren sesión válida en PostgreSQL (`sesiones` vía `connect-pg-simple` con `createTableIfMissing: false`) y verificación en PostgreSQL de que `usuarios.estado = 'active'` (no confiar únicamente en un estado guardado en `req.session`).
4. El backend obtiene `userId` únicamente desde la sesión autenticada, nunca desde parámetros del cliente.
5. **Política uniforme de errores de acceso:** ante cualquier recurso privado por ID que no exista o pertenezca a otro usuario, el backend devuelve **`404 RESOURCE_NOT_FOUND`**. Se reserva **`403 FORBIDDEN`** únicamente para operaciones prohibidas sobre recursos compartidos conocidos (como subcategorías predeterminadas) o fallo CSRF (`403 CSRF_TOKEN_INVALID`).
6. Las operaciones multi-tabla se ejecutan dentro de transacciones de PostgreSQL.
7. Los identificadores internos y estados usan inglés (`snake_case` en BD y valores de API; `camelCase` en claves JSON), mientras la interfaz se presenta en español.
8. Las imágenes privadas no se almacenan en PostgreSQL ni se exponen por ruta física; se entregan mediante endpoints autenticados con `Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`.

---

## 3. Flujo de registro de usuaria

1. La usuaria completa el formulario de registro en el frontend.
2. El frontend asegura un token CSRF (`GET /api/v1/auth/csrf-token`) y envía `POST /api/v1/auth/register`.
3. `M1` (`users`) valida campos, normaliza el correo (`trim().toLowerCase()`) y comprueba unicidad sobre `LOWER(correo)`.
4. Genera el hash seguro de la contraseña (Argon2id o bcrypt).
5. Dentro de una transacción crea el registro en `usuarios` (`estado = 'active'`) e inicializa el perfil en `perfiles_estilo` (`cuestionario_estado = 'pending'`, `preferencias_declaradas = '{}'`, `preferencias_inferidas = '{}'`).
6. Regenera el `sid` de sesión (`req.session.regenerate`), guarda `userId` en `sess`, persiste la sesión en `sesiones` (`connect-pg-simple`) y establece la cookie segura.
7. Devuelve `201 Created` con los datos públicos de la cuenta, `onboardingCompleted: false` y `questionnaireStatus: "pending"`.
8. El frontend solicita un nuevo token CSRF (`GET /api/v1/auth/csrf-token`) asociado a la nueva sesión y dirige a la usuaria al onboarding (donde podrá completar u omitir el cuestionario inicial).

---

## 4. Flujos de sesión y gestión de cuenta

### 4.1. Inicio de sesión

1. El frontend envía `POST /api/v1/auth/login` (con `X-CSRF-Token`).
2. `M1` normaliza el correo, busca la cuenta en `usuarios` y verifica el hash de la contraseña.
3. Si la cuenta no existe, la contraseña no coincide o `usuarios.estado <> 'active'` (incluyendo cuentas `deactivated` o `blocked`), responde `401 INVALID_CREDENTIALS` sin revelar si el correo existe ni el estado interno.
4. Si es válida, regenera `sid` (`req.session.regenerate`), guarda `userId` en `sess`, persiste la sesión en `sesiones` y entrega la cookie segura.
5. Devuelve `200 OK` con `user`, `onboardingCompleted` y `questionnaireStatus`.
6. El frontend solicita un nuevo token CSRF (`GET /api/v1/auth/csrf-token`) asociado a la nueva sesión y redirige según el estado del flujo: al onboarding únicamente si `questionnaireStatus === "pending"`, o al Dashboard si es `"completed"` o `"skipped"` (nunca basándose únicamente en `onboardingCompleted`, para evitar bucles cuando se omitió el cuestionario).

### 4.2. Cierre de sesión

1. El frontend envía `POST /api/v1/auth/logout` (con `X-CSRF-Token`).
2. `M1` ejecuta `req.session.destroy()` eliminando el registro en `sesiones` y limpia la cookie de sesión.
3. Responde `204 No Content` y el frontend redirige a la pantalla de acceso.

### 4.3. Actualización de datos básicos y eliminación lógica de cuenta

- **Actualización (`PATCH /api/v1/users/me`):** `M1` valida campos permitidos (`name`, `lastName`), actualiza `usuarios` y devuelve `200 OK` con la misma estructura exacta de `GET /api/v1/users/me`.
- **Eliminación lógica / desactivación (`DELETE /api/v1/users/me`):**
  1. La usuaria confirma la desactivación en el modal de *Mi Perfil* ingresando su contraseña actual.
  2. El frontend envía `DELETE /api/v1/users/me` con `{ currentPassword }` y `X-CSRF-Token`.
  3. `M1` verifica la contraseña actual (`401 INVALID_CREDENTIALS` si falla).
  4. Dentro de una transacción actualiza `usuarios` estableciendo `estado = 'deactivated'` y `fecha_desactivacion = NOW()`, y elimina todas las sesiones activas de esa usuaria mediante `DELETE FROM sesiones WHERE (sess->>'userId') = $1` (apoyado en el índice funcional `idx_sesiones_user_id`).
  5. Limpia la cookie y responde `204 No Content`.
  6. Se conserva la trazabilidad de los registros relacionados (sin borrado físico en cascada). A partir de ese momento la cuenta no puede iniciar sesión ni acceder a recursos ni imágenes privadas, y su correo continúa reservado por el índice único `uq_usuarios_correo_lower`.

*(Nota: la recuperación de contraseña queda fuera del MVP y no tiene flujo técnico en el alcance actual.)*

---

## 5. Flujo de cuestionario de estilo (omitible e historial de envíos)

### 5.1. Omitir durante el onboarding

1. La usuaria selecciona *Omitir por ahora*.
2. El frontend envía `POST /api/v1/profile/onboarding/skip` (con `X-CSRF-Token`).
3. `M2` (`profile`) bloquea la fila del perfil y aplica transición idempotente: `pending` → `skipped` (`onboardingCompleted: false`); si ya estaba `skipped` responde `200 OK` sin cambios; si ya estaba `completed` responde `200 OK` manteniendo `completed` sin degradar el estado ni borrar preferencias.
4. La usuaria ingresa al Dashboard. Si luego intenta usar el estilista, la interfaz puede sugerirle completar el cuestionario para mejorar la personalización.

### 5.2. Completar o volver a responder el cuestionario

1. El frontend autenticado solicita `GET /api/v1/questionnaire` (catálogo v1 de 11 preguntas activas y 82 opciones) y opcionalmente `GET /api/v1/questionnaire/responses?includeHistory=true` (`currentSubmission` + `history` con envíos anteriores y snapshots inmutables).
2. La usuaria envía sus respuestas mediante `PUT /api/v1/questionnaire/responses` (con `X-CSRF-Token`).
3. Dentro de una **única transacción**:
   - Bloquea la fila del usuario en `perfiles_estilo` con `SELECT ... FOR UPDATE` para serializar envíos simultáneos y evitar colisiones sobre `uq_envios_cuestionario_vigente`.
   - Valida versión vigente, preguntas activas de esa versión, ausencia de duplicados, pertenencia de opciones a cada pregunta, límites (`secondary_styles <= 4`, `preferred_fits <= 5`, `free_text <= 300`), obligatoriedad de `main_style` y compatibilidad cruzada entre estilos y colores.
   - Marca cualquier envío previo de la usuaria en `envios_cuestionario` con `es_vigente = FALSE` (conservando intactas sus respuestas anteriores y snapshots).
   - Inserta un nuevo registro en `envios_cuestionario` con `es_vigente = TRUE`.
   - Inserta las respuestas individuales en `respuestas_cuestionario` ligadas al nuevo `envio_id` junto con sus snapshots inmutables (`pregunta_snapshot`, `opcion_snapshot`).
   - Deriva de forma determinista `estilo_principal`, `estilos_secundarios` y las 9 claves administradas de `preferencias_declaradas` (reemplazando las administradas para no arrastrar selecciones antiguas omitidas, conservando claves ajenas a M2), marca `cuestionario_estado = 'completed'` e incrementa `version_perfil`, **sin modificar `preferencias_inferidas`**.
4. Devuelve `200 OK` con `submissionId`, `saved: true`, `profileUpdated: true`, `onboardingCompleted: true` y `questionnaireStatus: "completed"`.

*(Aclaración: este flujo construye y personaliza el perfil mediante reglas; no entrena automáticamente un modelo de IA.)*

---

## 6. Flujo de registro de prenda y archivos temporales

### 6.1. Carga y saneamiento de fotografía temporal

1. La usuaria selecciona una imagen en el frontend (validación previa: máx. 5 MB, JPEG/PNG/WebP, sin SVG).
2. El frontend envía `POST /api/v1/uploads/garments` (`multipart/form-data`, campo `image`, con `X-CSRF-Token`).
3. `M3` (`wardrobe`) + `shared/storage` validan obligatoriamente tamaño (`<= 5242880` bytes → `413` si excede) y firma real (*magic bytes*) aceptando solo `image/jpeg`, `image/png`, `image/webp` y rechazando `SVG` (`415`).
4. El servicio de imágenes comprime/normaliza la foto y **elimina metadatos EXIF sensibles** (GPS, dispositivo).
5. Persiste el binario en almacenamiento privado bajo una `storage_key` opaca (UUID) y registra la fila en `archivos_subidos` (`usuario_id`, `proposito = 'garment_image'`, `estado = 'temporary'`, `fecha_expiracion = NOW() + TTL`).
6. Devuelve `201 Created` con `uploadId`, `mimeType`, `sizeBytes`, `expiresAt` e `imageUrl: "/api/v1/uploads/garments/:uploadId/image"`.
7. El frontend puede previsualizar la imagen mediante `GET /api/v1/uploads/garments/:uploadId/image` (verificación de propiedad + `Cache-Control: private, no-store`).

### 6.2. Análisis visual opcional (Etapa 8A) y alternativa manual

- **Modo asistido (Etapa 8A):** el frontend envía `POST /api/v1/garments/analyze-image` con `{ uploadId }` (con `X-CSRF-Token` y *rate limiting* dedicado). `M3` comprueba propiedad (`404 RESOURCE_NOT_FOUND` si inexistente o ajeno) y estado `temporary` no expirado (`409 UPLOAD_NOT_AVAILABLE` si expirado o ya consumido). Si `archivos_subidos.atributos_ia_preliminares` ya contiene un análisis previo exitoso, lo reutiliza de inmediato sin volver a invocar al proveedor. En caso contrario, `M5/vision` deduplica llamadas concurrentes en vuelo (*single-flight*) por `userId:uploadId`, lee la imagen ya saneada (sin EXIF/GPS) desde `shared/storage`, invoca al adaptador configurado (`geminiVision.provider` sobre la API REST oficial `generateContent` con cabecera `x-goog-api-key` y timeout `AbortSignal.timeout`, o `disabledVision.provider` si está desactivado), normaliza la salida contra los catálogos oficiales (`confidence: null` si el proveedor no entrega confianza calibrada), persiste el resultado exitoso en `archivos_subidos.atributos_ia_preliminares` y devuelve `suggestedAttributes` con `requiresUserConfirmation: true`. Los fallos nunca se guardan en caché, permitiendo reintentos seguros.
- **Alternativa manual (Etapa 5 o si falla IA / proveedor desactivado):** si el proveedor está desactivado o devuelve error/timeout (`503 IMAGE_ANALYSIS_FAILED`), el frontend informa de manera comprensible y permite ingresar todos los atributos manualmente conservando intacto el `uploadId` ya cargado. La prenda solo se crea cuando la usuaria confirma explícitamente en `POST /api/v1/garments`.

### 6.3. Confirmación y persistencia de la prenda

1. La usuaria revisa o completa los atributos y envía `POST /api/v1/garments` con `uploadId` y los campos confirmados (`associatedStyles`, `seasons`, etc.).
2. `M3` valida que `categoryId` pertenezca a las siete categorías fijas y que `subcategoryId` (si existe) corresponda a esa categoría y sea predeterminada o propia.
3. Dentro de una **transacción**:
   - Comprueba existencia y propiedad de `uploadId` (`404 RESOURCE_NOT_FOUND` si no existe o pertenece a otra usuaria; `409 UPLOAD_NOT_AVAILABLE` si pertenece a la usuaria pero ya está asociado, vencido o eliminado).
   - Inserta en `prendas` (`estado = 'available'`, `archivo_id = uploadId` protegido por `UNIQUE (archivo_id)`, copiando `atributos_ia_preliminares` a `atributos_ia` si existía).
   - Ejecuta la transición atómica y condicional sobre `archivos_subidos`:
     `UPDATE archivos_subidos SET estado = 'attached', entidad_tipo = 'garment', entidad_id = $prendaId, fecha_expiracion = NULL WHERE id = $uploadId AND usuario_id = $userId AND estado = 'temporary' AND fecha_expiracion > NOW()`
     verificando obligatoriamente `rowCount === 1` antes de hacer `COMMIT` (si `rowCount !== 1`, ejecuta `ROLLBACK` y devuelve `409 UPLOAD_NOT_AVAILABLE`).
4. Devuelve `201 Created` con la prenda y `imageUrl: "/api/v1/garments/:id/image"`.

### 6.4. Limpieza de archivos temporales expirados

El servicio `cleanupExpiredUploads()` (ejecutable manualmente mediante `npm run cleanup:uploads`, sin intervalos automáticos embebidos en el servidor en Etapa 5) reclama atómicamente los registros vencidos antes de eliminar sus binarios mediante `UPDATE archivos_subidos SET estado = 'expired' WHERE estado = 'temporary' AND fecha_expiracion <= NOW() RETURNING id, storage_key;`. Sobre los registros reclamados elimina el archivo físico del storage privado (tratando `ENOENT` como ya eliminado) y, solo tras confirmar el borrado físico, actualiza su estado a `'deleted'` (conservando `'expired'` ante fallos de I/O para reintentos seguros).

---

## 7. Flujo de administración del armario y subcategorías personalizadas

- **Consulta (`GET /api/v1/garments`):** filtra por `usuario_id` de sesión y `fecha_eliminacion IS NULL`, aplicando paginación y filtros (`categoryId`, `subcategoryId`, `status`, `color`, `search`).
- **Imagen privada (`GET /api/v1/garments/:id/image`):** verifica sesión y propiedad (`404 RESOURCE_NOT_FOUND` si ajena o inexistente; permite servir prendas eliminadas lógicamente de la misma usuaria) y entrega binario con `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` y `Content-Disposition: inline`.
- **Edición (`PUT /api/v1/garments/:id`) y disponibilidad (`PATCH /api/v1/garments/:id/status`):** validan propiedad (`404` si ajena) y reglas de categoría/subcategoría; cambiar a `unavailable` excluye la prenda de nuevas recomendaciones.
- **Eliminación lógica (`DELETE /api/v1/garments/:id`):** establece `fecha_eliminacion = NOW()`, retirando la prenda del armario activo sin destruir referencias de outfits históricos.
- **Subcategorías personalizadas (`GET/POST/PUT/DELETE`):** solo se permiten dentro de las 7 categorías fijas (sin precargar subcategorías predeterminadas en Etapa 5). Intentar editar o eliminar una subcategoría predeterminada devuelve `403 FORBIDDEN`; intentar acceder a la subcategoría personalizada de otra cuenta devuelve `404 RESOURCE_NOT_FOUND`. `DELETE` aplica siempre desactivación lógica (`activa = FALSE`).

---

## 8. Flujo de solicitud y generación de outfits

1. La usuaria configura ocasión, estilo deseado, clima, preferencias adicionales y (en Etapa 10) `includeExternalSuggestions` (predeterminado `false`) y envía `POST /api/v1/stylist/requests`.
2. `M4` (`stylist`, orquestador) valida la entrada y registra la solicitud en `solicitudes_outfit` (`estado = 'processing'`).
3. `M4` solicita el perfil a `M2` (`perfiles_estilo`) y las prendas activas disponibles (`estado = 'available' AND fecha_eliminacion IS NULL`) con su `rol_outfit` a `M3`.
4. `M4` entrega estos datos estructurados a `M5` (`intelligence`), que ejecuta en orden estricto:
   - **Paso 1:** aplica restricciones obligatorias (`M5/rules`).
   - **Paso 2:** verifica validez estructural mínima mediante `rol_outfit` (`upper_body + lower_body + footwear` o `full_body + footwear`, con `outerwear`/`accessory` opcionales).
   - **Paso 3:** genera combinaciones completas acotadas (incluyendo variantes de `outerwear` y `accessory`) y las evalúa con el motor de lógica difusa Mamdani v1.1 (`M5/fuzzy`, `algebraic_sum`, fuente única `fuzzyConfig.v1.json`), sin rellenar dimensiones ausentes con `0.5` ni ocultar conflictos severos.
   - **Paso 4:** selecciona hasta 3 alternativas diversificadas ordenadas por `compatibilityScore DESC` y construye explicaciones en español (`M5/explanations`) basadas exclusivamente en los criterios realmente evaluados (sin exponer trazas internas).
5. Si no existe ninguna combinación estructuralmente válida y `includeExternalSuggestions = false`, `M4` actualiza la solicitud en `solicitudes_outfit` con **`estado = 'failed'`** y responde `422 INSUFFICIENT_WARDROBE` indicando los roles faltantes sin inventar prendas.
6. Si `includeExternalSuggestions = true`:
   - `M4` persiste la intención real (`incluir_sugerencias_externas = TRUE`), ejecuta primero las reglas obligatorias (`M5/rules`) y rechaza con `422 INSUFFICIENT_WARDROBE` (sin consultar proveedores) si la usuaria no tiene al menos `1` prenda propia elegible (prohibición absoluta de outfits 100 % externos).
   - Coordina el proveedor configurado (`disabled` por defecto o `local_catalog`) mediante `stylist.externalCoordinator.js` con contexto estrictamente genérico (sin datos personales), protección de prendas propias elegibles y límites acotados (`<= 4` llamadas, `limit: 5`, máx. `3` candidatos/rol).
   - Si el armario propio es insuficiente y el proveedor está desactivado o no disponible, marca la solicitud `failed` y responde **`503 EXTERNAL_PROVIDER_UNAVAILABLE`**; si el proveedor responde sin coincidencias compatibles, responde `422 INSUFFICIENT_WARDROBE`.
   - Si el armario propio ya es suficiente, continúa con prendas propias ante `provider_disabled`, `provider_unavailable` o `no_matches`, e incorpora como máximo `1` sugerencia complementaria en `1` opción cuando hay coincidencia para un rol sin prenda propia elegible (`status: 'applied'`).
7. `M4` delega en `M6` (`outfits`) la persistencia **transaccional**:
   - Fuera de la transacción SQL descarga y sanea (SSRF + Sharp sin EXIF/SVG) únicamente snapshots con `imagePermission === true`, rastreando exclusivamente archivos nuevos en `newlyStoredSnapshotKeys` para rollback seguro.
   - Obtiene `nextval(pg_get_serial_sequence('outfits', 'id'))` e inserta cada outfit en `outfits` como **versión 1** usando `OVERRIDING SYSTEM VALUE` (`id = new_id`, `origen = 'stylist'`, `numero_version = 1`, `outfit_padre_id = NULL`, `outfit_raiz_id = new_id`, `es_version_vigente = TRUE`, `explicacion` y `puntuacion_compatibilidad` — conservando `NULL` real cuando la compatibilidad no sea evaluable, nunca `0`).
   - Inserta sus elementos en `outfit_elementos` (`wardrobe_garment` o `external_suggestion` con `prenda_id = NULL`, `datos_snapshot` inmutable y, si está permitido, `archivo_snapshot_id` reutilizable en relación 1:N).
   - Marca `solicitudes_outfit.estado = 'completed'`.
8. `M4` devuelve `201 Created` con `{ request, outfits, externalSuggestions }` (comunicando `status`, `consulted`, `provider`, `includedCount` y `notice`). En el frontend, `outfitElementView.js` muestra el aviso correspondiente, distingue prendas propias de sugerencias externas/demostración, carga snapshots permitidos desde `/api/v1/outfit-elements/:id/image` y presenta placeholders accesibles cuando no existe imagen o falla su carga. `GET /api/v1/stylist/requests/:id` consulta las versiones 1 ordenadas por `puntuacion_compatibilidad DESC NULLS LAST, id ASC`.

*(Nota: la regeneración de recomendaciones también se coordina desde `M4`, no desde `M6`.)*

---

## 9. Flujo de consulta histórica y edición versionada de outfits

### 9.1. Consulta de historial y detalle

- `GET /api/v1/outfits` devuelve los outfits y versiones de la usuaria (`currentVersionOnly=false` por defecto en API; la interfaz muestra por defecto `currentVersionOnly=true` con opción «Todas las versiones»), filtrables por `favorite`, `occasion`, `currentVersionOnly` y `rootOutfitId`, incluyendo `versionsCount` sin N+1.
- `GET /api/v1/outfits/:id` devuelve la composición de esa versión, sus metadatos de linaje (`rootOutfitId`, `parentOutfitId`, `versionNumber`, `isCurrentVersion`, `versionsCount`), `occasion`, su `currentRating` y advertencias en elementos propios si `garment.isDeleted === true` o `garment.status === "unavailable"`.
- Las imágenes snapshot externas permitidas se sirven vía `GET /api/v1/outfit-elements/:id/image` con verificación de propiedad y cabeceras privadas.
- `PATCH /api/v1/outfits/:id/favorite` marca o quita favorito exclusivamente en esa versión sin eliminar jamás el outfit del historial ni desmarcar automáticamente otras versiones de la cadena.

### 9.2. Edición versionada (`PATCH /api/v1/outfits/:id/elements`)

1. La usuaria modifica elementos tomando como base cualquier versión de la cadena (`:id`, vigente o histórica) y envía `PATCH /api/v1/outfits/:id/elements` con `operations` (`replace`, `add`, `remove`, `reorder`).
2. `M6` (`outfits`) valida que `operations` no esté vacío, que no contenga operaciones contradictorias sobre un mismo `elementId` y que el outfit `:id` pertenezca a la usuaria (`404 RESOURCE_NOT_FOUND` si no).
3. Verifica que todo `elementId` referenciado pertenezca exactamente al outfit `:id` (`422` si no).
4. Verifica en BD que **todas** las prendas propias resultantes de la nueva versión (nuevas y heredadas) pertenezcan a la usuaria (`404` si una prenda nueva es ajena o inexistente), estén activas y `available` (`422 GARMENT_UNAVAILABLE` si alguna prenda nueva o heredada está eliminada o `unavailable`), y **deriva obligatoriamente su `rol` desde `categorias_prenda.rol_outfit`** (rechazando con `400` cualquier intento de enviar `role` desde el cliente).
5. Construye la composición resultante verificando ausencia de prendas duplicadas, preservando `external_suggestion` (y sus snapshots) en los elementos externos conservados y validando la **estructura mínima de outfit válido** (`422 INVALID_OUTFIT_STRUCTURE` si no cumple).
6. Dentro de una **única transacción** con orden determinista de bloqueos:
   - Bloquea primero la fila raíz de la cadena con `SELECT id FROM outfits WHERE id = $outfitRaizId AND usuario_id = $userId FOR UPDATE;` para serializar ediciones simultáneas.
   - Bloquea después todas las prendas propias implicadas ordenadas por `id ASC` con `FOR SHARE OF p`.
   - Calcula `nuevo_numero_version = MAX(numero_version) + 1` sobre toda la cadena `outfit_raiz_id` (por ejemplo, si existen V1, V2 y V3 y se edita V1, se crea V4).
   - Marca la versión vigente actual de la cadena (`outfit_raiz_id`) con `es_version_vigente = FALSE`.
   - Inserta una **nueva fila en `outfits`** con `outfit_raiz_id = editada.outfit_raiz_id`, `outfit_padre_id = editada.id`, `numero_version = nuevo_numero_version`, `es_version_vigente = TRUE`, `explicacion = NULL`, `puntuacion_compatibilidad = NULL`, `es_favorito = editada.es_favorito` (heredado de la versión editada), conservando `solicitud_id` y `origen`.
   - Inserta los nuevos elementos en `outfit_elementos` asociados al nuevo `outfit.id`.
   - **No modifica ni elimina ninguna versión anterior ni sus elementos históricos, ni altera `preferencias_inferidas`.**
7. Devuelve **`201 Created`** con la nueva versión completa del outfit (`currentRating: null`).

---

## 10. Flujo de valoración y retroalimentación

1. El frontend consulta el catálogo mediante `GET /api/v1/rating-reasons` y la valoración existente vía `GET /api/v1/outfits/:id/ratings`.
2. La usuaria envía su valoración con `PUT /api/v1/outfits/:id/ratings` (`score` 1..5, `liked`, `comment`, `reasons` con `reasonId` y opcionalmente `outfitElementId`).
3. Dentro de una **única transacción** con orden determinista de bloqueos (`perfiles_estilo FOR UPDATE` → `outfits FOR SHARE`):
   - Verifica propiedad del outfit (`404` si ajeno o inexistente), existencia/vigencia de motivos (`422`), restricción estricta de `outfitElementId` exclusivo para `dislike_item` (`422`) y pertenencia exacta de cada `outfitElementId` a esa versión `:id` (`422`).
   - Ejecuta el upsert en `valoraciones_outfit` y reemplaza sus filas en `valoracion_motivos` (evitando escritura redundante cuando el `PUT` es idéntico para preservar idempotencia total).
   - Carga las últimas 100 valoraciones almacenadas de la usuaria con los atributos confirmados de sus prendas y delega en `M5/preferences` el recálculo determinista e idempotente (`k = 6`, `[0.10, 0.90]`, sin penalización global ni contaminación por clima/ocasión).
   - Invoca a `M2` (`updateInferredPreferencesInternal` sobre el mismo cliente transaccional) para persistir exclusivamente `preferencias_inferidas` sin sobrescribir `preferencias_declaradas` y sin alterar la fórmula del motor difuso v1.1.
4. Devuelve `200 OK` con la valoración vigente.

---

## 11. Flujo de perfil, avatar y medidas corporales

- **Perfil (`M2`):** `GET /api/v1/profile` devuelve por separado `declaredPreferences` e `inferredPreferences`; `PUT /api/v1/profile` modifica exclusivamente `estilo_principal`, `estilos_secundarios` y `preferencias_declaradas`. No consulta ni expone datos de `avatares` ni `medidas_corporales`.
- **Avatar opcional (`M7` — Etapa 11):**
  1. `GET /api/v1/avatar` devuelve la configuración persistida o el estado por defecto (`type: "generic"`, `configuration: {}`, `isDefault: true`, `updatedAt: null`) sin insertar filas.
  2. El frontend (`frontend/pages/avatar.html`, `avatar.service.js`, `avatarFigure.js`, `avatar.page.js`) renderiza un **SVG 2D paramétrico seguro** creado exclusivamente con `document.createElementNS` sobre paletas cerradas (cero `innerHTML`, cero fotografías subidas, cero IA generativa y cero probador virtual 3D).
  3. Al guardar personalización (`PUT /api/v1/avatar` con `type: "custom"`), el frontend envía únicamente los atributos seleccionados (al menos uno; máximo 3 accesorios sin duplicados) sin rellenar campos vacíos con valores inventados.
  4. El cambio a **maniquí genérico** (`PUT /api/v1/avatar` con `type: "generic"` o `DELETE /api/v1/avatar` idempotente) solicita confirmación modal cuando existe personalización activa, limpia `configuracion` a `{}` y muestra la silueta editorial neutra sin rasgos personalizados.
- **Previsualización editorial 2D de outfits (`M7 -> M6`, solo lectura):**
  1. Desde **Mi Avatar**, la usuaria puede consultar sus outfits guardados vigentes o favoritos mediante `GET /api/v1/outfits` y `GET /api/v1/outfits/:id`.
  2. El componente `avatarFigure.js` proyecta acentos cromáticos referenciales 2D validados contra `COLOR_HEX`, mientras las tarjetas laterales reutilizan `outfitElementView.js` para mostrar tanto prendas propias (`wardrobe_garment`, `/api/v1/garments/:id/image`) como sugerencias externas (`external_suggestion`, `/api/v1/outfit-elements/:id/image` o placeholder accesible).
  3. Se muestra de forma permanente el aviso de que se trata de una previsualización referencial 2D y no una prueba virtual realista. No altera puntuación, generación ni historial en `M4`–`M6`.
- **Medidas corporales privadas (`M7` — Etapa 11):**
  1. `GET /api/v1/profile/measurements` devuelve las medidas registradas o valores nulos sin insertar filas.
  2. `PUT /api/v1/profile/measurements` aplica actualización parcial atómica (`INSERT ... ON CONFLICT DO UPDATE`): conserva campos omitidos y `otherMeasurements: {}`, actualiza valores numéricos validados en rango y elimina del JSONB cualquier clave enviada como `null` (el frontend nunca envía `0` por campos vacíos).
  3. `DELETE /api/v1/profile/measurements` elimina de forma idempotente todas las medidas (`204 No Content`) tras confirmación modal en la interfaz.
  4. **Aislamiento y privacidad:** ningún dato corporal se almacena en `localStorage`/`sessionStorage`, se registra en logs/consola ni se comparte con `M2`, `M4`, `M5`, Gemini ni proveedores externos. Toda la aplicación funciona sin configurar avatar ni medidas.

---

## 12. Flujo de errores y política HTTP

- **Validación sintáctica o de reglas de negocio:** `400` / `422` (`VALIDATION_ERROR`, `INSUFFICIENT_WARDROBE`, `INVALID_OUTFIT_STRUCTURE`).
- **Autenticación / cuenta desactivada:** `401` (`UNAUTHENTICATED`, `INVALID_CREDENTIALS`).
- **Autorización y CSRF:** `404 RESOURCE_NOT_FOUND` para cualquier recurso privado inexistente o de otro usuario; `403 FORBIDDEN` solo para acciones prohibidas sobre recursos compartidos conocidos (como subcategorías predeterminadas) y `403 CSRF_TOKEN_INVALID` para fallos de CSRF.
- **Archivos:** `413 FILE_TOO_LARGE` (> 5 MB), `415 UNSUPPORTED_MEDIA_TYPE` (incluyendo SVG).
- **Límites de uso:** `429 RATE_LIMIT_EXCEEDED`.
- **Proveedores externos / BD:** `503` controlado sin exponer claves, trazas ni rutas internas y revirtiendo transacciones incompletas.

---

## 13. Orden oficial de implementación

La secuencia oficial para implementar y probar progresivamente todos estos flujos se encuentra únicamente en **`docs/10_plan_implementacion.md`**, que actúa como fuente de verdad del cronograma por etapas.

---

**Fin del Documento 09.**
