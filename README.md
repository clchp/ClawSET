# ClawSET

Aplicación web de estilismo personal inteligente desarrollada como monolito modular en **Node.js + Express**, **PostgreSQL** y frontend nativo en **HTML, CSS y JavaScript (ES Modules)**, sin bundlers ni frameworks pesados.

---

## Estructura del proyecto

```text
clawset/
├── docs/       # Especificaciones funcionales, arquitectura, contratos API y plan (01 al 10)
├── frontend/   # Interfaz web MPA responsive Editorial Lavender (HTML, CSS, ES Modules)
├── backend/    # API REST modular (Node.js + Express + PostgreSQL + migraciones + pruebas)
└── python/     # Experimentación, calibración y pruebas unitarias del motor difuso v1.1
```

---

## Módulos implementados (M1–M7)

- **M1 — Autenticación y cuenta (`users`):** registro atómico, inicio y cierre de sesión con cookies `HttpOnly`/`SameSite=Lax` y sesiones persistidas en PostgreSQL (`connect-pg-simple`), hash de contraseñas con **Argon2id**, protección CSRF (*synchronizer token*), edición de datos básicos y desactivación lógica con revocación de todas las sesiones activas. *(La recuperación de contraseña está fuera del alcance del MVP).*
- **M2 — Perfil y cuestionario de estilo (`profile`):** cuestionario v1 (11 preguntas / 82 opciones) con soporte para omitir durante el onboarding, historial inmutable de envíos, edición manual de preferencias declaradas y separación estricta entre preferencias declaradas e inferidas.
- **M3 — Armario digital e imágenes privadas (`wardrobe` + `shared/storage`):** 7 categorías fijas oficiales, subcategorías personalizadas, subida privada de imágenes JPEG/PNG/WebP (máx. 5 MB, rechazo de SVG y archivos corruptos, eliminación automática de metadatos EXIF/GPS, redimensionado máx. 1600 px), CRUD de prendas, filtros y borrado lógico. Incluye análisis visual asistido opcional mediante Gemini API (`AI_VISION_PROVIDER=gemini`), desactivado por defecto.
- **M4 / M5 — Estilista inteligente y motor de compatibilidad difusa (`stylist` + `intelligence`):** validación de reglas obligatorias y validez estructural (`rol_outfit`), generación de combinaciones con armario propio y evaluación mediante motor difuso **Mamdani v1.1** (`fuzzyConfig.v1.json`) con puntuación `0..100` (o `null` cuando no hay dimensiones evaluables) y explicación en español. Soporta sugerencias externas opcionales (`disabled` por defecto; `local_catalog` de demostración).
- **M6 — Historial, versiones, favoritos y valoraciones (`outfits`):** historial persistente de outfits, favoritos por versión, edición atómica que genera nuevas versiones inmutables (`V1 → V2 → ...`) preservando snapshots e historial previo, valoraciones `1..5` con motivos y actualización determinista e idempotente de preferencias inferidas sin sobrescribir las declaradas.
- **M7 — Avatar 2D y medidas corporales opcionales (`avatar`):** maniquí genérico neutro y avatar paramétrico 2D en SVG (catálogos cerrados), previsualización editorial 2D de outfits guardados (propios y mixtos) y registro privado de medidas corporales con actualización parcial y eliminación total.

### Principios y alcances del MVP

- **Proveedor externo predeterminado:** `EXTERNAL_PRODUCTS_PROVIDER=disabled`. Nunca realiza llamadas externas ni inventa productos cuando está desactivado.
- **Catálogo local de demostración:** `EXTERNAL_PRODUCTS_PROVIDER=local_catalog` provee únicamente elementos de demostración claramente etiquetados, sin tienda comercial, sin precios inventados y sin disponibilidad en vivo.
- **Sin scraping ni compras:** ClawSET no realiza *web scraping* ni integra flujos de pago o compra.
- **M7 completamente opcional:** toda la aplicación (`M1`–`M6`) funciona sin configurar avatar ni medidas corporales.
- **Previsualización 2D referencial:** la vista de outfits sobre el avatar o maniquí es una referencia editorial 2D; **no** constituye un probador virtual 3D ni una simulación física de telas.
- **Medidas corporales privadas:** se almacenan de forma aislada por usuaria, **no** influyen actualmente en el motor difuso `M5`, nunca se envían a Gemini ni a proveedores externos, nunca aparecen en `/users/me` o `/profile` y nunca se guardan en `localStorage` ni `sessionStorage`.

---

## Requisitos previos

- **Node.js 24+** y **npm** *(verificado en Node.js `v24.18.0`)*
- **PostgreSQL 15+** en ejecución *(verificado en PostgreSQL `19`)*
- **Python 3.11+** *(verificado en Python `3.13.5`; utiliza solo la biblioteca estándar, sin paquetes `pip` externos)*
- **Git**

> El frontend utiliza HTML, CSS y ES Modules nativos servidos directamente por Express; **no** requiere `npm install` ni compilación adicional.

---

## Instalación desde cero

### 1. Clonar o descargar el repositorio

```bash
git clone <URL_DEL_REPOSITORIO> clawset
cd clawset
```

### 2. Instalar dependencias del backend

```bash
cd backend
npm install
```

*(Para Python no es necesario instalar paquetes adicionales; `python/requirements.txt` documenta el uso exclusivo de la biblioteca estándar).*

### 3. Crear una base de datos PostgreSQL vacía

Conéctate a PostgreSQL con un usuario con permisos para crear bases de datos (por ejemplo `postgres`) y crea una base vacía para desarrollo local:

```sql
CREATE DATABASE clawset_dev;
```

Desde línea de comandos con `psql`:

```bash
psql -U postgres -c "CREATE DATABASE clawset_dev;"
```

### 4. Configurar las variables de entorno

Copia la plantilla `backend/.env.example` hacia `backend/.env`:

- **PowerShell (Windows):**

```powershell
Copy-Item backend/.env.example backend/.env
```

- **Bash (Linux/macOS):**

```bash
cp backend/.env.example backend/.env
```

Edita `backend/.env` y completa tus valores locales reales (`DATABASE_URL` y un `SESSION_SECRET` aleatorio de al menos 32 caracteres). **Nunca subas `backend/.env` a Git** (está excluido en `.gitignore`).

#### Referencia de variables de entorno (`backend/src/config/env.js`)

| Variable | Obligatoria | Valor por defecto / ejemplo | Descripción |
|---|---|---|---|
| `PORT` | Sí | `3000` | Puerto HTTP de Express (`1`–`65535`). |
| `NODE_ENV` | Sí | `development` | Entorno: `development`, `test` o `production`. |
| `DATABASE_URL` | Sí | `postgresql://USUARIO:CONTRASENA@localhost:5432/clawset_dev` | Cadena de conexión PostgreSQL. |
| `CORS_ORIGIN` | Sí | `http://localhost:3000,http://127.0.0.1:3000` | Lista blanca separada por comas de orígenes exactos (sin `*`; solo `https://` en `production`). |
| `SESSION_SECRET` | Sí | *(secreto ≥ 32 caracteres)* | Clave criptográfica para firmar cookies de sesión (en `production` rechaza marcadores de ejemplo). |
| `SESSION_TTL_HOURS` | No | `24` | Duración de sesión en horas (`1`–`720`). |
| `SESSION_COOKIE_NAME` | No | `clawset.sid` | Nombre de la cookie de sesión. |
| `TRUST_PROXY` | No | `false` (`1` en `production`) | Saltos de proxy inverso confiable (`false`, `0` o `1`–`10`). |
| `STORAGE_DRIVER` | No | `local` | Driver de almacenamiento privado (`local`). |
| `STORAGE_LOCAL_PATH` | No | `./private_storage` | Ruta local para imágenes privadas y temporales (resuelta respecto a `backend/`). |
| `MAX_IMAGE_SIZE_BYTES` | No | `5242880` | Tamaño máximo de imagen en bytes (`1`–`5242880`, máx. 5 MB). |
| `TEMP_UPLOAD_TTL_MINUTES` | No | `60` | Vigencia de archivos temporales antes de expirar (`1`–`1440`). |
| `AI_VISION_PROVIDER` | No | `disabled` | Proveedor de análisis visual de prendas: `disabled` o `gemini`. |
| `AI_VISION_PROVIDER_API_KEY` | Condicional | *(vacío)* | Clave de Google AI Studio. Si falta o es un marcador en `development`/`test`, visión queda desactivada de forma segura; es obligatoria en `production` si `AI_VISION_PROVIDER=gemini`. |
| `AI_VISION_MODEL` | No | `gemini-3.8-flash` | Identificador del modelo Gemini para análisis multimodal de imágenes. |
| `AI_VISION_TIMEOUT_MS` | No | `15000` | Timeout de solicitud a Gemini en ms (`3000`–`30000`). |
| `EXTERNAL_PRODUCTS_PROVIDER` | No | `disabled` | Proveedor de sugerencias externas: `disabled` (defecto) o `local_catalog` (demostración local). |
| `EXTERNAL_PRODUCTS_TIMEOUT_MS` | No | `5000` | Timeout de descargas externas seguras en ms (`1000`–`15000`). |
| `EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES` | No | `5242880` | Límite máximo de descarga de snapshots externos (máx. 5 MB). |
| `EXTERNAL_PRODUCTS_MAX_REDIRECTS` | No | `2` | Máximo de redirecciones HTTPS manuales permitidas (`0`–`2`). |
| `EXTERNAL_PRODUCTS_API_BASE_URL` | No | *(vacío)* | Reservado para futuros proveedores HTTP oficiales (exige HTTPS público en puerto 443). |
| `EXTERNAL_PRODUCTS_API_KEY` | No | *(vacío)* | Reservado para futuros proveedores HTTP oficiales. |

### 5. Ejecutar las migraciones oficiales (`0001`–`0008`)

Desde `backend/`:

```bash
npm run migrate:up
```

Esto crea las 19 tablas del modelo, restricciones de integridad, triggers `fecha_actualizacion` y precarga idempotentemente las 7 categorías fijas, los 7 motivos de valoración y el cuestionario de estilo v1.

*(Para revertir la última migración en desarrollo: `npm run migrate:down`.)*

---

## Ejecución y uso de la aplicación

### Iniciar el servidor

Desde `backend/`:

- **Modo desarrollo (recarga automática con `node --watch`):**

```bash
npm run dev
```

- **Modo estándar:**

```bash
npm start
```

Al arrancar, el servidor valida las variables de entorno obligatorias, verifica la conexión con PostgreSQL (`SELECT 1`) y sirve tanto la API REST (`/api/v1`) como toda la interfaz web desde el mismo origen.

### Abrir la aplicación

Abre en tu navegador:

- **Inicio / Bienvenida:** `http://localhost:3000`
- **Registro / Login:** `http://localhost:3000/pages/register.html` · `/pages/login.html`
- **Panel principal:** `http://localhost:3000/pages/dashboard.html`
- **Mi armario:** `http://localhost:3000/pages/wardrobe.html`
- **Estilista inteligente:** `http://localhost:3000/pages/stylist.html`
- **Mis outfits:** `http://localhost:3000/pages/outfits.html`
- **Mi perfil:** `http://localhost:3000/pages/profile.html`
- **Mi Avatar (opcional):** `http://localhost:3000/pages/avatar.html`

### Comprobación de salud de la API

```http
GET http://localhost:3000/api/v1/health
```

- **`200 OK`**: servidor y PostgreSQL conectados (`{ "data": { "status": "ok", "database": "connected", "timestamp": "..." } }`).
- **`503 Service Unavailable`**: PostgreSQL no disponible (`SERVICE_UNAVAILABLE`).

### Detener la aplicación

Presiona **`Ctrl + C`** en la terminal donde se ejecuta el servidor. El proceso maneja `SIGINT` y `SIGTERM` realizando cierre ordenado del servidor HTTP, del store de sesiones y del pool de PostgreSQL.

---

## Configuración opcional de Gemini (análisis visual de prendas)

El análisis visual funciona como asistencia opcional y está **desactivado por defecto** (`AI_VISION_PROVIDER=disabled`), permitiendo registrar prendas manualmente en todo momento.

Para habilitarlo localmente:

1. Obtén una API key en Google AI Studio.
2. Configura únicamente en tu archivo local `backend/.env` (nunca en el repositorio ni en el frontend):

```env
AI_VISION_PROVIDER=gemini
AI_VISION_PROVIDER_API_KEY=TU_CLAVE_REAL_DE_GOOGLE_AI_STUDIO
AI_VISION_MODEL=gemini-3.8-flash
AI_VISION_TIMEOUT_MS=15000
```

3. Reinicia el servidor. La clave se envía únicamente desde el backend mediante cabecera `x-goog-api-key` y nunca se expone al navegador ni a los logs.

---

## Almacenamiento local y archivos privados

- Las fotografías de prendas y los snapshots de sugerencias externas se guardan fuera del directorio público `frontend/`, en `STORAGE_LOCAL_PATH` (`backend/private_storage/` por defecto, ignorado en `.gitignore`).
- Express sirve archivos estáticos **únicamente** desde `frontend/`.
- Todas las imágenes privadas se entregan mediante endpoints autenticados con verificación de propiedad (`/api/v1/garments/:id/image`, `/api/v1/uploads/garments/:uploadId/image`, `/api/v1/outfit-elements/:id/image`) y cabeceras `Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`.
- Para limpiar manualmente archivos temporales expirados:

```bash
cd backend
npm run cleanup:uploads
```

---

## Ejecución de pruebas automatizadas

Las suites de integración PostgreSQL crean y eliminan automáticamente sus propias bases temporales (`clawset_test_*`) y directorios temporales en `os.tmpdir()`, sin modificar `clawset_dev` ni realizar llamadas reales a Gemini ni a servicios comerciales externos.

> **Importante:** ejecuta las dos corridas completas de Node.js (`disabled` y `local_catalog`) **de forma secuencial, nunca en paralelo**, ya que las suites reutilizan nombres fijos de bases temporales.

### 1. Pruebas completas de Node.js (modo estándar)

Desde la raíz del repositorio:

```bash
node --test backend/tests/*.test.js
```

*(o `npm test` dentro de `backend/`)*

### 2. Pruebas de Node.js con `EXTERNAL_PRODUCTS_PROVIDER=disabled`

- **PowerShell (Windows):**

```powershell
$env:EXTERNAL_PRODUCTS_PROVIDER = 'disabled'
node --test backend/tests/*.test.js
```

- **Bash (Linux/macOS):**

```bash
EXTERNAL_PRODUCTS_PROVIDER=disabled node --test backend/tests/*.test.js
```

### 3. Pruebas de Node.js con `EXTERNAL_PRODUCTS_PROVIDER=local_catalog`

Ejecutar después de finalizar la corrida anterior:

- **PowerShell (Windows):**

```powershell
$env:EXTERNAL_PRODUCTS_PROVIDER = 'local_catalog'
node --test backend/tests/*.test.js
```

- **Bash (Linux/macOS):**

```bash
EXTERNAL_PRODUCTS_PROVIDER=local_catalog node --test backend/tests/*.test.js
```

### 4. Pruebas de Python (motor difuso v1.1)

Desde la raíz del repositorio:

```bash
python -m unittest discover -s python/experiments -p "test_*.py" -v
```

---

## Seguridad y limitaciones conocidas del MVP

### Controles de seguridad implementados

- Contraseñas hasheadas con **Argon2id**, regeneración de sesión en login/registro y revocación atómica de todas las sesiones al desactivar una cuenta.
- Sesiones almacenadas en PostgreSQL (`connect-pg-simple`, tabla `sesiones`) con cookies `HttpOnly`, `SameSite=Lax` y `Secure` en producción.
- Protección **CSRF** (*synchronizer token* validado con `crypto.timingSafeEqual`) en todos los endpoints mutantes (`POST`, `PUT`, `PATCH`, `DELETE`).
- Política **CORS** por lista blanca sin comodines (`*`) y HTTPS obligatorio en producción.
- Aislamiento estricto por usuaria (`404 RESOURCE_NOT_FOUND` ante recursos ajenos) reforzado por claves foráneas compuestas.
- Validación de imágenes por *magic bytes*, rechazo de SVG y corruptos, límite de 5 MB, eliminación de EXIF/GPS y bloqueo de *path traversal*.
- Protección **SSRF** reutilizable (`ssrfGuard.js`): HTTPS puerto 443, bloqueo de rangos IPv4/IPv6 especiales IANA, defensa anti-DNS-rebinding (`pinnedLookup`), inmunidad a proxies de entorno (`agent: false`), máx. 2 redirecciones manuales, timeout y corte de streaming > 5 MB.
- Cero uso de `innerHTML`/`outerHTML`/`eval` y cero uso de `localStorage`/`sessionStorage` en todo el frontend.

### Limitaciones conocidas del MVP

1. **CSP deshabilitada en Helmet:** `backend/src/app.js` configura `helmet({ contentSecurityPolicy: false })`. Aunque el frontend evita por completo `innerHTML` y scripts embebidos, la activación de una política CSP estricta queda como endurecimiento recomendado para producción.
2. **Almacén en memoria para rate limiting (`MemoryStore`):** `express-rate-limit` utiliza `MemoryStore` en memoria del proceso (mientras que las sesiones sí persisten en PostgreSQL mediante `connect-pg-simple`). Esto es adecuado para el monolito de una sola instancia del MVP; en despliegues horizontales con múltiples réplicas deberá sustituirse por un almacén compartido (por ejemplo, Redis o PostgreSQL).
3. **Cobertura de rate limiting:** existen limitadores dedicados para autenticación (login/registro por IP y correo), subida de imágenes, análisis visual y estilista, pero no un limitador global suave sobre rutas autenticadas secundarias (`M2`, `M6`, `M7`).

---

## Documentación técnica

Toda la especificación funcional, arquitectura modular, mapa de navegación, diseño de pantallas, modelo de datos, arquitectura técnica, contratos API, motor difuso, flujos técnicos y plan de implementación se encuentra en `docs/` (ver `docs/10_plan_implementacion.md`).
