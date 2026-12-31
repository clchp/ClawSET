# ClawSET — Documento de contratos de API REST

**Archivo:** `docs/07_contratos_api.md`  
**Versión:** 2.0  
**Tecnología:** Node.js + Express  
**Estilo:** API REST  
**Formato principal:** JSON (y respuestas binarias para imágenes privadas)  
**Prefijo:** `/api/v1`  
**Estado:** Contratos consolidados y alineados

---

## 1. Objetivo

Definir los contratos oficiales de comunicación entre el frontend y el backend de ClawSET. Este documento constituye la **fuente de verdad** para rutas, métodos HTTP, cuerpos de solicitud, respuestas, validaciones, autenticación y códigos de error.

## 2. Convenciones generales

### 2.1. Prefijo de la API

Todos los endpoints están agrupados bajo `/api/v1`.

### 2.2. Formato de intercambio

- Solicitudes y respuestas estructuradas: `Content-Type: application/json`.
- Carga de archivos de imagen: `multipart/form-data`.
- Entrega de imágenes privadas: respuesta binaria con `Content-Type` real (`image/jpeg`, `image/png` o `image/webp`).

### 2.3. Identificadores y fechas

- Identificadores `BIGINT` de PostgreSQL se envían como cadenas de texto en JSON (`"id": "125"`).
- Todas las fechas (`TIMESTAMPTZ`) se devuelven en formato ISO 8601 UTC (`"2026-12-18T18:30:00.000Z"`).

### 2.4. Idioma y nomenclatura

- Propiedades JSON: **inglés en `camelCase`** (`userId`, `associatedStyles`, `onboardingCompleted`).
- Valores internos (enums, estados y roles): **inglés en `snake_case`**, idénticos a los definidos en `docs/05_modelo_datos.md` (Sección 16).
- Textos mostrados a la usuaria (etiquetas de categorías, preguntas, motivos y mensajes de error orientados al usuario): **español**.

### 2.5. Paginación

Los endpoints de colecciones aceptan `page` (predeterminado `1`) y `limit` (predeterminado `20`, máximo `100`):

```json
{
  "data": [],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 45,
    "totalPages": 3
  }
}
```

### 2.6. Estructura de respuestas exitosas y de errores

Respuestas exitosas con cuerpo utilizan `{ "data": ... }` (las respuestas `204 No Content` no devuelven cuerpo).

Errores utilizan siempre esta estructura:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Los datos enviados no son válidos.",
    "details": [
      {
        "field": "email",
        "message": "El correo electrónico no tiene un formato válido."
      }
    ]
  }
}
```

---

## 3. Autenticación, sesiones, CSRF y política de autorización

- **Sesiones:** basadas en cookies seguras (`HttpOnly`, `Secure` en producción, `SameSite` según entorno) persistidas en PostgreSQL mediante `connect-pg-simple` (`tableName: 'sesiones'`, `createTableIfMissing: false`).
- **Protección CSRF (Synchronizer Token):** todas las solicitudes que modifican estado (`POST`, `PUT`, `PATCH`, `DELETE`) deben incluir la cabecera `X-CSRF-Token` obtenida mediante `GET /api/v1/auth/csrf-token`. Tras `POST /api/v1/auth/register` y `POST /api/v1/auth/login`, como el backend regenera la sesión (`req.session.regenerate()`), el token CSRF previo queda invalidado y el frontend **debe volver a solicitar `GET /api/v1/auth/csrf-token`** asociado a la nueva sesión antes de ejecutar operaciones protegidas posteriores.
- **Verificación de cuenta activa:** el middleware de autenticación comprueba la sesión válida y consulta el estado actual de la cuenta en PostgreSQL (`usuarios.estado === 'active'`, sin depender únicamente de un valor almacenado en `req.session`). Si la cuenta está `deactivated` o `blocked`, el backend invalida la sesión y responde `401 UNAUTHENTICATED`.
- **Endpoints públicos exactos:**
  - `GET /api/v1/health`
  - `GET /api/v1/auth/csrf-token`
  - `POST /api/v1/auth/register`
  - `POST /api/v1/auth/login`
- **Todos los demás endpoints requieren autenticación** (incluyendo `GET /api/v1/questionnaire`).
- **Propiedad y política uniforme `404` vs. `403`:**
  - El backend obtiene `userId` exclusivamente de la sesión autenticada, nunca del cuerpo o parámetros enviados por el frontend.
  - Cuando un recurso privado solicitado por ID **no existe o pertenece a otro usuario**, se responde siempre **`404 RESOURCE_NOT_FOUND`** para no revelar su existencia.
  - Se reserva **`403 FORBIDDEN`** únicamente para operaciones prohibidas sobre recursos cuya existencia y acceso ya son conocidos (por ejemplo, intentar editar o eliminar una subcategoría predeterminada de ClawSET).

*(Nota de alcance: la recuperación de contraseña queda fuera del MVP; no existen endpoints de recuperación de contraseña.)*

---

## 4. Salud del sistema, autenticación y usuarios

### 4.1. Comprobación de estado del servidor

**Método:** `GET` | **Endpoint:** `/api/v1/health` | **Autenticación:** No requerida.

Respuesta `200 OK` (o `503 Service Unavailable` si falla PostgreSQL):

```json
{
  "data": {
    "status": "ok",
    "database": "connected",
    "timestamp": "2026-12-19T12:00:00.000Z"
  }
}
```

### 4.2. Obtener token CSRF

**Método:** `GET` | **Endpoint:** `/api/v1/auth/csrf-token` | **Autenticación:** No requerida.

Respuesta `200 OK`:

```json
{
  "data": {
    "csrfToken": "token-aleatorio-de-ejemplo"
  }
}
```

### 4.3. Registrar usuario

**Método:** `POST` | **Endpoint:** `/api/v1/auth/register` | **Autenticación:** No requerida (requiere CSRF).

Solicitud:

```json
{
  "name": "Test",
  "lastName": "User",
  "email": "usuario@example.com",
  "password": "ExamplePassword123!"
}
```

Validaciones: `name` y `lastName` obligatorios; `email` válido y único sin distinguir mayúsculas/minúsculas sobre todas las cuentas —incluidas las desactivadas (`deactivated`)— (normalizado a minúsculas en backend; si ya existe devuelve `409 EMAIL_ALREADY_EXISTS`); contraseña conforme a la política de seguridad vigente (mínimo **12** y máximo **128** caracteres, permitiendo frases de contraseña, espacios y caracteres Unicode, sin exigir combinaciones obligatorias de mayúsculas/minúsculas/números, sin aplicar `trim()` ni truncamiento silencioso); se rechazan campos desconocidos.

Respuesta `201 Created`:

```json
{
  "data": {
    "user": {
      "id": "125",
      "name": "Test",
      "lastName": "User",
      "email": "usuario@example.com",
      "status": "active",
      "onboardingCompleted": false,
      "questionnaireStatus": "pending"
    }
  }
}
```

Crea atómicamente el usuario en `usuarios` y su perfil base en `perfiles_estilo`, regenera el `sid` de sesión (`req.session.regenerate()`) y establece la cookie segura. Al regenerarse la sesión, el frontend debe obtener un nuevo token CSRF (`GET /api/v1/auth/csrf-token`) antes de las siguientes operaciones mutantes.

### 4.4. Iniciar sesión

**Método:** `POST` | **Endpoint:** `/api/v1/auth/login` | **Autenticación:** No requerida (requiere CSRF).

Solicitud:

```json
{
  "email": "usuario@example.com",
  "password": "ExamplePassword123!"
}
```

Respuesta `200 OK`:

```json
{
  "data": {
    "user": {
      "id": "125",
      "name": "Test",
      "lastName": "User",
      "email": "usuario@example.com",
      "status": "active",
      "onboardingCompleted": true,
      "questionnaireStatus": "completed"
    }
  }
}
```

Reglas:

- Regenera el identificador de sesión (`sid`) mediante `req.session.regenerate()` al autenticarse. Tras la respuesta exitosa, el frontend debe solicitar un nuevo token CSRF (`GET /api/v1/auth/csrf-token`) asociado a la nueva sesión antes de enviar operaciones mutantes.
- Si las credenciales son inválidas o la cuenta está `deactivated` / `blocked`, devuelve `401 INVALID_CREDENTIALS` sin revelar si el correo existe ni el estado interno de la cuenta.
- **Semántica de onboarding:** `onboardingCompleted` es `true` únicamente cuando la usuaria completó el cuestionario (`questionnaireStatus === "completed"`), mientras `questionnaireStatus` distingue `pending`, `completed` y `skipped`. La redirección posterior al login se basa en el estado del flujo (`questionnaireStatus === "pending"` → onboarding; `"completed"` o `"skipped"` → Dashboard), nunca exclusivamente en `onboardingCompleted`, evitando bucles cuando la usuaria omitió el cuestionario.

### 4.5. Cerrar sesión

**Método:** `POST` | **Endpoint:** `/api/v1/auth/logout` | **Autenticación:** Requerida (requiere CSRF).

Respuesta `204 No Content`. Destruye la sesión en PostgreSQL (`sesiones`) y limpia la cookie de sesión.

### 4.6. Consultar usuario autenticado

**Método:** `GET` | **Endpoint:** `/api/v1/users/me` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": {
    "id": "125",
    "name": "Test",
    "lastName": "User",
    "email": "usuario@example.com",
    "status": "active",
    "onboardingCompleted": true,
    "questionnaireStatus": "completed"
  }
}
```

### 4.7. Actualizar datos básicos de cuenta

**Método:** `PATCH` | **Endpoint:** `/api/v1/users/me` | **Autenticación:** Requerida (requiere CSRF).

Solicitud:

```json
{
  "name": "Test",
  "lastName": "User"
}
```

Respuesta `200 OK` *(misma estructura exacta que `GET /api/v1/users/me`)*:

```json
{
  "data": {
    "id": "125",
    "name": "Test",
    "lastName": "User",
    "email": "usuario@example.com",
    "status": "active",
    "onboardingCompleted": true,
    "questionnaireStatus": "completed"
  }
}
```

No permite modificar `id`, `email`, `status` ni propiedades internas.

### 4.8. Desactivar cuenta (eliminación lógica)

**Método:** `DELETE` | **Endpoint:** `/api/v1/users/me` | **Autenticación:** Requerida (requiere CSRF).

Solicitud (confirmación obligatoria de contraseña actual):

```json
{
  "currentPassword": "ExamplePassword123!"
}
```

Respuesta `204 No Content`.

Reglas:

- Verifica la contraseña actual (`401 INVALID_CREDENTIALS` si es incorrecta).
- Dentro de una transacción cambia `usuarios.estado = 'deactivated'`, registra `fecha_desactivacion = NOW()` y elimina todas las sesiones activas de la usuaria en `sesiones`.
- Limpia la cookie de sesión.
- Conserva trazabilidad de los registros relacionados (no realiza borrado físico en cascada). A partir de ese instante la usuaria no puede volver a iniciar sesión ni acceder a recursos o imágenes privadas.

---

## 5. Perfil y preferencias

### 5.1. Consultar perfil

**Método:** `GET` | **Endpoint:** `/api/v1/profile` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": {
    "userId": "125",
    "mainStyle": "minimalist",
    "secondaryStyles": ["casual", "classic"],
    "onboardingCompleted": true,
    "questionnaireStatus": "completed",
    "declaredPreferences": {
      "desiredFeelings": ["elegant_sophisticated", "comfortable_relaxed"],
      "preferredColors": ["black", "white", "beige"],
      "avoidedColors": ["orange"],
      "avoidedStyles": ["sporty"],
      "comfortLevel": "high",
      "preferredFits": ["relaxed", "straight_cut", "high_rise"],
      "avoidedDetails": "No me gustan los estampados florales.",
      "frequentOccasions": ["daily", "work_study"],
      "styleGoal": "Quiero verme elegante sin dejar de sentirme cómoda."
    },
    "inferredPreferences": {
      "colorAffinities": {
        "black": 0.85,
        "beige": 0.72
      },
      "styleAffinities": {
        "casual": 0.88,
        "streetwear": 0.74
      }
    },
    "version": 2,
    "updatedAt": "2026-12-19T12:00:00.000Z"
  }
}
```

Las **9 claves administradas por M2** dentro de `declaredPreferences` son: `desiredFeelings`, `preferredColors`, `avoidedColors`, `avoidedStyles`, `comfortLevel`, `preferredFits`, `avoidedDetails`, `frequentOccasions` y `styleGoal`. Al normalizar un cuestionario, las colecciones sin selección se representan como `[]` y los valores escalares sin respuesta como `null`.

### 5.2. Actualizar preferencias declaradas del perfil

**Método:** `PUT` | **Endpoint:** `/api/v1/profile` | **Autenticación:** Requerida (requiere CSRF).

Solicitud (acepta actualización completa o parcial; requiere al menos un campo):

```json
{
  "mainStyle": "minimalist",
  "secondaryStyles": ["casual", "classic"],
  "declaredPreferences": {
    "preferredColors": ["black", "white", "beige"],
    "avoidedColors": ["orange"],
    "comfortLevel": "high",
    "preferredFits": ["relaxed", "straight_cut", "high_rise"],
    "frequentOccasions": ["daily", "work_study"]
  }
}
```

Respuesta `200 OK`: devuelve el perfil actualizado completo (conservando `inferredPreferences` intacto).

Reglas:
- **Semántica consistente de actualización parcial:** únicamente actualiza las propiedades enviadas dentro de `mainStyle`, `secondaryStyles` y `declaredPreferences`, conservando las claves de `declaredPreferences` no incluidas en la solicitud (para limpiar una lista se envía `[]`; para limpiar un escalar se envía `null`).
- Aplica validación estricta con Zod (`.strict()`): rechaza con `400 VALIDATION_ERROR` `inferredPreferences`, `questionnaireStatus`, `onboardingCompleted`, IDs, propiedades desconocidas, valores fuera de los catálogos oficiales v1, estilos secundarios duplicados o > 4, estilo principal repetido en `secondaryStyles` o `avoidedStyles`, solapamiento entre `secondaryStyles` y `avoidedStyles`, colores simultáneamente en `preferredColors` y `avoidedColors`, más de 5 `preferredFits` o textos libres vacíos / > 300 caracteres.
- Incrementa `version_perfil`, nunca modifica `preferencias_inferidas` y **no crea un envío de cuestionario**.

### 5.3. Omitir cuestionario inicial durante el onboarding

**Método:** `POST` | **Endpoint:** `/api/v1/profile/onboarding/skip` | **Autenticación:** Requerida (requiere CSRF).

Respuesta `200 OK`:

```json
{
  "data": {
    "onboardingCompleted": false,
    "questionnaireStatus": "skipped"
  }
}
```

Reglas de idempotencia:
- Si el estado actual es `pending`, pasa a `skipped` (`onboardingCompleted: false`).
- Si ya es `skipped`, responde `200 OK` sin cambios.
- Si ya es `completed`, responde `200 OK` manteniendo `{ "onboardingCompleted": true, "questionnaireStatus": "completed" }` sin degradar el estado ni borrar preferencias ni respuestas.
- La navegación post-login comprueba `questionnaireStatus === "pending"` para mostrar el onboarding (por lo que `"skipped"` accede directamente al Dashboard sin quedar atrapada en un bucle).

---

## 6. Cuestionario inicial e historial de envíos

### 6.1. Consultar cuestionario

**Método:** `GET` | **Endpoint:** `/api/v1/questionnaire` | **Autenticación:** Requerida.

Devuelve la versión vigente (`1`) y sus **11 preguntas activas** ordenadas (`main_style`, `secondary_styles`, `desired_feelings`, `preferred_colors`, `avoided_colors`, `avoided_styles`, `comfort_level`, `preferred_fits`, `avoided_details`, `frequent_occasions`, `style_goal`) junto con sus opciones oficiales (82 en total):

Respuesta `200 OK`:

```json
{
  "data": {
    "version": 1,
    "questions": [
      {
        "id": "1",
        "code": "main_style",
        "statement": "¿Cuál es tu estilo principal?",
        "type": "single_choice",
        "order": 1,
        "required": true,
        "maxSelections": 1,
        "options": [
          { "id": "1", "value": "casual", "label": "Casual" },
          { "id": "2", "value": "minimalist", "label": "Minimalista" }
        ]
      }
    ]
  }
}
```

### 6.2. Consultar respuestas del cuestionario (envío vigente e historial opcional)

**Método:** `GET` | **Endpoint:** `/api/v1/questionnaire/responses` | **Autenticación:** Requerida.

Parámetro opcional: `includeHistory=true|false` (por defecto `false`, devuelve solo el envío vigente y `history: []`).

Respuesta `200 OK`:

```json
{
  "data": {
    "currentSubmission": {
      "submissionId": "42",
      "version": 1,
      "isCurrent": true,
      "submittedAt": "2026-12-19T12:00:00.000Z",
      "responses": [
        {
          "questionId": "1",
          "questionCode": "main_style",
          "questionStatement": "¿Cuál es tu estilo principal?",
          "questionType": "single_choice",
          "optionIds": ["2"],
          "options": [
            { "id": "2", "value": "minimalist", "label": "Minimalista" }
          ],
          "text": null
        }
      ]
    },
    "history": []
  }
}
```

Reglas:
- `currentSubmission` contiene el envío vigente (`null` si nunca ha respondido).
- `history` contiene **exclusivamente los envíos anteriores** (`es_vigente = FALSE`, del más reciente al más antiguo) cuando `includeHistory=true`, y `[]` cuando `includeHistory=false` o no existen envíos previos.
- Los textos y valores de preguntas/opciones se reconstruyen a partir de los snapshots inmutables guardados en `respuestas_cuestionario` (`pregunta_snapshot`, `opcion_snapshot`).

### 6.3. Registrar un nuevo envío de respuestas

**Método:** `PUT` | **Endpoint:** `/api/v1/questionnaire/responses` | **Autenticación:** Requerida (requiere CSRF).

Solicitud:

```json
{
  "version": 1,
  "responses": [
    {
      "questionId": "1",
      "optionIds": ["2"]
    },
    {
      "questionId": "9",
      "text": "No me gustan los estampados florales."
    }
  ]
}
```

Respuesta `200 OK`:

```json
{
  "data": {
    "submissionId": "43",
    "saved": true,
    "profileUpdated": true,
    "onboardingCompleted": true,
    "questionnaireStatus": "completed"
  }
}
```

Reglas:
- Valida versión vigente, preguntas activas de esa versión, ausencia de `questionId` u `optionIds` duplicados, pertenencia de opciones a su pregunta, tipo de respuesta (`single_choice` = 1 opción, `multiple_choice` >= 1 respetando máximos: `secondary_styles <= 4`, `preferred_fits <= 5`; `free_text` no vacío tras `trim()` y `<= 300` caracteres), obligatoriedad de `main_style` y compatibilidad cruzada (sin solapamientos entre `mainStyle`/`secondaryStyles`/`avoidedStyles` ni entre `preferredColors`/`avoidedColors`).
- Las preguntas opcionales omitidas en un nuevo envío se normalizan sin respuesta (`[]` o `null`), reemplazando las 9 claves administradas por M2 sin arrastrar preferencias antiguas, conservando claves adicionales ajenas a M2 y sin alterar `preferencias_inferidas`.
- Dentro de una **única transacción** bloquea `perfiles_estilo` (`SELECT ... FOR UPDATE`), marca el envío previo como `es_vigente = FALSE` (conservando intactas sus respuestas y snapshots), crea el nuevo envío con `es_vigente = TRUE`, inserta las nuevas respuestas con sus snapshots, actualiza `perfiles_estilo` (`cuestionario_estado = 'completed'`, `version_perfil = version_perfil + 1`) y confirma atómicamente.

---

## 7. Categorías fijas y subcategorías

### 7.1. Consultar categorías principales fijas

**Método:** `GET` | **Endpoint:** `/api/v1/categories` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": [
    { "id": "1", "code": "tops_blouses", "name": "Polos y blusas", "outfitRole": "upper_body" },
    { "id": "2", "code": "pants_jeans", "name": "Pantalones y jeans", "outfitRole": "lower_body" },
    { "id": "3", "code": "skirts_shorts", "name": "Faldas y shorts", "outfitRole": "lower_body" },
    { "id": "4", "code": "dresses_jumpsuits", "name": "Vestidos y enterizos", "outfitRole": "full_body" },
    { "id": "5", "code": "jackets_coats", "name": "Chaquetas y abrigos", "outfitRole": "outerwear" },
    { "id": "6", "code": "footwear", "name": "Calzado", "outfitRole": "footwear" },
    { "id": "7", "code": "accessories", "name": "Accesorios", "outfitRole": "accessory" }
  ]
}
```

No existe endpoint para que los usuarios creen, modifiquen ni eliminen categorías principales.

### 7.2. Consultar subcategorías de una categoría

**Método:** `GET` | **Endpoint:** `/api/v1/categories/:categoryId/subcategories` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": [
    { "id": "20", "categoryId": "6", "name": "Zapatillas", "isDefault": true, "isCustom": false },
    { "id": "22", "categoryId": "6", "name": "Zapatillas urbanas", "isDefault": false, "isCustom": true }
  ]
}
```

Devuelve únicamente subcategorías predeterminadas activas y subcategorías personalizadas activas de la usuaria autenticada. *(Nota Etapa 5: no se precargan subcategorías predeterminadas mientras no exista un catálogo aprobado.)*

### 7.3. Crear subcategoría personalizada

**Método:** `POST` | **Endpoint:** `/api/v1/subcategories` | **Autenticación:** Requerida (requiere CSRF).

Solicitud: `{ "categoryId": "6", "name": "Zapatillas urbanas" }`.

Respuesta `201 Created`: devuelve la subcategoría creada. Devuelve `404 CATEGORY_NOT_FOUND` si la categoría principal no existe, o `409 SUBCATEGORY_ALREADY_EXISTS` si ya existe el mismo nombre (sin distinguir mayúsculas) entre subcategorías predeterminadas activas o personalizadas activas de esa usuaria en la misma categoría.

### 7.4. Modificar subcategoría personalizada propia

**Método:** `PUT` | **Endpoint:** `/api/v1/subcategories/:id` | **Autenticación:** Requerida (requiere CSRF).

Solicitud: `{ "name": "Zapatillas deportivas" }`.

Respuesta `200 OK`. Devuelve `403 FORBIDDEN` si la subcategoría es predeterminada de ClawSET, o `404 RESOURCE_NOT_FOUND` si no existe o pertenece a otra usuaria.

### 7.5. Eliminar o desactivar subcategoría personalizada propia

**Método:** `DELETE` | **Endpoint:** `/api/v1/subcategories/:id` | **Autenticación:** Requerida (requiere CSRF).

Respuesta `204 No Content`. Devuelve `403 FORBIDDEN` si es predeterminada, `404 RESOURCE_NOT_FOUND` si no existe, está inactiva o es de otra cuenta. Aplica **siempre desactivación lógica** (`activa = FALSE`), independientemente de que existan prendas asociadas, preservando referencias históricas.

---

## 8. Armario digital e imágenes privadas

### 8.1. Subir imagen temporal de prenda

**Método:** `POST` | **Endpoint:** `/api/v1/uploads/garments` | **Autenticación:** Requerida (requiere CSRF).

Formato: `multipart/form-data`, campo `image`.

Validaciones obligatorias en backend (y replicadas en frontend):

- Formatos permitidos verificados por firma real (*magic bytes*) y decodificación real (`sharp`): `image/jpeg`, `image/png`, `image/webp`. **SVG (real o renombrado) y binarios corruptos se rechazan estrictamente (`415 UNSUPPORTED_MEDIA_TYPE`).**
- Tamaño máximo: **5 MB** (`5242880` bytes; si excede, `413 FILE_TOO_LARGE`).
- Redimensionado proporcional a un máximo de **1600 px** en el lado mayor, re-codificación conservando el formato original validado y **eliminación de metadatos EXIF** (GPS, dispositivo) antes de persistir en almacenamiento privado local.

Respuesta `201 Created`:

```json
{
  "data": {
    "uploadId": "801",
    "mimeType": "image/webp",
    "sizeBytes": 245120,
    "expiresAt": "2026-12-19T13:00:00.000Z",
    "imageUrl": "/api/v1/uploads/garments/801/image"
  }
}
```

No expone rutas físicas ni `storage_key` interno. El registro queda en `archivos_subidos` con `estado = 'temporary'` y fecha de expiración.

### 8.2. Consultar imagen temporal privada

**Método:** `GET` | **Endpoint:** `/api/v1/uploads/garments/:uploadId/image` | **Autenticación:** Requerida.

- Verifica sesión activa, estado de cuenta `active`, pertenencia del `uploadId` a la usuaria y que el archivo esté en estado `temporary` y no expirado (si no, `404 RESOURCE_NOT_FOUND`).
- Respuesta `200 OK`: contenido binario de la imagen con cabeceras:
  - `Content-Type: image/jpeg | image/png | image/webp`
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: private, no-store`
  - `Content-Disposition: inline`

### 8.3. Analizar imagen temporal de prenda (Etapa 8A)

**Método:** `POST` | **Endpoint:** `/api/v1/garments/analyze-image` | **Autenticación:** Requerida (requiere CSRF y *rate limiting* dedicado por usuaria e IP).

Solicitud:

```json
{
  "uploadId": "801"
}
```

Respuesta `200 OK`:

```json
{
  "data": {
    "uploadId": "801",
    "suggestedAttributes": {
      "category": "Polos y blusas",
      "suggestedCategoryId": "1",
      "subcategory": "Blusa de manga larga",
      "mainColor": "white",
      "secondaryColors": [],
      "pattern": "Liso",
      "estimatedMaterial": "Algodón",
      "associatedStyles": ["casual", "minimalist"],
      "seasons": ["spring", "summer"],
      "confidence": null,
      "requiresUserConfirmation": true
    },
    "requiresUserConfirmation": true
  }
}
```

Reglas:
- Valida `uploadId` como cadena numérica (`400 VALIDATION_ERROR` si no es válida).
- Verifica propiedad, propósito (`garment_image`), estado (`temporary`) y vigencia (`fecha_expiracion > NOW()`):
  - Si `uploadId` no existe o pertenece a otra usuaria, responde **`404 RESOURCE_NOT_FOUND`**.
  - Si `uploadId` pertenece a la usuaria pero ya fue asociado (`attached`), expiró o fue eliminado, responde **`409 UPLOAD_NOT_AVAILABLE`**.
- **Caché y concurrencia:** si `archivos_subidos.atributos_ia_preliminares` ya contiene un análisis exitoso previo para ese `uploadId`, se reutiliza directamente sin invocar nuevamente al proveedor externo. Solicitudes concurrentes sobre el mismo `uploadId` se deduplican en vuelo (*single-flight*). Los fallos nunca se almacenan en caché, permitiendo reintentos seguros tras un error.
- Normaliza estrictamente la respuesta del proveedor contra las 7 categorías fijas, los 12 colores oficiales, los 10 estilos oficiales (usando `streetwear`) y las 5 temporadas oficiales; `subcategory` es una referencia textual opcional que nunca crea ni selecciona subcategorías automáticamente; `estimatedMaterial` se trata siempre como estimación visual; `confidence` incluye valores numéricos `[0, 1]` únicamente cuando el proveedor entrega probabilidades calibradas y `null` en caso contrario (como en Gemini `generateContent`).
- Nunca registra la prenda automáticamente (`requiresUserConfirmation: true`).
- Si el proveedor está desactivado (`AI_VISION_PROVIDER=disabled`), excede el timeout (`AI_VISION_TIMEOUT_MS`) o falla, responde **`503 IMAGE_ANALYSIS_FAILED`** sin exponer secretos ni detalles internos, y el frontend conserva el `uploadId` para continuar en modo manual.

### 8.4. Consultar prendas del armario

**Método:** `GET` | **Endpoint:** `/api/v1/garments` | **Autenticación:** Requerida.

Parámetros opcionales: `page`, `limit`, `categoryId`, `subcategoryId`, `status` (`available` | `unavailable`), `color`, `search`. *(Excluye prendas con `fecha_eliminacion IS NOT NULL`.)*

Respuesta `200 OK`:

```json
{
  "data": [
    {
      "id": "100",
      "name": "Zapatillas blancas",
      "description": "Zapatillas bajas de uso diario",
      "categoryId": "6",
      "subcategoryId": "20",
      "imageUrl": "/api/v1/garments/100/image",
      "mainColor": "white",
      "secondaryColors": [],
      "pattern": "solid",
      "material": "leather",
      "seasons": ["all_season"],
      "associatedStyles": ["casual", "streetwear"],
      "status": "available",
      "createdAt": "2026-12-19T12:00:00.000Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

### 8.5. Consultar detalle de prenda

**Método:** `GET` | **Endpoint:** `/api/v1/garments/:id` | **Autenticación:** Requerida.

Respuesta `200 OK`: devuelve la prenda completa (incluyendo `aiAttributes` si existió análisis visual). Devuelve `404 RESOURCE_NOT_FOUND` si no existe, fue eliminada lógicamente o pertenece a otra usuaria.

### 8.6. Consultar imagen privada de prenda

**Método:** `GET` | **Endpoint:** `/api/v1/garments/:id/image` | **Autenticación:** Requerida.

- Verifica sesión activa y que la prenda pertenezca a la usuaria (permite servir la imagen de una prenda eliminada lógicamente si sigue referenciada en outfits históricos de la misma usuaria; `404 RESOURCE_NOT_FOUND` si no existe o pertenece a otra cuenta).
- Respuesta `200 OK`: contenido binario con `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` y `Content-Disposition: inline`.

### 8.7. Registrar una prenda (manual o confirmando atributos de IA)

**Método:** `POST` | **Endpoint:** `/api/v1/garments` | **Autenticación:** Requerida (requiere CSRF).

Solicitud:

```json
{
  "uploadId": "801",
  "name": "Blusa blanca",
  "categoryId": "1",
  "subcategoryId": "10",
  "description": "Blusa de manga larga",
  "mainColor": "white",
  "secondaryColors": [],
  "pattern": "solid",
  "material": "cotton",
  "seasons": ["spring", "summer"],
  "associatedStyles": ["casual", "minimalist"]
}
```

Respuesta `201 Created`: devuelve la prenda registrada con `imageUrl: "/api/v1/garments/:id/image"`.

Reglas:

- Verifica existencia y propiedad de `uploadId` y realiza la transición atómica y condicional en PostgreSQL (`UPDATE archivos_subidos SET estado = 'attached', entidad_tipo = 'garment', entidad_id = $3, fecha_expiracion = NULL WHERE id = $1 AND usuario_id = $2 AND estado = 'temporary' AND fecha_expiracion > NOW()`), comprobando `rowCount === 1` para evitar condiciones de carrera con la limpieza automática y garantizar asociación única (`prendas.archivo_id` es `UNIQUE`):
  - Si `uploadId` **no existe o pertenece a otra usuaria**, devuelve **`404 RESOURCE_NOT_FOUND`**.
  - Si `uploadId` **pertenece a la usuaria pero ya está asociado (`attached`), vencido (`expired` / expirado) o eliminado (`deleted`)**, devuelve **`409 UPLOAD_NOT_AVAILABLE`**.
- Verifica existencia de `categoryId` y validez/propiedad de `subcategoryId` dentro de esa categoría.
- Dentro de una transacción inserta la prenda (copiando `atributos_ia_preliminares` desde `archivos_subidos` a `prendas.atributos_ia` si existía) y confirma la transición condicional de `archivos_subidos` a `attached`. Si la actualización del archivo no afecta exactamente una fila, revierte toda la transacción (`ROLLBACK`).

### 8.8. Modificar una prenda

**Método:** `PUT` | **Endpoint:** `/api/v1/garments/:id` | **Autenticación:** Requerida (requiere CSRF).

Solicitud:

```json
{
  "name": "Blusa blanca de manga larga",
  "categoryId": "1",
  "subcategoryId": "10",
  "description": "Blusa ligera para oficina y salidas",
  "mainColor": "white",
  "secondaryColors": [],
  "pattern": "solid",
  "material": "cotton",
  "seasons": ["spring", "summer"],
  "associatedStyles": ["casual", "minimalist"]
}
```

Respuesta `200 OK`: devuelve la prenda actualizada. *(No admite `uploadId` ni reemplaza la fotografía original de la prenda.)*

### 8.9. Cambiar disponibilidad de prenda

**Método:** `PATCH` | **Endpoint:** `/api/v1/garments/:id/status` | **Autenticación:** Requerida (requiere CSRF).

Solicitud: `{ "status": "unavailable" }` (valores permitidos: `available`, `unavailable`).

Respuesta `200 OK`: devuelve `{ "data": { "id": "100", "status": "unavailable" } }`.

### 8.10. Eliminar prenda (eliminación lógica)

**Método:** `DELETE` | **Endpoint:** `/api/v1/garments/:id` | **Autenticación:** Requerida (requiere CSRF).

Respuesta `204 No Content`. Aplica eliminación lógica (`fecha_eliminacion = NOW()`) preservando las referencias de outfits históricos.

---

## 9. Solicitudes al estilista

### 9.1. Crear solicitud de outfit

**Método:** `POST` | **Endpoint:** `/api/v1/stylist/requests` | **Autenticación:** Requerida (requiere CSRF y *rate limiting* dedicado por usuaria e IP).

Solicitud:

```json
{
  "occasion": "work_study",
  "desiredStyle": "minimalist",
  "weather": {
    "temperature": 22,
    "condition": "sunny"
  },
  "includeExternalSuggestions": false,
  "additionalPreferences": {
    "preferredColors": ["black", "white"],
    "avoidColors": ["red"],
    "includedGarmentIds": [],
    "excludedGarmentIds": [],
    "notes": "Quiero algo cómodo."
  }
}
```

Catálogos y validaciones de entrada:
- `occasion` (obligatorio): catálogo cerrado unificado con M2 (`daily`, `work_study`, `formal_events`, `parties`, `dates`, `sports`, `travel`).
- `desiredStyle` (opcional / `null`): los 10 estilos oficiales (`casual`, `minimalist`, `classic`, `elegant`, `romantic`, `streetwear`, `sporty`, `bohemian`, `edgy`, `preppy`).
- `weather` (opcional): `temperature` numérico entre `-20` y `55` °C; `condition` en el catálogo cerrado (`sunny`, `cloudy`, `rainy`, `windy`, `cold`, `hot`, `mild`).
- `additionalPreferences`: `preferredColors` y `avoidColors` dentro de los 12 colores oficiales sin duplicados ni solapamiento; `includedGarmentIds` (máx. 10) y `excludedGarmentIds` (máx. 50) sin duplicados ni intersección; `notes` hasta 300 caracteres.
- `includeExternalSuggestions` tiene valor predeterminado **`false`**. Desde la **Etapa 10.4**, `solicitudes_outfit.incluir_sugerencias_externas` persiste siempre la intención solicitada (`true` o `false`) y el estado efectivo del proveedor se comunica en `data.externalSuggestions` de la respuesta inmediata (`not_requested`, `provider_disabled`, `provider_unavailable`, `no_matches`, `applied`). Con `false` no se consulta ningún proveedor externo.

Respuesta `201 Created`:

```json
{
  "data": {
    "request": {
      "id": "300",
      "occasion": "work_study",
      "desiredStyle": "minimalist",
      "weather": { "temperature": 22, "condition": "sunny" },
      "additionalPreferences": {
        "preferredColors": ["black", "white"],
        "avoidColors": ["red"],
        "includedGarmentIds": [],
        "excludedGarmentIds": [],
        "notes": "Quiero algo cómodo."
      },
      "includeExternalSuggestions": false,
      "status": "completed",
      "requestedAt": "2026-12-19T12:00:00.000Z"
    },
    "outfits": [
      {
        "id": "500",
        "rootOutfitId": "500",
        "parentOutfitId": null,
        "versionNumber": 1,
        "isCurrentVersion": true,
        "origin": "stylist",
        "name": "Combinación Minimalista para trabajo o estudios — Opción 1",
        "compatibilityScore": 84.5,
        "explanation": "Estimamos una combinación favorable...",
        "isFavorite": false,
        "generatedAt": "2026-12-19T12:00:00.000Z",
        "currentRating": null,
        "elements": []
      }
    ],
    "externalSuggestions": {
      "requested": false,
      "consulted": false,
      "status": "not_requested",
      "provider": null,
      "includedCount": 0,
      "notice": null
    }
  }
}
```

*(Nota de evolución progresiva: en la **Etapa 7** —reglas deterministas controladas— se generaban outfits con `compatibilityScore: null` y `explanation: null`; a partir de la **Etapa 8B.3** el motor difuso Mamdani v1.1 calcula y persiste `compatibilityScore` numérico `0..100` —o `null` real si ninguna dimensión es evaluable, jamás `0`— y `explanation` en español, ordenando los outfits resultantes por `compatibilityScore DESC NULLS LAST` sin añadir campos ni trazas internas al contrato público.)*

Reglas:

- **Prendas incluidas y excluidas:** cualquier ID en `includedGarmentIds` o `excludedGarmentIds` inexistente o perteneciente a otra usuaria responde **`404 RESOURCE_NOT_FOUND`** sin revelar existencia; si una prenda propia en `includedGarmentIds` está `unavailable` o eliminada responde **`422 GARMENT_UNAVAILABLE`**; si las prendas obligatorias forman una combinación incompatible por roles (o contradicen `avoidColors`) responde **`422 INVALID_OUTFIT_STRUCTURE`**. En todos esos casos la solicitud queda registrada con `estado = 'failed'`.
- Si las prendas disponibles del armario no permiten construir ninguna combinación estructuralmente válida (ver `08_motor_inteligencia.md` Sec. 3.2), la solicitud persistida en `solicitudes_outfit` queda registrada con **`estado = 'failed'`** y el endpoint responde **`422 INSUFFICIENT_WARDROBE`** con `error.details` en formato de arreglo (`[{ field: "outfitRole", role, message }]`) sin inventar prendas.
- **Matriz de fallback para `includeExternalSuggestions: true` (Etapa 10.4):**
  - Nunca se genera un outfit compuesto exclusivamente por productos externos (`0` prendas propias elegibles -> `422 INSUFFICIENT_WARDROBE` sin consultar proveedor).
  - Si el armario propio ya es suficiente: ante proveedor desactivado (`provider_disabled`), no disponible (`provider_unavailable`) o sin coincidencias (`no_matches`), responde `201 Created` con outfits propios y el aviso en `data.externalSuggestions`; cuando hay coincidencias elegibles para roles sin prenda propia (`outerwear` en clima no caluroso o `accessory`), incluye como máximo `1` opción mixta con `1` sugerencia externa (`status: "applied"`).
  - Si faltan roles estructurales obligatorios (con al menos `1` prenda propia elegible): ante proveedor desactivado o no disponible responde **`503 EXTERNAL_PROVIDER_UNAVAILABLE`** (solicitud `failed`); ante proveedor disponible sin productos compatibles responde **`422 INSUFFICIENT_WARDROBE`** (solicitud `failed`).
- Todos los outfits generados se persisten atómicamente en `outfits` (versión 1) y `outfit_elementos` revalidando con `FOR SHARE` que las prendas sigan `available` y activas.

### 9.2. Consultar solicitudes y detalle de solicitud

- `GET /api/v1/stylist/requests` (paginado con `page` y `limit` 1..50, descendente por `fecha_solicitud DESC, id DESC`, incluye `outfitsCount` por solicitud).
- `GET /api/v1/stylist/requests/:id` (devuelve `{ data: { request, outfits } }` con las versiones 1 y sus elementos asociados; `404 RESOURCE_NOT_FOUND` si ajena o inexistente).

---

## 10. Outfits, historial versionado, snapshots y valoraciones

### 10.1. Consultar historial de outfits

**Método:** `GET` | **Endpoint:** `/api/v1/outfits` | **Autenticación:** Requerida.

Parámetros opcionales: `page`, `limit` (`1..50`), `favorite` (`true` | `false`), `occasion`, `currentVersionOnly` (`true` | `false`, **valor predeterminado `false`**), `rootOutfitId` (para listar todas las versiones de una misma cadena ordenadas por `numero_version DESC`). Cada elemento incluye `versionsCount` calculado sin consultas N+1, `occasion`, `explanation`, `compatibilityScore` y `elements`. *(En la interfaz, las pestañas Favoritos e Historial envían `currentVersionOnly=true` por defecto para mostrar una tarjeta por cadena y ofrecen un conmutador «Todas las versiones».)*

Respuesta `200 OK`:

```json
{
  "data": [
    {
      "id": "505",
      "rootOutfitId": "500",
      "parentOutfitId": "500",
      "versionNumber": 2,
      "isCurrentVersion": true,
      "origin": "stylist",
      "name": "Minimalista urbano",
      "occasion": "work_study",
      "compatibilityScore": 87.5,
      "isFavorite": true,
      "generatedAt": "2026-12-19T12:15:00.000Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

### 10.2. Consultar detalle de outfit

**Método:** `GET` | **Endpoint:** `/api/v1/outfits/:id` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": {
    "id": "500",
    "rootOutfitId": "500",
    "parentOutfitId": null,
    "versionNumber": 1,
    "isCurrentVersion": false,
    "origin": "stylist",
    "name": "Minimalista urbano",
    "explanation": "La combinación mantiene una paleta neutra.",
    "compatibilityScore": 87.5,
    "isFavorite": true,
    "generatedAt": "2026-12-19T12:00:00.000Z",
    "currentRating": {
      "id": "900",
      "score": 4,
      "liked": true,
      "comment": "Me gusta la combinación.",
      "reasons": [
        { "reasonId": "1", "code": "like_combination", "outfitElementId": null }
      ],
      "ratedAt": "2026-12-19T12:10:00.000Z"
    },
    "elements": [
      {
        "id": "700",
        "type": "wardrobe_garment",
        "role": "upper_body",
        "position": 1,
        "garment": {
          "id": "100",
          "name": "Blusa blanca",
          "status": "available",
          "isDeleted": false,
          "imageUrl": "/api/v1/garments/100/image"
        }
      },
      {
        "id": "701",
        "type": "external_suggestion",
        "role": "footwear",
        "position": 2,
        "productSnapshot": {
          "name": "Zapatillas blancas",
          "brand": "Marca de ejemplo",
          "store": "Tienda de ejemplo",
          "priceAtRecommendation": 129.90,
          "currency": "PEN",
          "imageUrl": "/api/v1/outfit-elements/701/image",
          "originalUrl": "https://example.com/product"
        },
        "availability": "unknown"
      }
    ]
  }
}
```

- Cuando una prenda propia de un outfit histórico fue marcada `unavailable` o eliminada lógicamente (`isDeleted: true`), el elemento se conserva en el historial y el frontend muestra una advertencia clara al usuario.
- A partir de la Etapa 9, `GET /api/v1/outfits/:id` devuelve también `occasion`, `versionsCount` y `currentRating` (con `reasons`, o `null` si esa versión aún no ha sido valorada).

### 10.3. Consultar imagen snapshot privada de un elemento de outfit

**Método:** `GET` | **Endpoint:** `/api/v1/outfit-elements/:id/image` | **Autenticación:** Requerida.

- Verifica sesión activa, pertenencia del elemento a un outfit de la usuaria y existencia de `archivo_snapshot_id` (`404 RESOURCE_NOT_FOUND` si no existe, no tiene snapshot visual o pertenece a otra cuenta).
- Respuesta `200 OK`: contenido binario con `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` y `Content-Disposition: inline`.

### 10.4. Marcar o quitar favorito

**Método:** `PATCH` | **Endpoint:** `/api/v1/outfits/:id/favorite` | **Autenticación:** Requerida (requiere CSRF).

Solicitud: `{ "isFavorite": true }`.

Respuesta `200 OK`: `{ "data": { "id": "500", "isFavorite": true } }`. Quitar favorito nunca elimina el outfit del historial.

### 10.5. Editar elementos de un outfit (creación de nueva versión)

**Método:** `PATCH` | **Endpoint:** `/api/v1/outfits/:id/elements` | **Autenticación:** Requerida (requiere CSRF).

Permite **agregar (`add`), eliminar (`remove`), reemplazar (`replace`) y reordenar (`reorder`)** elementos tomando como base cualquier versión de la cadena (`:id`, vigente o histórica) perteneciente a la usuaria. **No sobrescribe ninguna versión existente:** crea y persiste una **nueva versión** con `versionNumber = MAX(numero_version) + 1` de la cadena, `parentOutfitId = :id` y `rootOutfitId` igual a la raíz original (por ejemplo, si existen V1, V2 y V3 y la usuaria edita V1, se crea V4 conservando intactas V1, V2 y V3).

Solicitud:

```json
{
  "name": "Minimalista urbano con botines",
  "operations": [
    {
      "action": "replace",
      "elementId": "701",
      "newGarmentId": "145"
    },
    {
      "action": "add",
      "garmentId": "160",
      "position": 4
    },
    {
      "action": "remove",
      "elementId": "702"
    },
    {
      "action": "reorder",
      "elementOrder": [
        { "ref": "700", "position": 1 },
        { "ref": "replaced:701", "position": 2 },
        { "ref": "added:160", "position": 3 }
      ]
    }
  ]
}
```

Respuesta `201 Created`: devuelve la nueva versión creada completa (misma estructura que `GET /api/v1/outfits/:id`), con:
- `id` nuevo, `rootOutfitId` de la cadena original, `parentOutfitId` igual al `:id` editado, `versionNumber = MAX(numero_version) + 1` e `isCurrentVersion: true`.
- **`explanation: null`** y **`compatibilityScore: null`** (nunca se copian la explicación ni la puntuación de la versión anterior; podrán recalcularse mediante una nueva evaluación del motor cuando corresponda).
- **`isFavorite`** heredado del valor `es_favorito` de la versión `:id` desde la cual se inició la edición.

Reglas de validación y atomicidad:

- `operations` es obligatorio y **no puede estar vacío** (`422 VALIDATION_ERROR`).
- Verifica que el outfit `:id` pertenezca a la usuaria (`404 RESOURCE_NOT_FOUND` si no existe o es de otra cuenta).
- **Pertenencia de elementos:** todo `elementId` referenciado en `replace`, `remove` o `reorder` debe pertenecer exactamente al outfit `:id` (nunca a otro outfit; si no, `422 VALIDATION_ERROR`).
- **Derivación obligatoria de rol:** el backend deriva obligatoriamente el `rol` de toda prenda propia (`garmentId` / `newGarmentId`) desde `categorias_prenda.rol_outfit`. El frontend no puede imponer un rol distinto enviando `role`.
- **Prohibición de duplicados y conflictos:** se rechazan prendas duplicadas (`garmentId`) dentro de la misma versión resultante y operaciones contradictorias sobre un mismo `elementId` (por ejemplo, `replace` y `remove` sobre el mismo elemento) con `422 VALIDATION_ERROR`.
- Valida que **todas** las prendas propias resultantes de la nueva versión (tanto agregadas/reemplazos como heredadas de la versión editada) pertenezcan a la usuaria (`404` si una prenda nueva es inexistente o ajena), estén activas y `available` (`422 GARMENT_UNAVAILABLE` si alguna prenda nueva o heredada está eliminada o `unavailable` y no se reemplazó).
- Verifica que la composición final cumpla las **restricciones estructurales mínimas** (`422 INVALID_OUTFIT_STRUCTURE` si no).
- Mantiene la clasificación `external_suggestion` y sus snapshots en los elementos externos conservados sin convertirlos nunca en prendas propias.
- Ejecuta toda la operación de forma **atómica dentro de una transacción**, bloqueando primero la fila raíz de la cadena con `SELECT ... FOR UPDATE` y después las prendas resultantes en orden determinista (`ORDER BY id ASC FOR SHARE OF p`) antes de calcular `MAX(numero_version) + 1`, desmarcar la versión vigente previa (`es_version_vigente = FALSE`), insertar la nueva versión e insertar sus elementos. *(Errores sintácticos/Zod o intentos de enviar `role` devuelven `400 VALIDATION_ERROR`; violaciones de reglas de dominio devuelven `422`.)*

### 10.6. Consultar catálogo de motivos de valoración

**Método:** `GET` | **Endpoint:** `/api/v1/rating-reasons` | **Autenticación:** Requerida.

Respuesta `200 OK`:

```json
{
  "data": [
    { "id": "1", "code": "like_combination", "name": "Me gusta la combinación", "polarity": "positive" },
    { "id": "3", "code": "not_my_style", "name": "No representa mi estilo", "polarity": "negative" },
    { "id": "7", "code": "dislike_item", "name": "No me gusta una de las prendas", "polarity": "negative" }
  ]
}
```

### 10.7. Consultar valoración actual de un outfit

**Método:** `GET` | **Endpoint:** `/api/v1/outfits/:id/ratings` | **Autenticación:** Requerida.

Respuesta `200 OK`: devuelve la valoración vigente del outfit con sus motivos (o `{ "data": null }` si todavía no ha sido valorado). Devuelve `404 RESOURCE_NOT_FOUND` si el outfit no existe o es de otra cuenta.

### 10.8. Registrar o actualizar valoración de un outfit

**Método:** `PUT` | **Endpoint:** `/api/v1/outfits/:id/ratings` | **Autenticación:** Requerida (requiere CSRF).

Solicitud:

```json
{
  "score": 4,
  "liked": true,
  "comment": "Me gusta la combinación.",
  "reasons": [
    { "reasonId": "1" },
    { "reasonId": "7", "outfitElementId": "701" }
  ]
}
```

Respuesta `200 OK`: devuelve la valoración vigente con su lista de motivos registrados.

Reglas: `score` entero obligatorio `1..5`; `liked` booleano obligatorio (validado independientemente de `score`); `comment` opcional de máximo `500` caracteres normalizado con `trim()`; `reasons` arreglo opcional sin duplicados (`422 VALIDATION_ERROR`); cada `reasonId` debe existir y estar activo (`422`); `outfitElementId` está permitido **exclusivamente** para el motivo `dislike_item` y debe pertenecer exactamente a esta versión `:id` (`422`). Dentro de la misma transacción (bloqueando `perfiles_estilo` con `FOR UPDATE`), recalcula de forma determinista e idempotente `preferencias_inferidas` desde las últimas 100 valoraciones (`k = 6`, `[0.10, 0.90]`) sin sobrescribir `preferencias_declaradas` ni modificar el motor difuso v1.1.

---

## 11. Avatar y medidas corporales (opcionales — Etapa 11 / `M7`)

Módulo completamente opcional implementado en `backend/src/modules/avatar/` sobre las tablas existentes `avatares` y `medidas_corporales`. Ninguna funcionalidad de `M1`–`M6` depende de que existan avatar personalizado ni medidas corporales. Todos los endpoints requieren sesión activa (`requireAuth`), derivan el propietario exclusivamente de `req.session.userId` (rechazando `userId` en el cuerpo vía Zod `.strict()`), exigen token CSRF válido en `PUT`/`DELETE` y no exponen IDs internos, rutas físicas ni claves de almacenamiento.

### 11.1 `GET /api/v1/avatar`

Consulta la configuración actual del avatar del usuario autenticado. Si no existe registro en `avatares`, responde `200 OK` con el estado inicial por defecto **sin insertar filas**:

```json
{
  "data": {
    "type": "generic",
    "configuration": {},
    "isDefault": true,
    "updatedAt": null
  }
}
```

Cuando existe registro persistido, `isDefault` es `false` y `updatedAt` devuelve la marca temporal ISO 8601 UTC (`fecha_actualizacion`).

### 11.2 `PUT /api/v1/avatar` *(requiere CSRF)*

Crea o actualiza el avatar del usuario (`type`: `"generic"` | `"custom"`). El avatar `"custom"` es **paramétrico 2D (SVG)**; no se admiten fotografías subidas, generación de imágenes con IA ni servicios externos.

Catálogos cerrados admitidos dentro de `configuration` (todos opcionales individualmente; un avatar `"custom"` debe incluir **al menos un atributo configurado**):

| Clave | Valores permitidos |
|---|---|
| `skinTone` | `porcelain`, `fair`, `light`, `medium`, `tan`, `deep`, `rich` |
| `hairStyle` | `short`, `bob`, `medium_straight`, `long_straight`, `wavy`, `curly`, `braids`, `bun`, `ponytail`, `bald` |
| `hairColor` | `black`, `dark_brown`, `brown`, `auburn`, `blonde`, `platinum`, `gray`, `pastel_lavender` |
| `faceShape` | `oval`, `round`, `heart`, `square`, `oblong` |
| `bodyProportions` | `petite`, `straight`, `balanced`, `curvy`, `athletic` |
| `approximateHeight` | `short`, `average`, `tall` *(escala visual 2D independiente de la altura corporal en cm)* |
| `accessories` | Arreglo de máximo `3` elementos sin duplicados: `glasses`, `sunglasses`, `earrings`, `necklace`, `headband` |

Reglas:
- Validación estricta (`.strict()`): rechaza claves desconocidas, tipos inválidos, valores fuera de catálogo, duplicados en `accessories` y configuración `"custom"` vacía (`400 VALIDATION_ERROR`).
- Cuando `type = "generic"`, el backend guarda `configuration = {}` independientemente de la configuración enviada.

### 11.3 `DELETE /api/v1/avatar` *(requiere CSRF)*

Elimina el registro del avatar en `avatares` y devuelve `204 No Content` (operación idempotente). Un `GET /api/v1/avatar` posterior devuelve el maniquí genérico por defecto (`isDefault: true`, `updatedAt: null`).

### 11.4 `GET /api/v1/profile/measurements`

Consulta las medidas corporales privadas del usuario autenticado. Si no existe registro en `medidas_corporales`, responde `200 OK` **sin insertar filas**:

```json
{
  "data": {
    "height": null,
    "otherMeasurements": {},
    "updatedAt": null
  }
}
```

### 11.5 `PUT /api/v1/profile/measurements` *(requiere CSRF)*

Crea o actualiza de forma atómica (`INSERT ... ON CONFLICT DO UPDATE`) las medidas corporales privadas opcionales:

| Campo | Ubicación | Unidad | Rango permitido |
|---|---|---|---|
| `height` | Raíz (`altura`) | `cm` | `50`–`260` |
| `bust` | `otherMeasurements.bust` | `cm` | `50`–`180` |
| `waist` | `otherMeasurements.waist` | `cm` | `40`–`170` |
| `hips` | `otherMeasurements.hips` | `cm` | `50`–`190` |
| `shoulders` | `otherMeasurements.shoulders` | `cm` | `25`–`75` |
| `inseam` | `otherMeasurements.inseam` | `cm` | `40`–`120` |
| `shoeSize` | `otherMeasurements.shoeSize` | `EU` | `30`–`50` |

Semántica de actualización parcial y validación:
- Campo omitido: conserva el valor almacenado.
- Campo enviado como `null`: elimina únicamente ese valor (en `otherMeasurements`, remueve la clave del JSONB).
- Campo con número finito válido dentro de rango: lo crea o actualiza.
- `otherMeasurements` omitido o enviado como `{}`: conserva todas las medidas existentes en `otras_medidas`.
- Validación estricta (`.strict()`): rechaza cuerpo vacío `{}`, claves desconocidas, valores no numéricos, `NaN`, infinitos y valores fuera de rango (`400 VALIDATION_ERROR`).
- **Privacidad estricta:** las medidas corporales nunca se exponen en `GET /api/v1/users/me`, `GET /api/v1/profile` ni respuestas del estilista, nunca se envían a Gemini, `M5`, `M6` ni proveedores externos, no contaminan `preferencias_inferidas` y no se persisten en `localStorage` ni `sessionStorage`.

### 11.6 `DELETE /api/v1/profile/measurements` *(requiere CSRF)*

Elimina el registro de `medidas_corporales` del usuario autenticado y devuelve `204 No Content` (operación idempotente).

---

## 12. Códigos de estado HTTP y códigos de error de aplicación

| Código HTTP | Uso principal |
|---|---|
| `200` | Operación exitosa con respuesta |
| `201` | Recurso o nueva versión de outfit creada |
| `204` | Operación exitosa sin contenido |
| `400` | Solicitud mal formada |
| `401` | Sesión inexistente, expirada, cuenta inactiva o credenciales inválidas |
| `403` | Operación prohibida sobre recurso compartido conocido o fallo de token CSRF |
| `404` | Recurso inexistente o perteneciente a otro usuario (sin revelar existencia) |
| `409` | Conflicto (correo duplicado, subcategoría duplicada, archivo ya asociado) |
| `413` | Fotografía excede el límite de 5 MB |
| `415` | Tipo de archivo no permitido (incluido SVG) |
| `422` | Error de validación de reglas de negocio (armario insuficiente, estructura inválida) |
| `429` | Límite de solicitudes excedido (*rate limiting*) |
| `500` | Error interno controlado |
| `503` | Proveedor externo o base de datos temporalmente no disponible |

Códigos de error estables (`error.code`): `VALIDATION_ERROR`, `INVALID_CREDENTIALS`, `EMAIL_ALREADY_EXISTS`, `UNAUTHENTICATED`, `CSRF_TOKEN_INVALID`, `FORBIDDEN`, `RESOURCE_NOT_FOUND`, `CATEGORY_NOT_FOUND`, `SUBCATEGORY_ALREADY_EXISTS`, `INVALID_SUBCATEGORY`, `UPLOAD_NOT_AVAILABLE`, `GARMENT_UNAVAILABLE`, `INSUFFICIENT_WARDROBE`, `INVALID_OUTFIT_STRUCTURE`, `FILE_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `IMAGE_UPLOAD_FAILED`, `IMAGE_ANALYSIS_FAILED`, `STYLIST_GENERATION_FAILED`, `EXTERNAL_PROVIDER_UNAVAILABLE`, `RATE_LIMIT_EXCEEDED`, `INTERNAL_ERROR`.

---

## 13. Correspondencia API — PostgreSQL (`05_modelo_datos.md`)

| Recurso API | Tablas principales en PostgreSQL |
|---|---|
| Salud | Comprobación de conexión PostgreSQL |
| Sesiones / CSRF | `sesiones` (`connect-pg-simple`) |
| Usuarios | `usuarios` |
| Perfil | `perfiles_estilo` |
| Cuestionario | `preguntas_cuestionario`, `opciones_cuestionario`, `envios_cuestionario`, `respuestas_cuestionario` |
| Categorías y subcategorías | `categorias_prenda`, `subcategorias_prenda` |
| Imágenes / Archivos temporales | `archivos_subidos` |
| Armario | `prendas` |
| Solicitudes | `solicitudes_outfit` |
| Outfits y versiones | `outfits`, `outfit_elementos` |
| Valoraciones y motivos | `valoraciones_outfit`, `motivos_valoracion`, `valoracion_motivos` |
| Avatar y medidas | `avatares`, `medidas_corporales` |

---

**Fin del Documento 07.**
