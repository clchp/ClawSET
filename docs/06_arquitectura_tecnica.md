# ClawSET — Documento de arquitectura técnica

**Archivo:** `docs/06_arquitectura_tecnica.md`  
**Versión:** 3.0  
**Arquitectura:** Aplicación web con monolito modular (Node.js + Express + PostgreSQL)  
**Estado:** Diseño técnico consolidado y validado

---

## 1. Objetivo

Definir la arquitectura técnica de ClawSET, la organización del proyecto, la comunicación HTTP, la integración con PostgreSQL, la gestión segura de archivos e imágenes privadas, los controles de seguridad y la estrategia de pruebas.

---

## 2. Arquitectura general

ClawSET utiliza una arquitectura cliente-servidor:

- **Frontend (HTML, CSS y JavaScript):** presenta la interfaz en **español** siguiendo `docs/04_diseño_pantallas.md` y el Design System de Stitch (`ClawSET AI Stylist Dashboard`), aplica validaciones de apoyo (como límite de 5 MB y formatos permitidos en fotos) y se comunica exclusivamente con el backend vía API REST (`/api/v1`) enviando cookies de sesión (`credentials: 'include'`) y cabeceras CSRF. Nunca accede a PostgreSQL ni contiene claves privadas.
- **Backend (Node.js + Express, monolito modular):** expone la API REST, valida entradas, gestiona sesiones en PostgreSQL (`express-session` + `connect-pg-simple`), aplica CSRF/CORS/rate limiting, ejecuta reglas de negocio, consulta PostgreSQL con consultas parametrizadas, coordina el motor de inteligencia y gestiona el almacenamiento privado de imágenes.
- **Base de datos (PostgreSQL 15+):** almacena las 19 entidades definidas en `docs/05_modelo_datos.md` con `TIMESTAMPTZ`, claves foráneas compuestas para aislamiento entre usuarios, restricciones `CHECK` e índices orientados a consultas reales.
- **Python (herramienta auxiliar):** se utiliza para experimentación con el motor difuso, análisis de resultados y scripts de prueba. No se despliega un servidor Python independiente en el MVP; Node.js coordina toda la aplicación.

---

## 3. Estilo arquitectónico y organización por capas

El backend se organiza como un **monolito modular** (sin microservicios iniciales), manteniendo un **grafo acíclico de dependencias** conforme a `docs/02_arquitectura_modular.md`.

Cada módulo separa sus responsabilidades en capas:

- **Routes (`*.routes.js`):** definición de rutas HTTP del módulo (montadas desde el agregador `src/routes/index.js`).
- **Controllers (`*.controller.js`):** lectura de parámetros/sesión, invocación de servicios y respuesta HTTP; sin SQL ni lógica de negocio compleja.
- **Services (`*.service.js`):** reglas de negocio, validaciones de dominio, transacciones y coordinación entre módulos permitidos.
- **Repositories (`*.repository.js`):** consultas SQL parametrizadas sobre PostgreSQL.
- **Middlewares (`src/middlewares/`):** autenticación y verificación de cuenta `active`, protección CSRF, validación de esquemas, *rate limiting*, carga de archivos (`multipart`) y manejo centralizado de errores.
- **Shared (`src/shared/`):** infraestructura transversal compartida (servicio privado de almacenamiento/imágenes, procesamiento y limpieza EXIF, errores de aplicación y utilidades comunes).
- **Config (`src/config/`):** variables de entorno validadas al arranque, pool de PostgreSQL, sesión (`connect-pg-simple`) y CORS.

---

## 4. Módulos técnicos del backend

Alineados 1:1 con `docs/02_arquitectura_modular.md` (sin dependencias circulares):

1. **`users` (M1):** registro, inicio/cierre de sesión, `GET/PATCH /users/me`, eliminación lógica de cuenta (`DELETE /users/me` con invalidación de sesiones), CSRF y protección de rutas privadas. *(Sin recuperación de contraseña en el MVP.)*
2. **`profile` (M2):** cuestionario omitible, historial de envíos (`envios_cuestionario`), perfil de estilo y gestión separada de `preferencias_declaradas` e `preferencias_inferidas`.
3. **`wardrobe` (M3):** siete categorías principales fijas con `rol_outfit`, subcategorías predeterminadas y CRUD de subcategorías personalizadas, gestión de archivos temporales (`archivos_subidos`), análisis visual opcional vía `intelligence/vision`, CRUD de prendas, disponibilidad y eliminación lógica.
4. **`stylist` (M4 — orquestador):** recepción de solicitudes (`includeExternalSuggestions` con valor predeterminado `false`), coordinación de generación y regeneración de recomendaciones, invocación de `intelligence`, consulta de productos externos (Etapa 10) y delegación de persistencia a `outfits`.
5. **`intelligence` (M5 — componente desacoplado):** recibe DTOs estructurados y devuelve resultados sin depender de `stylist`. Subcomponentes internos: `vision/`, `rules/` (restricciones obligatorias y validez estructural), `fuzzy/` (motor Mamdani v1.1 con `algebraic_sum` consumiendo directamente `fuzzyConfig.v1.json` como fuente única de parámetros compartida con Python), `recommendations/` (generación acotada de outfits completos y selección diversificada), `explanations/` (explicaciones en español fieles a las dimensiones evaluadas, sin exponer trazas internas), `preferences/` y `providers/`.
6. **`outfits` (M6):** persistencia e historial permanente (`GET /api/v1/outfits` con `currentVersionOnly=false` por defecto, `versionsCount` sin N+1 y `GET /api/v1/outfits/:id` con `currentRating` y `occasion`), favoritos por versión (`PATCH /api/v1/outfits/:id/favorite`, sin borrado histórico), **edición versionada atómica** (`PATCH /api/v1/outfits/:id/elements` con bloqueo `FOR UPDATE` sobre la raíz y `FOR SHARE` ordenado sobre prendas, exigiendo todas las prendas activas/disponibles y creando nuevas versiones sin sobrescribir las anteriores), snapshots de productos externos (Etapa 10) y valoraciones con motivos (`GET /api/v1/rating-reasons`, `GET/PUT /api/v1/outfits/:id/ratings`) acopladas transaccionalmente al recálculo determinista e idempotente de `preferencias_inferidas` vía `M5/preferences` y `M2` (`FOR UPDATE` en `perfiles_estilo`). *(La creación manual de outfits desde cero queda fuera del MVP; M6 nunca depende de M4.)*
7. **`avatar` (M7):** configuración opcional de maniquí genérico o avatar personalizado y medidas corporales opcionales.

---

## 5. Estructura oficial de carpetas (unificada con `10_plan_implementacion.md`)

```text
clawset/
│
├── docs/
│   ├── 01_Requisitos.md
│   ├── 02_arquitectura_modular.md
│   ├── 03_mapa_navegacion.md
│   ├── 04_diseño_pantallas.md
│   ├── 05_modelo_datos.md
│   ├── 06_arquitectura_tecnica.md
│   ├── 07_contratos_api.md
│   ├── 08_motor_inteligencia.md
│   ├── 09_flujos_tecnicos.md
│   └── 10_plan_implementacion.md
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
│   │   │   ├── security/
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
│   ├── package.json
│   └── .env.example
│
├── python/
│   ├── scripts/
│   ├── experiments/
│   ├── tests/
│   └── requirements.txt
│
├── .gitignore
└── README.md
```

---

## 6. Resumen de endpoints de la API REST (`/api/v1`)

El contrato completo (cuerpos, respuestas, códigos y validaciones) reside en `docs/07_contratos_api.md`. Resumen alineado:

### 6.1. Salud, autenticación y cuenta

| Método | Endpoint | Función |
|---|---|---|
| `GET` | `/api/v1/health` | Comprobar servidor y conexión a PostgreSQL |
| `GET` | `/api/v1/auth/csrf-token` | Emitir token CSRF |
| `POST` | `/api/v1/auth/register` | Registrar usuario y crear perfil inicial |
| `POST` | `/api/v1/auth/login` | Iniciar sesión (cookie segura + regeneración `sid`) |
| `POST` | `/api/v1/auth/logout` | Cerrar sesión e invalidar registro en `sesiones` |
| `GET` | `/api/v1/users/me` | Consultar usuario autenticado y estado de onboarding |
| `PATCH` | `/api/v1/users/me` | Actualizar datos básicos de cuenta |
| `DELETE` | `/api/v1/users/me` | Desactivar cuenta (eliminación lógica) |

### 6.2. Perfil y cuestionario

| Método | Endpoint | Función |
|---|---|---|
| `GET` | `/api/v1/profile` | Consultar perfil (preferencias declaradas e inferidas) |
| `PUT` | `/api/v1/profile` | Actualizar preferencias declaradas |
| `POST` | `/api/v1/profile/onboarding/skip` | Omitir cuestionario durante el onboarding |
| `GET` | `/api/v1/questionnaire` | Consultar cuestionario activo (autenticado) |
| `GET` | `/api/v1/questionnaire/responses` | Consultar envío vigente e historial opcional |
| `PUT` | `/api/v1/questionnaire/responses` | Registrar nuevo envío y actualizar perfil |

### 6.3. Categorías fijas y subcategorías

| Método | Endpoint | Función |
|---|---|---|
| `GET` | `/api/v1/categories` | Consultar las 7 categorías principales fijas con `rol_outfit` |
| `GET` | `/api/v1/categories/:categoryId/subcategories` | Consultar subcategorías predeterminadas y propias |
| `POST` | `/api/v1/subcategories` | Crear subcategoría personalizada |
| `PUT` | `/api/v1/subcategories/:id` | Editar subcategoría personalizada propia |
| `DELETE` | `/api/v1/subcategories/:id` | Desactivar/eliminar subcategoría personalizada propia |

### 6.4. Armario e imágenes privadas

| Método | Endpoint | Función |
|---|---|---|
| `POST` | `/api/v1/uploads/garments` | Subir y sanear fotografía temporal (máx. 5 MB, sin EXIF, sin SVG) |
| `GET` | `/api/v1/uploads/garments/:uploadId/image` | Servir imagen temporal privada del usuario |
| `POST` | `/api/v1/garments/analyze-image` | Analizar fotografía temporal mediante visión IA (Etapa 8A) |
| `GET` | `/api/v1/garments` | Consultar prendas paginadas y filtradas |
| `POST` | `/api/v1/garments` | Registrar prenda y asociar archivo temporal |
| `GET` | `/api/v1/garments/:id` | Consultar detalle de prenda |
| `GET` | `/api/v1/garments/:id/image` | Servir imagen privada de prenda |
| `PUT` | `/api/v1/garments/:id` | Editar atributos de prenda |
| `PATCH` | `/api/v1/garments/:id/status` | Cambiar disponibilidad (`available` / `unavailable`) |
| `DELETE` | `/api/v1/garments/:id` | Eliminar lógicamente una prenda |

### 6.5. Estilista, outfits, snapshots y valoraciones

| Método | Endpoint | Función |
|---|---|---|
| `POST` | `/api/v1/stylist/requests` | Crear solicitud de outfit (`includeExternalSuggestions` default `false`) |
| `GET` | `/api/v1/stylist/requests` | Consultar historial de solicitudes |
| `GET` | `/api/v1/stylist/requests/:id` | Consultar solicitud y outfits asociados |
| `GET` | `/api/v1/outfits` | Consultar historial de outfits y versiones |
| `GET` | `/api/v1/outfits/:id` | Consultar detalle de outfit, versión y valoración actual |
| `GET` | `/api/v1/outfit-elements/:id/image` | Servir imagen snapshot privada de elemento externo (Etapa 10) |
| `PATCH` | `/api/v1/outfits/:id/favorite` | Marcar o quitar favorito sin eliminar del historial |
| `PATCH` | `/api/v1/outfits/:id/elements` | Editar elementos creando una nueva versión del outfit |
| `GET` | `/api/v1/rating-reasons` | Consultar catálogo de motivos de valoración |
| `GET` | `/api/v1/outfits/:id/ratings` | Consultar valoración vigente del outfit |
| `PUT` | `/api/v1/outfits/:id/ratings` | Registrar o actualizar valoración y motivos |

### 6.6. Avatar y medidas corporales (Etapa 11)

| Método | Endpoint | Función |
|---|---|---|
| `GET` | `/api/v1/avatar` | Consultar configuración de avatar |
| `PUT` | `/api/v1/avatar` | Crear o actualizar avatar (`generic` / `custom`) |
| `DELETE` | `/api/v1/avatar` | Restablecer a maniquí genérico |
| `GET` | `/api/v1/profile/measurements` | Consultar medidas opcionales |
| `PUT` | `/api/v1/profile/measurements` | Guardar o actualizar medidas opcionales |
| `DELETE` | `/api/v1/profile/measurements` | Eliminar medidas corporales |

---

## 7. Gestión de fotografías, archivos temporales e imágenes privadas

Las imágenes nunca se guardan como binarios en PostgreSQL; se almacenan en un servicio privado de almacenamiento (carpeta privada fuera del directorio estático público en desarrollo; bucket privado en producción) mientras PostgreSQL conserva metadatos y ciclo de vida en `archivos_subidos`.

### 7.1. Validación, compresión y eliminación de metadatos EXIF

1. **Validación en frontend y backend:** el frontend valida previamente formato y tamaño máximo (**5 MB**), pero el backend aplica siempre validación obligatoria de tamaño (`<= 5242880` bytes) y verificación de tipo real por *magic bytes* (no solo extensión ni `Content-Type` declarado).
2. **Formatos permitidos:** exclusivamente **`image/jpeg`**, **`image/png`** e **`image/webp`**. **`image/svg+xml` queda estrictamente rechazado (`415`)** para prevenir XSS almacenado.
3. **Procesamiento obligatorio:** antes de persistir el archivo, el backend valida la firma binaria (*magic bytes*) y decodifica la imagen con `sharp` (protegiendo contra *pixel flood* mediante `limitInputPixels`), redimensiona proporcionalmente a un máximo de **1600 px** en el lado mayor, re-codifica conservando el formato original validado (`jpeg`/`png`/`webp`) y **elimina todos los metadatos EXIF** (coordenadas GPS, fecha de captura, modelo de dispositivo).
4. **Claves internas opacas:** el archivo se guarda con un identificador aleatorio (UUID) como `storage_key`; nunca se usa el nombre original del cliente ni se expone la ruta física del sistema de archivos en la API.

### 7.2. Ciclo de vida y limpieza de archivos temporales

- Cada carga en `POST /api/v1/uploads/garments` registra una fila en `archivos_subidos` con `estado = 'temporary'`, `usuario_id` y `fecha_expiracion` (por ejemplo, +60 minutos).
- Al confirmar la prenda (`POST /api/v1/garments`), dentro de la misma transacción el backend realiza una transición atómica y condicional (`UPDATE archivos_subidos SET estado = 'attached', entidad_tipo = 'garment', entidad_id = $3, fecha_expiracion = NULL WHERE id = $1 AND usuario_id = $2 AND estado = 'temporary' AND fecha_expiracion > NOW()`) comprobando `rowCount === 1` para evitar condiciones de carrera con la limpieza y garantizar asociación única (`prendas.archivo_id` es `UNIQUE`). Si `uploadId` no existe o es de otra cuenta devuelve `404 RESOURCE_NOT_FOUND`; si pertenece al usuario pero ya está asociado, vencido o eliminado devuelve `409 UPLOAD_NOT_AVAILABLE`.
- La limpieza de temporales expirados se expone mediante el servicio reutilizable `cleanupExpiredUploads()` y el script manual **`npm run cleanup:uploads`** (sin intervalos automáticos ni cron embebidos en el servidor durante la Etapa 5): reclama atómicamente los registros vencidos mediante `UPDATE archivos_subidos SET estado = 'expired' WHERE estado = 'temporary' AND fecha_expiracion <= NOW() RETURNING id, storage_key;` antes de borrar los objetos físicos del almacenamiento privado (tratando `ENOENT` como ya eliminado), y marca `'deleted'` únicamente tras confirmar el borrado físico (conservando `'expired'` ante fallos de I/O para reintentos seguros).

### 7.3. Entrega segura de imágenes privadas

Los endpoints `GET /api/v1/garments/:id/image`, `GET /api/v1/outfit-elements/:id/image` y `GET /api/v1/uploads/garments/:uploadId/image`:

- Exigen sesión activa y cuenta en estado `active`.
- Comprueban pertenencia al `userId` de sesión; ante recurso inexistente o ajeno devuelven **`404 RESOURCE_NOT_FOUND`**.
- Entregan el contenido binario mediante streaming controlado con cabeceras obligatorias:
  - `Content-Type`: MIME real validado (`image/jpeg`, `image/png` o `image/webp`).
  - `X-Content-Type-Options: nosniff`.
  - `Cache-Control: private, no-store`.
  - `Content-Disposition: inline`.

---

## 8. Seguridad detallada

### 8.1. Sesiones en PostgreSQL y configuración de cookies por entorno

Se utiliza `express-session` respaldado por **`connect-pg-simple`** sobre la tabla `sesiones` de PostgreSQL (`tableName: 'sesiones'`, **`createTableIfMissing: false`**, ya que la tabla se gestiona por migraciones en la Etapa 2; nunca usar `MemoryStore` en producción). El objeto `sess` almacena `userId` (como cadena de texto) y el estado CSRF de la sesión, respaldado por el índice funcional `idx_sesiones_user_id` sobre `(sess->>'userId')`.

- **Regeneración de sesión:** `req.session.regenerate()` es obligatorio tras `POST /api/v1/auth/login` y `POST /api/v1/auth/register` para prevenir *Session Fixation*. Como la regeneración invalida el token CSRF vinculado a la sesión previa, el frontend debe obtener un nuevo token CSRF mediante `GET /api/v1/auth/csrf-token` antes de enviar operaciones protegidas posteriores.
- **Cuentas desactivadas:** en cada solicitud autenticada, el middleware de autenticación consulta el estado actual de la cuenta en PostgreSQL (`SELECT estado FROM usuarios WHERE id = $1`, sin confiar únicamente en un valor guardado en `req.session`). Si la cuenta no está `active` (`deactivated` o `blocked`), invalida la sesión y responde `401 UNAUTHENTICATED`. Al desactivar una cuenta (`DELETE /api/v1/users/me`), se destruyen todas sus sesiones activas mediante `DELETE FROM sesiones WHERE (sess->>'userId') = $1`. Asimismo, el índice único sobre `LOWER(correo)` incluye cuentas desactivadas, impidiendo registrar una nueva cuenta con un correo previamente desactivado mientras esa restricción siga vigente.
- **Diferenciación estricta entre desarrollo y producción:**

| Parámetro | Desarrollo local (`NODE_ENV=development`) | Producción (`NODE_ENV=production`) |
|---|---|---|
| `HttpOnly` | `true` | `true` |
| `Secure` | `false` *(solo permitido en `localhost` HTTP)* | **`true` (HTTPS obligatorio; nunca usar la configuración de desarrollo en producción)** |
| `SameSite` | `'lax'` | `'lax'` (mismo sitio) o `'none'` con `Secure: true` si frontend y API usan sitios distintos |
| `trust proxy` | No requerido en local | Configurado según el proxy inverso (`app.set('trust proxy', 1)`) |
| `SESSION_SECRET` | Secreto local en `.env` | Secreto criptográfico robusto y exclusivo del entorno |

### 8.2. Política CORS

- Se configura una **lista blanca explícita de orígenes** mediante `CORS_ORIGIN` (sin comodines `*` cuando `credentials: true`).
- Se habilita `credentials: true` para permitir el envío de cookies de sesión desde el frontend autorizado.
- Se restringen explícitamente métodos (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`) y cabeceras permitidas (`Content-Type`, `X-CSRF-Token`).

### 8.3. Protección CSRF

- Se aplica el patrón **Synchronizer Token** ligado a la sesión en PostgreSQL: toda operación que modifica estado (`POST`, `PUT`, `PATCH`, `DELETE`) valida el token CSRF enviado en la cabecera `X-CSRF-Token`, emitido previamente por `GET /api/v1/auth/csrf-token`.
- Tras `POST /api/v1/auth/login` y `POST /api/v1/auth/register`, al ejecutarse `req.session.regenerate()`, el token CSRF de la sesión anterior queda invalidado; el frontend debe invocar nuevamente `GET /api/v1/auth/csrf-token` para obtener el token asociado a la nueva sesión antes de ejecutar futuras operaciones mutantes.
- Si falta el token o no coincide con la sesión vigente, el backend responde `403 CSRF_TOKEN_INVALID`.

### 8.4. Límites de solicitudes (*Rate Limiting*)

Se aplican limitadores diferenciados por tipo de operación, respondiendo `429 RATE_LIMIT_EXCEEDED`:

- **Autenticación (`/auth/login`, `/auth/register`):** límite estricto por IP y correo para mitigar fuerza bruta y relleno de credenciales.
- **Carga de archivos (`/uploads/garments`):** límite por usuario e IP para evitar abuso de almacenamiento y CPU de compresión.
- **Operaciones costosas de IA (`/garments/analyze-image`, `/stylist/requests`):** límite por usuario para controlar costos de proveedores externos y carga del motor.

### 8.5. Contraseñas, SQL y control de propiedad

- Contraseñas hasheadas con **Argon2id** o **bcrypt**; jamás registradas en logs ni devueltas en respuestas.
- Consultas SQL 100% parametrizadas.
- Política uniforme de acceso a recursos ajenos: `404 RESOURCE_NOT_FOUND` para recursos privados inexistentes o de otro usuario; `403 FORBIDDEN` solo para acciones prohibidas sobre recursos compartidos conocidos (como subcategorías predeterminadas).

### 8.6. Protección frente a SSRF (Etapas 10.1–10.2 — implementada en `shared/security/ssrfGuard.js`)

Implementada de forma reutilizable en `backend/src/shared/security/ssrfGuard.js` usando exclusivamente módulos nativos de Node.js (`node:dns`, `node:net`, `node:https`, sin dependencias externas adicionales) para proteger futuras consultas HTTP a proveedores externos y descargas de snapshots visuales permitidos:

- Permite exclusivamente protocolo `https://` y puerto estándar `443` (explícito o implícito), rechazando credenciales embebidas, `localhost`, sufijos locales/internos (`.local`, `.internal`, `.localhost`, `.home.arpa`, etc.) y nombres sin FQDN público.
- Resuelve el dominio con `dns.promises.lookup(hostname, { all: true, verbatim: true })` y valida **todas** las direcciones devueltas, bloqueando rangos IPv4 no públicos (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`), IPv6 no globales conforme al registro IANA Special-Purpose (`::/128`, `::1/128`, `::ffff:0:0:0/96`, `::/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/23` —incluyendo `2001::/32`, `2001:2::/48`, `2001:10::/28`, `2001:20::/28` y subrangos RFC 2928/9374—, `2001:db8::/32`, `2002::/16`, `3fff::/20` RFC 9637, `5f00::/16` RFC 9602, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, zonas `%...` y todo rango fuera de `2000::/3`) e **IPv4-mapped IPv6** (`::ffff:0:0/96`, normalizada y evaluada contra todos los rangos IPv4 bloqueados).
- **Defensa contra DNS rebinding:** fija la IP validada en la conexión `https.request` mediante `lookup: createPinnedLookup(pinnedAddress)` con `servername` (preservando SNI y verificación TLS del certificado contra el hostname original) y `agent: false`, evitando una segunda resolución DNS a nivel de socket. Validado adicionalmente con prueba de integración HTTPS local efímera en Node.js 24 (handshake TLS real, SNI y corte de stream).
- **Redirecciones manuales:** sin seguimiento automático; permite como máximo 2 saltos (`301`/`302`/`303`/`307`/`308`), revalidando URL + DNS + pinning en cada salto y rechazando ciclos de redirección.
- **Límites de descarga y errores seguros:** timeout estricto + `AbortSignal`, tope real de 5 MB (`5242880` bytes) verificado tanto por `Content-Length` como por conteo real en streaming con destrucción inmediata del socket/stream al exceder el límite, y mapeo `toSafeExternalAppError` sin exponer IPs internas, detalles DNS ni trazas.

### 8.7. Contrato de proveedores externos y descargador de snapshots (Etapa 10.2 — implementado en `modules/stylist/external/`)

Implementado de forma desacoplada bajo `backend/src/modules/stylist/external/` para preparar futuras recomendaciones con sugerencias externas sin modificar todavía la generación de outfits ni la persistencia de M6:

- **Contrato común (`externalProductProvider.contract.js`):** define `id`, `isEnabled()`, `getMetadata()` y `searchProducts(context, options)`. `validateSearchContext` acepta exclusivamente contexto genérico de estilismo (`outfitRole`, `compatibleColors`, `avoidColors`, `associatedStyles`, `occasion`, `seasons`, `material`, `pattern`, `limit` `1..20`) y **rechaza explícitamente** campos privados o personales de usuarias (`userId`, `email`, `profile`, `imageBuffer`, etc.). `normalizeExternalProduct` garantiza la estructura común y valida HTTPS/SSRF para URLs no nulas.
- **Inicialización centralizada (`externalProducts.factory.js`):** selecciona exclusivamente `disabled` (por defecto) o `local_catalog` a partir de `EXTERNAL_PRODUCTS_PROVIDER`, fallando de forma controlada en arranque ante proveedores no soportados y sin activar nunca `local_catalog` de forma automática.
- **Adaptador `disabled` (`disabledExternalProducts.provider.js`):** cero llamadas de red, cero productos falsos; devuelve resultado explícito desactivado (`ok: false`, `errorCode: EXTERNAL_PROVIDER_DISABLED`, `products: []`).
- **Adaptador `local_catalog` (`localCatalogExternalProducts.provider.js` + `localCatalog.data.js`):** catálogo local curado de demostración (18 productos, 3 por cada rol oficial) sin Internet ni scraping, filtrado y ordenamiento deterministas, deduplicación por `id`/`providerProductId`. **Limitaciones explícitas del catálogo de demostración:** todos los ítems llevan `isDemo: true`, etiquetas explícitas de demostración, `priceAtRecommendation: null`, `currency: null`, `availability: 'unknown'`, `originalUrl: null`, `imageUrl: null` e `imagePermission: false`; no representan marcas, tiendas, precios ni inventario comercial real.
- **Descargador seguro de imágenes snapshot (`externalImageSnapshot.service.js`):** reutiliza `ssrfGuard.safeFetchExternalResource`, `imageProcessor.js` y `storage.service.js`. Solo descarga cuando `product.imagePermission === true` y existe `imageUrl` HTTPS pública válida; rechaza SVG, extensiones/MIME falsos (validación por magic bytes + Sharp), tamaños > 5 MB y dimensiones excesivas, eliminando metadatos EXIF/GPS antes de guardar bajo UUID opaco. Ante cualquier fallo devuelve `{ stored: false, reason, snapshot: null, product }` sin romper la búsqueda ni recurrir a hotlinking.

### 8.8. Persistencia de outfits mixtos, versionado con snapshots y entrega privada en M6 (Etapa 10.3 — implementada en `modules/outfits/`)

Implementada sobre el esquema PostgreSQL existente (sin nuevas migraciones) en `backend/src/modules/outfits/` (`outfits.externalSnapshot.js`, `outfits.repository.js`, `outfits.service.js`, `outfits.mapper.js`, `outfits.controller.js`, `outfits.routes.js`):

- **Descarga fuera de transacción, deduplicación y persistencia transaccional:** `prepareOutfitsForPersistence` valida todos los elementos `external_suggestion` contra `normalizeExternalProduct` y descarga/procesa sus snapshots visuales permitidos **antes** de abrir la transacción SQL. La deduplicación en lote opera únicamente cuando `imagePermission === true` y `imageUrl` es válida, usando la tupla `(provider, providerProductId, imageUrl)` aislada por operación y usuario, sin cachear ausencias de imagen por falta de permiso ni cruzar proveedores. Dentro de la transacción, `insertExternalElementWithSnapshot` registra cada snapshot nuevo en `archivos_subidos` (`proposito = 'external_snapshot'`, transición atómica a `estado = 'attached'`, `entidad_tipo = 'outfit_element'`, `entidad_id = outfit_elementos.id`) y persiste el elemento en `outfit_elementos` con `prenda_id = NULL`, `datos_snapshot` inmutable (sin URL externa de imagen ni `storageKey`) y `archivo_snapshot_id` opcional.
- **Relación 1:N entre `archivos_subidos` y `outfit_elementos`:** para `proposito = 'external_snapshot'`, varios registros de `outfit_elementos` (entre versiones históricas o entre outfits de un mismo lote) pueden referenciar el mismo `archivo_snapshot_id`. `archivos_subidos.entidad_id` identifica únicamente el elemento creador/origen del archivo (cumpliendo `ck_archivos_subidos_asociado_entidad`) y **no** representa la lista completa de consumidores; la relación real de uso reside en `outfit_elementos.archivo_snapshot_id`. Cualquier futura rutina de eliminación o recolección de basura deberá comprobar previamente que no existan filas en `outfit_elementos` referenciando ese `archivo_snapshot_id` antes de eliminar el registro o el archivo físico (en esta fase no se implementa eliminación de snapshots históricos).
- **Rollback seguro con propiedad explícita de archivos nuevos:** `cleanupOrphanSnapshots` solo recibe y elimina claves creadas físicamente durante la operación actual por `fetchAndStoreProductSnapshot` (`newlyStoredSnapshotKeys`). Un `preloadedSnapshot` nunca se incorpora a `newlyStoredSnapshotKeys`, garantizando desde el origen que ningún `storageKey` preexistente en `archivos_subidos` ni ningún snapshot reutilizado por versiones históricas sea eliminado tras un rollback SQL (incluido ante conflictos `23505`).
- **Versionado inmutable:** al editar un outfit mixto (`PATCH /api/v1/outfits/:id/elements` o `replaceElementWithExternalProduct`), las versiones previas permanecen intactas; los elementos externos conservados reutilizan su `archivo_snapshot_id` sin duplicar archivos físicos, y los sustituidos gestionan su nuevo snapshot sin eliminar los de versiones anteriores (con un único camino de limpieza por error en `catch`).
- **Endpoint privado `GET /api/v1/outfit-elements/:id/image`:** exige `requireAuth`, valida identificador numérico, comprueba pertenencia estricta al usuario (`outfit_elementos` + `outfits` + `archivos_subidos` con `tipo_elemento = 'external_suggestion'`, `proposito = 'external_snapshot'` y `estado = 'attached'`), responde `404 RESOURCE_NOT_FOUND` ante recursos ajenos, inexistentes, propios o sin snapshot, y transmite el archivo desde almacenamiento privado con `Content-Type` validado, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` y `Content-Disposition: inline`, sin exponer `storageKey` ni rutas físicas.

### 8.9. Integración de productos externos con M4 y evaluación mixta (Etapa 10.4 — implementada en `modules/stylist/` y `modules/intelligence/`)

- **Orquestación en M4 (`stylist.service.js`, `stylist.externalCoordinator.js`, `stylist.repository.js` y `routes/index.js`):**
  - El proveedor se inyecta desde `routes/index.js` vía `createExternalProductsProvider(envConfig.externalProducts)` (`disabled` por defecto; nunca activa `local_catalog` automáticamente).
  - `solicitudes_outfit.incluir_sugerencias_externas` persiste siempre la intención solicitada por la usuaria (`TRUE`/`FALSE`), mientras que la respuesta inmediata de `POST /api/v1/stylist/requests` comunica el resultado efectivo mediante `data.externalSuggestions` (`status`: `not_requested` | `provider_disabled` | `provider_unavailable` | `no_matches` | `applied`, `consulted`, `provider`, `includedCount`, `notice`).
  - Con `includeExternalSuggestions: false`, el flujo realiza `0` consultas externas y conserva exactamente el comportamiento previo.
  - Con `includeExternalSuggestions: true`, M4 ejecuta primero `intelligenceService.evaluateMandatoryRules(...)`, rechaza con `422 INSUFFICIENT_WARDROBE` si no existe al menos 1 prenda propia elegible (prohibición absoluta de outfits 100 % externos), y luego consulta el proveedor de forma acotada (máx. `4` llamadas por solicitud, `limit: 5` por rol, máx. `3` candidatos externos por rol en M5, contexto estrictamente genérico sin datos personales y reintento relajado retirando solo filtros suaves sin tocar `outfitRole` ni `avoidColors`).
  - **Protección de prendas propias:** cuando el armario propio ya es suficiente, las sugerencias complementarias (`outerwear` o `accessory`) solo se habilitan para roles sin prenda propia elegible (`byRole[role].length === 0`, excluyendo `outerwear` en clima `hot`) y como máximo en `1` opción de outfit con `1` elemento externo.
- **Evaluación mixta pura en M5 (`fuzzyOutfitRecommender.js` y `explanationGenerator.js`):** mantiene `fuzzyConfig.v1.json`, `fuzzyEngine.js`, las reglas difusas y `M5/preferences` completamente intactos; utiliza claves canónicas deterministas (`g:<id>` vs `ext:<provider>:<providerProductId>`), exige `>= 1` prenda propia por outfit, respeta `MAX_FUZZY_EVALUATIONS = 300`, y añade una oración explícita en español solo cuando el outfit contiene sugerencias externas.

### 8.10. Integración frontend y verificación integral de productos externos (Etapas 10.5–10.6)

- **Componente compartido `frontend/assets/js/components/outfitElementView.js`:** centraliza la normalización de `wardrobe_garment` y `external_suggestion`, garantiza cero `innerHTML` (construcción DOM vía `el()`/`textContent`), valida estrictamente rutas relativas de imágenes privadas del mismo origen (`/api/v1/garments/:id/image` y `/api/v1/outfit-elements/:id/image`, rechazando cualquier URL externa o protocolo para evitar hotlinking), valida enlaces informativos externos mediante `new URL()` exigiendo `https:` sin credenciales (`target="_blank" rel="noopener noreferrer"`), renderiza placeholders accesibles con fallback anti-bucle ante `error` y expone `buildOutfitEditOperations` para editar outfits mixtos sin generar operaciones espurias sobre `garmentId === null`.
- **Cobertura de pantallas:** `stylist.html`/`stylist.page.js` (checkbox «Incluir sugerencias externas» desmarcado por defecto, banner contextual para los 5 estados de `externalSuggestions` y tarjeta diferenciada para `503 EXTERNAL_PROVIDER_UNAVAILABLE`), `outfits.page.js`, `outfitDetail.page.js`, `outfitEdit.page.js` (reemplazo por prenda propia, retiro y reorden versionado) y `ratingModal.js` (`dislike_item` con nombre real y etiqueta externa).
- **Seguridad SSRF sin proxy implícito:** verificado en `ssrf.security.test.js` que `ssrfGuard.js` (`agent: false`) ignora `HTTP_PROXY`, `HTTPS_PROXY` y `NODE_USE_ENV_PROXY=1` en Node.js 24, manteniendo la conexión directa a la IP pública validada y fijada.

---

## 9. Variables de entorno (`.env.example`)

```env
PORT=3000
NODE_ENV=development
CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:3000

DATABASE_URL=

SESSION_SECRET=
SESSION_TTL_HOURS=24

STORAGE_DRIVER=local
STORAGE_LOCAL_PATH=./private_storage
MAX_IMAGE_SIZE_BYTES=5242880
TEMP_UPLOAD_TTL_MINUTES=60

AI_VISION_PROVIDER=disabled
AI_VISION_PROVIDER_API_KEY=
AI_VISION_MODEL=gemini-3.8-flash
AI_VISION_TIMEOUT_MS=15000

EXTERNAL_PRODUCTS_PROVIDER=disabled
EXTERNAL_PRODUCTS_TIMEOUT_MS=5000
EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES=5242880
EXTERNAL_PRODUCTS_MAX_REDIRECTS=2
EXTERNAL_PRODUCTS_API_BASE_URL=
EXTERNAL_PRODUCTS_API_KEY=
```

`.env` nunca se sube a Git; todas las variables obligatorias se validan al iniciar `server.js`. Para productos externos (Etapa 10.1), el proveedor por defecto es `disabled` (valores actualmente admitidos: `disabled | local_catalog`; nunca se activa automáticamente) y cualquier `EXTERNAL_PRODUCTS_API_BASE_URL` configurada se valida al arranque con `validateExternalUrl` (HTTPS público en puerto 443 sin destinos internos). Para visión artificial (Etapa 8A), el proveedor por defecto es `disabled`; cuando `AI_VISION_PROVIDER=gemini`, la integración usa la API REST oficial de Gemini (`generateContent`) con `fetch` nativo y autenticación exclusiva mediante la cabecera `x-goog-api-key` (nunca en query string ni desde el frontend). Si falta la clave o contiene un marcador de ejemplo, en `development`/`test` el proveedor se desactiva automáticamente de forma segura y en `production` detiene el arranque. Las imágenes enviadas a Gemini ya han sido saneadas previamente por `sharp` (sin EXIF/GPS, máx. 1600 px); su retención o tratamiento por parte de Google depende de la modalidad de cuenta y términos vigentes de Google AI Studio / Gemini API (no se envía `store: false` sobre `generateContent` ni se promete retención cero si la modalidad no lo garantiza).

---

## 10. Manejo de errores y pruebas

- Todos los errores pasan por un middleware centralizado que devuelve el formato uniforme definido en `docs/07_contratos_api.md` sin exponer trazas, SQL ni credenciales.
- La estrategia de pruebas cubre pruebas unitarias (reglas de negocio, validez estructural, motor difuso), integración (PostgreSQL, transacciones, FKs compuestas), API (contratos, estados HTTP, CSRF), seguridad (aislamiento entre usuarios, cuentas desactivadas, rechazo de SVG/EXIF, rate limiting, SSRF) y escenarios controlados del motor de inteligencia.

---

## 11. Secuencia oficial de implementación

El orden oficial y detallado de desarrollo se rige exclusivamente por **`docs/10_plan_implementacion.md`** (única fuente de verdad para las etapas del proyecto, incluyendo la separación en Etapa 8A para visión artificial y Etapa 8B para motor difuso y explicaciones). No se mantiene una secuencia paralela en este documento para evitar contradicciones.

---

**Fin del Documento 06.**
