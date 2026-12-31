# 10. Plan de implementación de ClawSET

**Archivo:** `docs/10_plan_implementacion.md`  
**Versión:** 2.0  
**Estado:** Plan oficial de desarrollo (única fuente de verdad para el orden de etapas)  
**Proyecto:** ClawSET

---

## 1. Objetivo

Establecer el orden oficial, progresivo y verificable para desarrollar ClawSET con Antigravity como entorno asistido, respetando la arquitectura modular, el modelo relacional de PostgreSQL, los contratos de API y las decisiones de producto aprobadas.

Este documento constituye la **única fuente oficial para el orden de etapas de implementación**.

## 2. Documentación de referencia

Antes de implementar cualquier tarea, se consultarán los documentos de `docs/`:

| Documento | Archivo | Propósito |
|---|---|---|
| 01 | `01_Requisitos.md` | Requisitos funcionales, alcance y exclusiones del MVP |
| 02 | `02_arquitectura_modular.md` | Módulos `M1`–`M7`, responsabilidades y grafo acíclico |
| 03 | `03_mapa_navegacion.md` | Navegación, flujos de usuario y estados vacíos |
| 04 | `04_diseño_pantallas.md` | Inventario de pantallas Stitch (`ClawSET AI Stylist Dashboard`) y correspondencia por etapas |
| 05 | `05_modelo_datos.md` | Modelo relacional PostgreSQL 15+ (19 entidades, FKs compuestas, enums, índices) |
| 06 | `06_arquitectura_tecnica.md` | Arquitectura técnica, seguridad detallada, imágenes privadas y estructura |
| 07 | `07_contratos_api.md` | Contratos oficiales de la API REST `/api/v1` |
| 08 | `08_motor_inteligencia.md` | Restricciones obligatorias, validez estructural, lógica difusa y explicabilidad |
| 09 | `09_flujos_tecnicos.md` | Flujos técnicos de extremo a extremo |
| 10 | `10_plan_implementacion.md` | Plan oficial y orden de implementación |

### 2.1. Reglas de interpretación y exclusiones del MVP

- Los documentos `01`–`09` definen el qué y el cómo; este documento (`10`) define el **orden oficial de construcción**.
- **Fuera del MVP y fuera del plan actual:**
  - **Recuperación de contraseña:** excluida del MVP; no se implementan pantallas, rutas ni endpoints de recuperación.
  - **Creación manual de outfits desde cero:** funcionalidad posterior fuera del MVP (solo contemplada estructuralmente mediante `outfits.origen = 'manual'` sin agregar código ni pantallas en el MVP).
  - **Prueba virtual 3D avanzada, comunidad y compras integradas:** funcionalidades posteriores fuera del plan actual.
- **Convención de idioma:** identificadores técnicos y valores internos (BD y API) en **inglés**; interfaz de usuario en **español**.

## 3. Principios de implementación

- **Desarrollo incremental:** cada etapa produce funcionalidades reales y verificables antes de pasar a la siguiente.
- **Monolito modular sin dependencias circulares:** respetar el grafo acíclico de `02_arquitectura_modular.md` y la separación de capas (`routes`, `controllers`, `services`, `repositories`, `middlewares`, `shared`, `config`).
- **Sin funcionalidades simuladas:** el frontend solo integra pantallas cuyo backend ya exista y funcione realmente.
- **Validación continua:** ninguna etapa se considera terminada sin pruebas ejecutadas y revisión de la usuaria.

## 4. Tecnologías y herramientas

- **Frontend:** HTML, CSS, JavaScript (referencia visual: proyecto Stitch `ClawSET AI Stylist Dashboard`).
- **Backend:** Node.js, Express, API REST (`/api/v1`), `express-session` + `connect-pg-simple` para sesiones en PostgreSQL.
- **Base de datos:** PostgreSQL 15+.
- **Inteligencia artificial:** proveedor externo de visión artificial (Etapa 8A), motor propio de lógica difusa y explicabilidad (Etapa 8B).
- **Herramientas auxiliares:** Python para experimentación, análisis y pruebas del motor difuso (sin servidor independiente inicial), Git y GitHub.

## 5. Estructura oficial del proyecto (unificada con `06_arquitectura_tecnica.md`)

```text
clawset/
│
├── docs/
│
├── frontend/
│   ├── index.html
│   ├── pages/
│   └── assets/
│       ├── css/
│       ├── js/
│       └── images/
│
├── backend/
│   ├── migrations/
│   ├── src/
│   │   ├── config/
│   │   ├── middlewares/
│   │   ├── shared/
│   │   │   ├── errors/
│   │   │   └── storage/
│   │   ├── routes/
│   │   │   └── index.js
│   │   ├── modules/
│   │   │   ├── users/
│   │   │   ├── profile/
│   │   │   ├── wardrobe/
│   │   │   ├── stylist/
│   │   │   ├── intelligence/
│   │   │   ├── outfits/
│   │   │   └── avatar/
│   │   ├── app.js
│   │   └── server.js
│   ├── tests/
│   ├── .env.example
│   └── package.json
│
├── python/
│   ├── experiments/
│   ├── scripts/
│   ├── tests/
│   └── requirements.txt
│
├── .gitignore
└── README.md
```

---

## 6. Etapas oficiales de implementación

### Etapa 1. Preparación del entorno

**Objetivo:** dejar preparada la base ejecutable del proyecto y verificar PostgreSQL.

Actividades:

1. Crear la estructura de carpetas unificada (Sección 5).
2. Inicializar Node.js, Express y validación de variables de entorno al arranque.
3. Configurar conexión a PostgreSQL.
4. Implementar `GET /api/v1/health` verificando servidor y conectividad a PostgreSQL.
5. Configurar Git, `.gitignore`, `.env.example` y `README.md` inicial.

Criterios de aceptación:

- El servidor arranca validando variables de entorno sin secretos en código.
- `GET /api/v1/health` responde `200 OK` con `database: "connected"`.

### Etapa 2. Diseño y migraciones de base de datos

**Objetivo:** construir la estructura relacional completa de `docs/05_modelo_datos.md` en PostgreSQL 15+.

Actividades:

1. Configurar herramienta de migraciones reproducibles en `backend/migrations/`.
2. Crear las 19 tablas (incluyendo `sesiones`, `envios_cuestionario`, `archivos_subidos`, `outfits` versionado y `valoracion_motivos` con PK sustituta `id` + `UNIQUE NULLS NOT DISTINCT`).
3. Implementar FKs compuestas de aislamiento entre usuarios, restricciones `CHECK`, `TIMESTAMPTZ` e índice único sobre `LOWER(correo)`.
4. Crear los índices compuestos orientados a consultas reales paginadas.
5. Precargar catálogos iniciales: las **7 categorías principales fijas** con `rol_outfit`, subcategorías predeterminadas, `motivos_valoracion` y preguntas iniciales del cuestionario.
6. Verificar integridad referencial y aislamiento entre cuentas mediante pruebas SQL.

Criterios de aceptación:

- Las migraciones crean todas las tablas, restricciones e índices desde cero sin errores.
- Las restricciones impiden relacionar registros de distintos usuarios, valores de estado inválidos y archivos > 5 MB o formatos prohibidos.

### Etapa 3. Backend base, sesiones y autenticación (`M1`)

**Objetivo:** construir la infraestructura de seguridad de la API, sesiones en PostgreSQL y gestión de cuentas.

Actividades:

1. Configurar Express, política **CORS** estricta (`credentials: true`), **protección CSRF** (`GET /api/v1/auth/csrf-token` + validación `X-CSRF-Token`), manejo centralizado de errores y validación de esquemas.
2. Configurar `express-session` con **`connect-pg-simple`** sobre `sesiones` (`tableName: 'sesiones'`, `createTableIfMissing: false`), índice funcional `(sess->>'userId')`, cookies seguras diferenciadas por entorno (`development` vs. `production`) y regeneración de `sid` (`req.session.regenerate()`) al registrar e iniciar sesión (con obtención de nuevo token CSRF tras regenerar sesión).
3. Implementar *rate limiting* para autenticación (`429 RATE_LIMIT_EXCEEDED`).
4. Implementar `POST /api/v1/auth/register` (creando `usuarios` + `perfiles_estilo` en transacción) y `POST /api/v1/auth/login` (hashing Argon2id/bcrypt, correo normalizado, rechazo de cuentas inactivas sin filtrar estado).
5. Implementar `POST /api/v1/auth/logout`, `GET /api/v1/users/me`, `PATCH /api/v1/users/me` y **`DELETE /api/v1/users/me` (eliminación lógica)** desactivando la cuenta (`deactivated`), registrando `fecha_desactivacion` e invalidando todas sus sesiones activas.
6. Proteger rutas privadas comprobando sesión válida y `usuarios.estado === 'active'`, aplicando la política `404 RESOURCE_NOT_FOUND` vs. `403 FORBIDDEN`.

*(Sin recuperación de contraseña — fuera del MVP.)*

Criterios de aceptación:

- Registro, login, logout, consulta/edición de cuenta y desactivación lógica funcionan con pruebas automatizadas.
- Una cuenta desactivada no puede iniciar sesión ni usar sesiones anteriores.
- Solicitudes mutantes sin token CSRF válido son rechazadas con `403 CSRF_TOKEN_INVALID`.

### Etapa 4. Perfil y cuestionario (`M2`)

**Objetivo:** gestionar el cuestionario omitible v1 (11 preguntas y 82 opciones) con historial inmutable de envíos y el perfil de preferencias declaradas e inferidas.

Actividades:

1. Crear migración incremental `0008_seed_questionnaire_v1.js`: `UNIQUE (version_cuestionario, codigo)` en `preguntas_cuestionario`, `UNIQUE (pregunta_id, valor)` en `opciones_cuestionario`, columnas `pregunta_snapshot` y `opcion_snapshot` en `respuestas_cuestionario` y precarga idempotente de las 11 preguntas y 82 opciones v1.
2. Implementar `GET /api/v1/questionnaire` (autenticado, versión vigente y preguntas activas ordenadas).
3. Implementar `POST /api/v1/profile/onboarding/skip` (idempotente; `pending` → `skipped`, `completed` permanece `completed` sin degradarse).
4. Implementar `PUT /api/v1/questionnaire/responses` (transacción bloqueando `perfiles_estilo FOR UPDATE`, `envios_cuestionario` + `respuestas_cuestionario` con snapshots inmutables + derivación determinista de las 9 claves administradas de `preferencias_declaradas` sin sobrescribir envíos anteriores, claves ajenas ni `preferencias_inferidas`).
5. Implementar `GET /api/v1/questionnaire/responses` (`currentSubmission` + `history` con envíos anteriores cuando `?includeHistory=true`).
6. Implementar `GET /api/v1/profile` y `PUT /api/v1/profile` (validación estricta de catálogos, incremento de `version_perfil`, rechazo de `inferredPreferences` y preservación intacta de `preferencias_inferidas`).
7. Implementar suite automatizada `backend/tests/profile.questionnaire.test.js` (perfil, cuestionario, historial con snapshots, onboarding, transacciones, concurrencia y aislamiento).

Criterios de aceptación:

- El cuestionario v1 (11 preguntas y 82 opciones) está precargado de forma idempotente y puede omitirse o completarse varias veces conservando envíos previos e identificando un único envío vigente.
- `PUT /api/v1/profile` y `PUT /api/v1/questionnaire/responses` nunca sobrescriben `preferencias_inferidas`.

### Etapa 5. Armario digital e imágenes privadas (`M3` + `shared/storage`)

**Objetivo:** administrar las 7 categorías fijas, subcategorías personalizadas, carga segura de fotografías e inventario de prendas (modo manual).

Actividades:

1. Implementar `GET /api/v1/categories` y `GET /api/v1/categories/:categoryId/subcategories` *(sin precargar subcategorías predeterminadas mientras no exista catálogo aprobado)*.
2. Implementar **CRUD completo de subcategorías personalizadas**: `POST /api/v1/subcategories`, `PUT /api/v1/subcategories/:id` y `DELETE /api/v1/subcategories/:id` (desactivación lógica siempre con `activa = FALSE`; `403` sobre predeterminadas, `404` sobre ajenas, `409 SUBCATEGORY_ALREADY_EXISTS` ante colisión con predeterminadas o propias).
3. Implementar `shared/storage`: `multer.memoryStorage()`, validación por *magic bytes* + `sharp` (`image/jpeg`, `image/png`, `image/webp`; rechazo estricto de `SVG` y corruptos con `415`), límite **5 MB** (`413`), redimensionado proporcional máximo **1600 px** conservando formato original, **eliminación de metadatos EXIF/GPS**, almacenamiento privado local con `storage_key` UUID y *rate limiting* por usuaria + IP en subidas.
4. Implementar `POST /api/v1/uploads/garments` (registro en `archivos_subidos` con `estado = 'temporary'` y expiración, con limpieza inmediata del archivo si falla PostgreSQL), `GET /api/v1/uploads/garments/:uploadId/image` y servicio `cleanupExpiredUploads()` + script manual `npm run cleanup:uploads` (sin cron ni timers embebidos en el servidor).
5. Implementar `POST /api/v1/garments` (asociando `uploadId` en transacción con `409 UPLOAD_NOT_AVAILABLE`), `GET /api/v1/garments` (paginado y filtrado), `GET /api/v1/garments/:id`, `GET /api/v1/garments/:id/image` (cabeceras privadas incluyendo `Content-Disposition: inline`, conservando imágenes de prendas eliminadas lógicamente), `PUT /api/v1/garments/:id` (solo atributos, sin `uploadId`), `PATCH /api/v1/garments/:id/status` (`{ data: ... }`) y `DELETE /api/v1/garments/:id` (eliminación lógica).
6. Implementar suite automatizada `backend/tests/wardrobe.storage.test.js` (categorías, subcategorías, procesamiento de imágenes/EXIF, prendas, aislamiento, fallos parciales, concurrencia, limpieza y rate limiting).

Criterios de aceptación:

- Categorías principales fijas; usuarios solo crean/editan/desactivan subcategorías personalizadas.
- Fotos > 5 MB (`413`), SVG/corruptos (`415`) y acceso a imágenes de otras cuentas (`404`) quedan bloqueados; metadatos EXIF/GPS son eliminados y dimensiones limitadas a 1600 px.
- Las prendas eliminadas lógicamente salen del armario activo sin perder trazabilidad ni su imagen histórica para su propietaria.

### Etapa 6. Frontend e integración de pantallas disponibles (Etapas 3–5)

**Objetivo:** construir la base visual siguiendo `ClawSET AI Stylist Dashboard` (`04_diseño_pantallas.md`) y conectar **exclusivamente** las pantallas cuyo backend ya está operativo en Etapas 3–5.

Actividades:

1. Implementar los estilos base (Design System) y la navegación principal en español, manteniendo coherencia escritorio/móvil.
2. Conectar pantallas de **Acceso** (*Bienvenida*, *Crear Cuenta*, *Iniciar Sesión* — **sin recuperación de contraseña**).
3. Conectar pantallas de **Onboarding** con opción explícita de **Omitir por ahora**.
4. Conectar **Dashboard base** y **Dashboard Sin Prendas** *(habilitando únicamente los accesos y resúmenes de módulos operativos en Etapas 3–5; los accesos a Estilista, Outfits y Avatar se habilitan progresivamente en las Etapas 7, 9 y 11 para no presentar funcionalidades futuras como operativas)*.
5. Conectar **Mi Perfil, Mi Estilo, Editar Preferencias, Cuestionario de Estilo** (con historial y preferencias declaradas/inferidas separadas) y modal de **desactivación lógica de cuenta**.
6. Conectar **Mi Armario** (*Vista*, *Vacío*, *Agregar/Confirmar Prenda* en modo manual con validación cliente de 5 MB y formatos JPEG/PNG/WebP, *Detalle de Prenda* con edición/disponibilidad/eliminación lógica y modal de subcategorías personalizadas).
7. Implementar estados de carga, validación, confirmación y error, y envío automático de `credentials: 'include'` + `X-CSRF-Token`.

Criterios de aceptación:

- Ningún botón o enlace de las pantallas integradas simula operaciones sin backend real.
- Todo el flujo Acceso → Onboarding (completar u omitir) → Perfil → Armario funciona de extremo a extremo en escritorio y móvil.

### Etapa 7. Primera versión del estilista (`M4` + `M5/rules` + persistencia base `M6`)

**Objetivo:** generar outfits estructuralmente válidos con reglas controladas usando prendas propias del armario y consultarlos.

Actividades:

1. Implementar `POST /api/v1/stylist/requests` (`includeExternalSuggestions: false`), `GET /api/v1/stylist/requests` y `GET /api/v1/stylist/requests/:id`.
2. Implementar en `M5/rules`: restricciones obligatorias (propiedad, disponibilidad, exclusiones de solicitud) y **validez estructural mínima** mediante `rol_outfit`.
3. Implementar generación inicial con reglas controladas usando prendas disponibles del armario (respondiendo `422 INSUFFICIENT_WARDROBE` si faltan roles mínimos).
4. Persistir atómicamente los outfits generados en `outfits` (versión 1) y `outfit_elementos` mediante `M6`.
5. Implementar **lectura básica del outfit generado (`GET /api/v1/outfits/:id`)**.
6. Integrar en el frontend las pantallas de **Estilista Inteligente** (*Solicitar Outfit* con estado de armario insuficiente y aviso si omitió el cuestionario, *Resultados* y *Detalle básico*).

Criterios de aceptación:

- Solo se generan combinaciones estructuralmente válidas con prendas `available` de la usuaria.
- Los outfits generados quedan registrados en PostgreSQL y se consultan correctamente desde el frontend.

### Etapa 8A. Motor de inteligencia — Visión artificial y análisis de prendas (`M5/vision` + `M3`)

**Objetivo:** incorporar el análisis visual asistido de fotografías de prendas mediante Google Gemini API (`generateContent` vía `fetch` nativo) con confirmación obligatoria de la usuaria.

Actividades:

1. Configurar `AI_VISION_PROVIDER` (`disabled` | `gemini`), `AI_VISION_PROVIDER_API_KEY`, `AI_VISION_MODEL` (`gemini-3.8-flash` por defecto) y `AI_VISION_TIMEOUT_MS` en `env.js` y `.env.example` con desactivación segura cuando no exista clave válida en desarrollo/pruebas.
2. Implementar el contrato común de proveedor, `geminiVision.provider.js` (REST `generateContent`, cabecera `x-goog-api-key`, `responseSchema` JSON estructurado, `AbortSignal.timeout`), `disabledVision.provider.js`, `visionResponseNormalizer.js` y `garmentVision.service.js` (caché y deduplicación concurrente *single-flight*).
3. Implementar `POST /api/v1/garments/analyze-image` en `M3` (autenticación, CSRF, *rate limiting* dedicado, validación de propiedad/vigencia de `uploadId`, caché en `archivos_subidos.atributos_ia_preliminares` y manejo de fallos `503 IMAGE_ANALYSIS_FAILED` con alternativa manual).
4. Verificar copia de `atributos_ia_preliminares` a `prendas.atributos_ia` al confirmar en `POST /api/v1/garments` preservando todas las correcciones manuales de la usuaria.
5. Integrar en `garment-form.html` y `garmentForm.page.js` el botón de análisis asistido con IA, visualización de sugerencias editables, aviso de estimación visual en material y recuperación fluida a modo manual conservando el `uploadId`.

Criterios de aceptación:

- Una fotografía temporal válida devuelve atributos normalizados a los catálogos oficiales (`confidence: null` si el proveedor no entrega probabilidades calibradas) con `requiresUserConfirmation: true`, sin crear prendas ni subcategorías automáticamente.
- El caché en `archivos_subidos.atributos_ia_preliminares` y el control de concurrencia evitan llamadas duplicadas al proveedor sobre un mismo `uploadId`.
- Si el proveedor está desactivado o falla (`503`), la usuaria puede completar y registrar la prenda manualmente sin perder su fotografía.

### Etapa 8B. Motor de inteligencia — Motor difuso, compatibilidad y explicaciones (`M5/fuzzy` + `M5/explanations`)

**Objetivo:** diseñar, calibrar e implementar el motor propio de lógica difusa (Mamdani) y generar explicaciones en español fieles exclusivamente a los criterios realmente evaluados, manteniendo intacto el contrato API vigente (`compatibilityScore` y `explanation`).

Para garantizar trazabilidad y rigor técnico, la etapa se divide en tres subetapas secuenciales:

- **Etapa 8B.1 — Diseño y calibración conceptual (solo investigación y documentación):**
  1. Revisar el fundamento teórico (armonía cromática, compatibilidad estilística, personalización, confort térmico y sistemas Mamdani) documentando qué respalda realmente cada fuente y las limitaciones de los datos actuales.
  2. Especificar en `docs/08_motor_inteligencia.md` las 5 dimensiones, funciones de pertenencia, matrices de compatibilidad, base de reglas difusas, pesos iniciales justificados, política explícita de datos ausentes (omisión y redistribución sin rellenar `0.5`), estrategia de evaluación de outfits completos y 20+ escenarios de calibración cualitativos.
- **Etapa 8B.2 — Experimentación y calibración en Python (`python/experiments/`):**
  1. Definir la fuente única de verdad de parámetros compartidos (`fuzzyConfig.v1.json`) para evitar divergencias entre Python y Node.js.
  2. Ejecutar scripts auxiliares en `python/experiments/` para visualizar funciones de pertenencia, correr los escenarios de referencia, comparar agregación y analizar sensibilidad de pesos/parámetros (sin desplegar un servidor Python en producción).
- **Etapa 8B.3 — Implementación en Node.js, integración y pruebas *(completada)*:**
  1. Implementado en Node.js (`M5/fuzzy/membershipFunctions.js`, `featureExtractors.js`, `fuzzyEngine.js`, `M5/recommendations/fuzzyOutfitRecommender.js` y `M5/explanations/explanationGenerator.js`) consumiendo directamente `fuzzyConfig.v1.json` (`1.1.0`) en el orden obligatorio: restricciones obligatorias → validez estructural → generación acotada de outfits completos (`GENERATION_LIMITS`) → motor difuso Mamdani (`algebraic_sum`) → selección diversificada ordenada por `compatibilityScore DESC` → explicaciones en español basadas exclusivamente en dimensiones evaluadas.
  2. Actualizada la persistencia de `puntuacion_compatibilidad` (preservando `NULL` real cuando no está disponible, nunca `0`) y `explicacion` en `M6` (`outfits.repository.js`), ordenando consultas de solicitud por `puntuacion_compatibilidad DESC NULLS LAST, id ASC`, sin nuevas migraciones, y corregido el mapeo interno en `M3` (`getInternalGarmentsByIdsForStylist` con `pattern`, `material`, `description` y `subcategoryId`).
  3. Integrada en el frontend la presentación de `compatibilityScore` (`Compatibilidad XX.X / 100` o `Compatibilidad no disponible` para `null`) y `explanation` en *Resultados* (`stylist.html`, `stylist.page.js`) y *Detalle de Outfit* (`outfit-detail.html`, `outfitDetail.page.js`), sin exponer trazas internas.
  4. Creados fixtures dorados de paridad Python/Node.js (`backend/tests/fixtures/fuzzy_parity_v1_1.json` vía `python/experiments/export_parity_fixtures.py`) y pruebas automatizadas unitarias, de paridad (`delta <= 0.01`, medido `0.00`), integración M4+M5+M6 y regresión completa de Etapas 1–8B.3.

Criterios de aceptación:

- La especificación técnica y matemática está documentada y justificada en `docs/08_motor_inteligencia.md` diferenciando evidencia, criterios profesionales e hipótesis pendientes de validación.
- El motor difuso produce resultados reproducibles y verificables con escenarios controlados, maneja datos ausentes sin inventar `0.5` ni provocar `NaN`, y nunca compensa reglas obligatorias.
- Las explicaciones reflejan únicamente los criterios realmente evaluados y respetan el contrato API vigente.

### Etapa 9. Historial, edición versionada y retroalimentación (`M6` + `M5/preferences` + `M2`) *(completada)*

**Objetivo:** habilitar la gestión completa del historial, favoritos, edición por versiones, valoraciones con motivos y personalización gradual e idempotente de `preferencias_inferidas` sin alterar `preferencias_declaradas` ni el motor difuso v1.1.

Actividades implementadas:

1. Corregido `findOutfitsWithElementsByRequestId` en `M6` para devolver únicamente versiones 1 en `GET /api/v1/stylist/requests/:id`, y endurecido `M2#updateInferredPreferencesInternal` con transacción `FOR UPDATE` compatible con cliente externo.
2. Implementado `GET /api/v1/outfits` (paginado, filtros `favorite`, `occasion`, `currentVersionOnly` con default `false`, `rootOutfitId`, y `versionsCount` sin N+1) y enriquecido `GET /api/v1/outfits/:id` con `currentRating`, `occasion`, `versionsCount` y advertencias de prendas propias eliminadas (`isDeleted`) o no disponibles.
3. Implementado `PATCH /api/v1/outfits/:id/favorite` (exclusivamente sobre la versión indicada, sin eliminar del historial ni desmarcar otras versiones).
4. Implementado **`PATCH /api/v1/outfits/:id/elements`** (`replace`, `add`, `remove`, `reorder`, cambio opcional de nombre) derivando `rol` desde `categorias_prenda.rol_outfit`, exigiendo todas las prendas propias resultantes activas y `available` (`422 GARMENT_UNAVAILABLE`), bloqueando raíz `FOR UPDATE` y prendas `FOR SHARE` en orden determinista, y creando atómicamente una **nueva versión** (`MAX(numero_version) + 1`, `es_version_vigente = TRUE`, `explicacion = NULL`, `puntuacion_compatibilidad = NULL`, `es_favorito` heredado) sin modificar versiones anteriores ni `preferencias_inferidas`.
5. Implementado `GET /api/v1/rating-reasons`, `GET /api/v1/outfits/:id/ratings` y `PUT /api/v1/outfits/:id/ratings` (`score` `1..5` y `liked` independientes, `comment <= 500`, `outfitElementId` exclusivo para `dislike_item`) junto con `M5/preferences/` (recalculación determinista e idempotente sobre últimas 100 valoraciones, prior `k = 6`, `[0.10, 0.90]`, sin modificar `preferencias_declaradas` ni `fuzzyConfig.v1.json`).
6. Integradas en el frontend todas las pantallas de **Mis Outfits** (`outfits.html`, `outfit-edit.html`, `ratingModal.js`, `outfit-detail.html` con cadena de versiones y calificación, acciones rápidas en `stylist.page.js`, acceso en navegación/`dashboard.html` y renderizado estructurado de `inferredPreferences` en `profile.page.js`).

Criterios de aceptación:

- Editar un outfit crea una nueva versión y conserva intacta la versión anterior en el historial.
- Quitar de favoritos conserva el outfit en el historial.
- Las valoraciones negativas consideran motivos y `outfitElementId` sin castigar automáticamente todo el outfit, y nunca sobrescriben `preferencias_declaradas`.

### Etapa 10. Productos externos (`M4` + `M6` + `shared/storage` + `shared/security` + Frontend) *(completada: Fases 10.1 a 10.6)*

**Objetivo:** complementar outfits con sugerencias de productos externos claramente diferenciados y conservados mediante snapshots, sin utilizar scraping, sin modificar el motor difuso v1.1 y con proveedor `disabled` por defecto (`local_catalog` como primer adaptador curado).

Subetapas implementadas:

- **Fase 10.1 — Seguridad SSRF y configuración de proveedores *(completada)*:**
  - Implementado `backend/src/shared/security/ssrfGuard.js` (solo `https://` puerto 443, bloqueo de rangos IPv4/IPv6 privados/loopback/metadata/especiales e IPv4-mapped IPv6, `dns.promises.lookup({ all: true })`, DNS pinning anti-rebinding en `https.request` con SNI preservado y `agent: false`, redirecciones manuales máx. 2 con detección de ciclos, timeout estricto + `AbortSignal` y descarga en streaming acotada a `<= 5 MB` sin dependencias externas nuevas).
  - Extendidos `backend/src/config/env.js` y `backend/.env.example` con `EXTERNAL_PRODUCTS_PROVIDER=disabled`, `EXTERNAL_PRODUCTS_TIMEOUT_MS=5000`, `EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES=5242880`, `EXTERNAL_PRODUCTS_MAX_REDIRECTS=2`, `EXTERNAL_PRODUCTS_API_BASE_URL` y `EXTERNAL_PRODUCTS_API_KEY`.
  - Agregadas pruebas unitarias en `backend/tests/ssrf.security.test.js`.
- **Fase 10.2 — Contrato común, adaptadores y descargador seguro de snapshots *(completada)*:**
  - Completada auditoría IANA de `ssrfGuard.js` agregando los prefijos IPv6 especiales omitidos (`2001::/23` RFC 2928 y `3fff::/20` RFC 9637, además de `::ffff:0:0:0/96` y `5f00::/16`) y una prueba de integración HTTPS local efímera en Node.js 24 (handshake TLS real, SNI, `createPinnedLookup` y corte de stream) en `backend/tests/ssrf.security.test.js`.
  - Implementada estructura modular bajo `backend/src/modules/stylist/external/`: contrato común (`externalProductProvider.contract.js`) con rechazo estricto de datos personales, adaptador `disabled` (`disabledExternalProducts.provider.js`), adaptador `local_catalog` + catálogo curado de demostración de 18 ítems (`localCatalogExternalProducts.provider.js`, `localCatalog.data.js`, `isDemo: true`, `priceAtRecommendation: null`, `availability: 'unknown'`, sin marcas/tiendas/enlaces comerciales inventados ni llamadas de red), fábrica centralizada (`externalProducts.factory.js`) y servicio separado de descarga segura de snapshots (`externalImageSnapshot.service.js`, descarga solo con `imagePermission === true` + URL válida + SSRF + Sharp sin EXIF/SVG y fallback sin hotlinking).
  - Agregada batería completa de pruebas unitarias en `backend/tests/external.products.test.js` sin modificar M3, M4, M5, M6, Gemini, `clawset_dev` ni migraciones `0001`–`0008`.
- **Fase 10.3 — Persistencia de outfits mixtos e imágenes privadas en M6 *(completada)*:**
  - Integrada en M6 (`outfits.externalSnapshot.js`, `outfits.repository.js`, `outfits.service.js`, `outfits.mapper.js`, `outfits.controller.js`, `outfits.routes.js` y wiring en `routes/index.js`) la persistencia transaccional de `external_suggestion` (`prenda_id = NULL`, `datos_snapshot` normalizado e inmutable, `archivo_snapshot_id` opcional en `archivos_subidos` con `proposito = 'external_snapshot'` y `estado = 'attached'`, sin crear jamás filas en `prendas` y sin nuevas migraciones).
  - Descarga y procesamiento de snapshots ejecutados fuera de la transacción SQL con propiedad explícita de archivos recién creados (`newlyStoredSnapshotKeys`), deduplicación por `(provider, providerProductId, imageUrl)` solo con permiso explícito, reutilización de `archivo_snapshot_id` (relación 1:N) sin duplicar archivos físicos en versionado e inmutabilidad preservada de versiones anteriores.
  - Implementado `GET /api/v1/outfit-elements/:id/image` con `requireAuth`, aislamiento estricto por usuario (`404` ante recursos ajenos, inexistentes, propios o sin snapshot), cabeceras de seguridad (`Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Disposition: inline`) y cero exposición de `storageKey` o rutas físicas.
  - Agregada suite aislada en `backend/tests/outfits.external.test.js`.
- **Fase 10.4 — Integración de productos externos con M4 *(completada)*:**
  - Adaptado M5 de forma pura (`intelligence.service.js` exponiendo `evaluateMandatoryRules`, `fuzzyOutfitRecommender.js` con claves canónicas deterministas y modos `fill_missing` / `complementary`, y `explanationGenerator.js` indicando sugerencias externas sin alterar explicaciones propias ni modificar `fuzzyConfig.v1.json`, `fuzzyEngine.js` ni `M5/preferences`).
  - Creado `backend/src/modules/stylist/stylist.externalCoordinator.js` y conectado en `stylist.service.js`, `stylist.repository.js`, `routes/index.js` y `app.js` con persistencia fiel de `incluir_sugerencias_externas`, protección de prendas propias elegibles, límites (`<= 4` llamadas, `limit: 5`, máx. `3` candidatos/rol, `<= 300` evaluaciones), matriz completa de fallback (`provider_disabled`, `provider_unavailable`, `no_matches`, `applied`, `503 EXTERNAL_PROVIDER_UNAVAILABLE`, `422 INSUFFICIENT_WARDROBE`) y metadato hermano `data.externalSuggestions`, reutilizando M6 sin modificarlo.
  - Agregada suite completa en `backend/tests/stylist.external.test.js` y actualizada la aserción heredada de Etapa 7 en `backend/tests/stylist.outfits.test.js`.
- **Fase 10.5 — Frontend e integración visual *(completada)*:**
  - Creado el módulo compartido `frontend/assets/js/components/outfitElementView.js` (clasificación `wardrobe_garment` vs `external_suggestion`, validación estricta de rutas privadas `/api/v1/garments/:id/image` y `/api/v1/outfit-elements/:id/image` sin hotlinking, validación estricta de enlaces `https:` sin credenciales con `target="_blank" rel="noopener noreferrer"`, placeholders accesibles con fallback sin bucle infinito, badges diferenciados propios/externos/demostración, mapeo de los 5 estados de `externalSuggestions` y construcción pura de operaciones `PATCH` para edición mixta).
  - Integrado en `stylist.html`, `stylist.page.js` (checkbox «Incluir sugerencias externas» desmarcado por defecto, banner contextual y tarjeta diferenciada `503 EXTERNAL_PROVIDER_UNAVAILABLE`), `outfits.page.js`, `outfitDetail.page.js`, `outfitEdit.page.js` (reemplazo de sugerencia externa por prenda propia, retiro y reorden creando nueva versión inmutable), `ratingModal.js` (`dislike_item` con nombre real y etiqueta externa), `config.js` y `components.css`.
  - Agregadas pruebas unitarias y de DOM en `backend/tests/frontend.outfitElementView.test.js` y ampliado `backend/tests/frontend.serving.test.js`.
- **Fase 10.6 — Pruebas integrales, correcciones, regresión y documentación *(completada)*:**
  - Corregido el aislamiento de entorno en `stylist.outfits.test.js` y `outfits.stage9.test.js` (`EXTERNAL_PRODUCTS_PROVIDER=disabled`, `AI_VISION_PROVIDER=disabled`) para garantizar ejecución determinista independiente de `backend/.env`.
  - Completada la cobertura automatizada en PostgreSQL y seguridad: `remove` y `reorder` de `external_suggestion` con conservación de snapshots 1:N (`outfits.external.test.js`), calificación `PUT /ratings` con `dislike_item` sobre elemento externo sin contaminar `preferencias_inferidas` (`outfits.external.test.js`), búsqueda sin coincidencias reales en `local_catalog` (`external.products.test.js`) y comprobación de ausencia de proxies implícitos ante `HTTP_PROXY`/`HTTPS_PROXY`/`NODE_USE_ENV_PROXY=1` (`ssrf.security.test.js`).
  - Corregidos los 6 defectos visuales detectados en la verificación en Chrome (`#mobile-dock` 5 columnas en 390×844, preservación de nodos icono en `setButtonLoading`, alineación de botón favorito en tarjetas mixtas con `.card-top-row`, texto sin redundancia en disponibilidad desconocida, cabecera y scroll en `ratingModal.js` y etiqueta concisa en `<select>` móvil de `outfit-edit.html`), verificados en escritorio (`1280×900`) y móvil (`390×844`).
  - Ejecutada regresión completa determinista con `EXTERNAL_PRODUCTS_PROVIDER=disabled` y `EXTERNAL_PRODUCTS_PROVIDER=local_catalog` (Node.js y Python con paridad v1.1 intacta) y actualizada la documentación oficial (`04`, `06`, `09`, `10` y `README.md`).

Criterios de aceptación:

- Los productos externos se distinguen claramente de las prendas propias y nunca aparecen en el armario.
- Los snapshots permanecen intactos en el historial y en versiones previas aunque el producto deje de estar disponible.

### Etapa 11. Avatar y medidas corporales opcionales (`M7`) — COMPLETADA

**Objetivo:** implementar las funcionalidades opcionales de maniquí genérico, avatar paramétrico 2D personalizado, previsualización editorial 2D de outfits y medidas corporales privadas.

Actividades ejecutadas y validadas (Fases 11.0–11.3):

1. **Backend `M7` (`backend/src/modules/avatar/`, Fase 11.1):** implementados `GET/PUT/DELETE /api/v1/avatar` (`generic` | `custom` con catálogos cerrados y Zod `.strict()`) y `GET/PUT/DELETE /api/v1/profile/measurements` con actualización parcial atómica (`null` elimina campo individual, omitido y `{}` conservan valores), sobre las tablas existentes `avatares` y `medidas_corporales` sin nuevas migraciones.
2. **Frontend `M7` (`frontend/pages/avatar.html`, `avatar.service.js`, `avatarFigure.js`, `avatar.page.js`, `avatar.css`, Fase 11.2):** implementadas las cuatro secciones de **Mi Avatar** (*Vista y previsualización editorial 2D*, *Personalizar avatar*, *Maniquí genérico* y *Medidas corporales*) mediante SVG 2D puro con `document.createElementNS` (cero `innerHTML`, cero almacenamiento local, cero fotografías personales/IA/3D), accesos desde Dashboard y Mi Perfil y preservación estricta del dock móvil de 5 elementos.
3. **Validación integral y regresión (Fase 11.3):** verificados los flujos completos en navegador real (escritorio `1280×900` y móvil `390×844`), accesibilidad básica, seguridad/privacidad, regresión completa Node.js (`138/138` en modos `disabled` y `local_catalog`) y pruebas Python del motor difuso v1.1 (`11/11`), manteniendo intactos `M1`–`M6` y el motor difuso.

Criterios de aceptación (verificados):

- Toda la aplicación (`M1`–`M6`) funciona sin configurar avatar ni medidas; `M7` es opcional y desacoplado (`M7 -> M1, M3, M6`).
- La usuaria puede personalizar su avatar 2D, alternar o restablecer al maniquí genérico, previsualizar outfits propios y mixtos en 2D, y registrar, editar parcialmente o eliminar sus medidas corporales privadas.

### Etapa 12. Pruebas integrales y preparación de entrega

**Objetivo:** verificar el sistema completo de extremo a extremo antes de su entrega.

Actividades:

1. Ejecutar la suite completa de pruebas unitarias, de integración, de API y del motor de inteligencia.
2. Ejecutar pruebas de seguridad: aislamiento entre usuarios (`404` ante recursos ajenos), cuentas desactivadas, CSRF, CORS, rechazo de SVG y fotos > 5 MB, eliminación de EXIF, rate limiting y protección SSRF.
3. Probar todos los flujos completos en escritorio y móvil desde un entorno limpio inicializado solo con migraciones.
4. Verificar que no existan secretos en el repositorio y actualizar `README.md` con instrucciones completas de instalación y ejecución.

Criterios de aceptación:

- Todos los flujos principales funcionan de principio a fin desde un entorno limpio.
- Todas las pruebas automatizadas y de seguridad pasan sin defectos críticos conocidos.

---

## 7. Metodología de trabajo y reglas con Antigravity

- Trabajar por tareas pequeñas y verificables siguiendo estrictamente el orden de etapas de la Sección 6.
- Antes de cada tarea: revisar los documentos relevantes, inspeccionar los archivos existentes y explicar el alcance exacto.
- No avanzar automáticamente a la siguiente etapa sin revisión y aprobación de la usuaria.
- No introducir funcionalidades fuera del MVP (como recuperación de contraseña o creación manual de outfits), dependencias innecesarias, datos ficticios en flujos reales ni secretos en el repositorio.
- No modificar contratos ni documentos silenciosamente; ante cualquier contradicción nueva, detenerse y consultarlo primero.
- Trabajar en Git con rama `main` estable y ramas `feature/*` con commits descriptivos (`feat:`, `fix:`, `test:`, `docs:`).

## 8. Definición de tarea terminada

Una tarea se considera terminada únicamente cuando cumple el objetivo acordado, respeta el monolito modular sin dependencias circulares, incluye validaciones y pruebas ejecutadas, mantiene la seguridad y privacidad exigidas y cuenta con la revisión de la usuaria.

---

**Fin del Documento 10.**
