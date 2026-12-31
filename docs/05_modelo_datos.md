# ClawSET — Documento de diseño del modelo de datos

**Archivo:** `docs/05_modelo_datos.md`  
**Versión:** 3.0  
**Base de datos:** PostgreSQL (15+)  
**Estado:** Diseño relacional consolidado y validado

---

## 1. Objetivo

Definir cómo se organizará y almacenará la información de ClawSET en PostgreSQL.

El modelo de datos debe permitir:

- Registrar usuarios, gestionar sesiones persistidas en PostgreSQL y aplicar desactivación lógica de cuentas.
- Guardar perfiles de estilo diferenciando explícitamente preferencias declaradas e inferidas.
- Almacenar el historial de envíos y respuestas del cuestionario inicial (omitible), identificando el envío vigente.
- Administrar el armario digital y controlar archivos temporales e imágenes privadas.
- Clasificar prendas mediante siete categorías principales fijas (con `rol_outfit`) y subcategorías predeterminadas o personalizadas.
- Registrar solicitudes realizadas al estilista.
- Guardar los outfits generados, conservar su historial completo y gestionar ediciones mediante versiones sin sobrescribir la composición histórica.
- Diferenciar las prendas propias de las sugerencias de productos externos y conservar sus snapshots descriptivos y visuales permitidos.
- Registrar valoraciones y motivos (generales o asociados a un elemento concreto) para ajustar progresivamente preferencias inferidas.
- Almacenar información opcional del avatar y medidas corporales.

El modelo debe garantizar integridad referencial, aislamiento relacional entre usuarios y evolución ordenada sin reconstruir su estructura base.

## 2. Principios del modelo

### 2.1. Separación de responsabilidades

Cada tabla representa una entidad o relación específica sin duplicar responsabilidades ni crear restricciones redundantes.

### 2.2. Integridad referencial y aislamiento entre usuarios

Las claves primarias, claves foráneas compuestas y restricciones `CHECK` garantizan no solo la existencia de registros relacionados, sino también que **los datos de un usuario no puedan relacionarse con registros pertenecientes a otro usuario** a nivel de base de datos, complementando la validación obligatoria del backend.

### 2.3. Convenciones técnicas de PostgreSQL e idioma

- **Instantes de tiempo:** todas las columnas de fecha y hora utilizan `TIMESTAMPTZ` (`TIMESTAMP WITH TIME ZONE`) y se serializan en UTC (ISO 8601) hacia la API.
- **Identificadores primarios:** `BIGINT GENERATED ALWAYS AS IDENTITY` (enviados como cadenas de texto en JSON para evitar pérdida de precisión en JavaScript).
- **Valores internos (enums, estados y roles):** se almacenan en **inglés** (`snake_case`) tanto en PostgreSQL como en la API, mientras que las etiquetas visibles en la interfaz se presentan en **español** (ver Sección 16).

### 2.4. Separación entre armario y productos externos

Una prenda del armario representa un artículo que el usuario posee y ha registrado en `prendas`.

Una sugerencia externa representa un producto proveniente de una tienda o catálogo externo. Nunca se inserta automáticamente en `prendas`.

### 2.5. Historial permanente y edición versionada de outfits

Todos los outfits generados correctamente se conservan en el historial. Marcar o quitar como favorito (`es_favorito`) nunca elimina el outfit del historial.

Cuando un usuario edita un outfit, se crea una **nueva versión** en `outfits` enlazada a la misma cadena de versiones, conservando intacta la versión anterior y sus elementos históricos.

### 2.6. Personalización vs. entrenamiento de modelos

Guardar respuestas del cuestionario, solicitudes y valoraciones no entrena automáticamente un modelo de IA. La personalización se implementa en el backend y el motor de inteligencia mediante reglas controladas que actualizan únicamente `preferencias_inferidas`.

---

## 3. Entidades principales

El modelo contempla las siguientes **19 entidades**:

1. `usuarios`
2. `sesiones` *(persistencia de sesiones gestionada mediante `connect-pg-simple`)*
3. `perfiles_estilo`
4. `preguntas_cuestionario`
5. `opciones_cuestionario`
6. `envios_cuestionario`
7. `respuestas_cuestionario`
8. `categorias_prenda`
9. `subcategorias_prenda`
10. `archivos_subidos`
11. `prendas`
12. `solicitudes_outfit`
13. `outfits`
14. `outfit_elementos`
15. `valoraciones_outfit`
16. `motivos_valoracion`
17. `valoracion_motivos`
18. `avatares`
19. `medidas_corporales`

*(Nota de alcance: no se incluye tabla ni columnas de recuperación de contraseña porque dicha funcionalidad queda fuera del MVP y del plan actual.)*

---

## 4. Usuarios y sesiones

### 4.1. Usuarios

**Tabla:** `usuarios`

Almacena la información principal de las cuentas.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `nombre` | `VARCHAR(100)` | `NOT NULL` |
| `apellido` | `VARCHAR(100)` | `NOT NULL` |
| `correo` | `VARCHAR(255)` | `NOT NULL` (normalizado a minúsculas en backend) |
| `password_hash` | `TEXT` | `NOT NULL` — Hash seguro (Argon2id o bcrypt) |
| `estado` | `VARCHAR(20)` | `NOT NULL DEFAULT 'active' CHECK (estado IN ('active', 'deactivated', 'blocked'))` |
| `fecha_desactivacion` | `TIMESTAMPTZ` | `NULL` — Instante de eliminación lógica de cuenta |
| `fecha_registro` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones e índices clave:**

- Índice único case-insensitive sobre correo: `CREATE UNIQUE INDEX uq_usuarios_correo_lower ON usuarios (LOWER(correo));`
- Consistencia de desactivación lógica:
  `CHECK ((estado = 'deactivated' AND fecha_desactivacion IS NOT NULL) OR (estado <> 'deactivated' AND fecha_desactivacion IS NULL))`

**Reglas de negocio y eliminación lógica:**

- El correo es único sin distinguir mayúsculas ni minúsculas; el backend normaliza el correo (`trim().toLowerCase()`) antes de validar, consultar o insertar.
- **Unicidad sobre cuentas desactivadas:** el índice único `uq_usuarios_correo_lower` aplica sobre **todas las cuentas, incluidas las desactivadas (`deactivated`)**. Por tanto, mientras esta restricción permanezca vigente, un correo perteneciente a una cuenta desactivada no podrá utilizarse para registrar una nueva cuenta (`409 EMAIL_ALREADY_EXISTS`).
- La contraseña nunca se almacena en texto plano.
- **Eliminación lógica de cuenta:** cuando un usuario elimina su cuenta, `estado` cambia a `deactivated` y se registra `fecha_desactivacion`. No se realiza borrado físico indiscriminado en cascada, conservando trazabilidad de los registros relacionados. Al desactivar la cuenta, el backend invalida todas las sesiones activas del usuario en `sesiones` e impide futuros inicios de sesión y cualquier acceso a recursos o imágenes privadas. El middleware de autenticación debe consultar el estado actual en PostgreSQL (no confiar únicamente en un estado guardado en `req.session`).
- **Pendiente posterior:** las políticas legales de retención, anonimización o purga definitiva de datos de cuentas desactivadas se definirán posteriormente.

### 4.2. Sesiones

**Tabla:** `sesiones` *(administrada mediante `connect-pg-simple` con `tableName: 'sesiones'` y `createTableIfMissing: false`)*

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `sid` | `VARCHAR` | `PRIMARY KEY` — Identificador de sesión |
| `sess` | `JSON` | `NOT NULL` — Payload de sesión de `express-session` (incluye `cookie`, `userId` como cadena de texto cuando está autenticado y el secreto/token CSRF de la sesión) |
| `expire` | `TIMESTAMPTZ` | `NOT NULL` — Instante de expiración |

**Índices requeridos:**

- `CREATE INDEX idx_sesiones_expire ON sesiones (expire);`
- `CREATE INDEX idx_sesiones_user_id ON sesiones ((sess->>'userId'));` *(índice funcional para invalidar eficientemente todas las sesiones de una cuenta)*

**Compatibilidad con `connect-pg-simple` y separación de responsabilidades:**

- El esquema (`sid VARCHAR PRIMARY KEY`, `sess JSON NOT NULL`, `expire TIMESTAMPTZ NOT NULL`) es totalmente compatible con las consultas SQL estándar de `connect-pg-simple` (`to_timestamp(...)` y comparaciones con `NOW()`). La tabla se crea y mantiene mediante las migraciones de la Etapa 2, configurando `createTableIfMissing: false` en `connect-pg-simple`.
- **`connect-pg-simple`:** gestiona la lectura, escritura, actualización de expiración y depuración periódica de sesiones vencidas en PostgreSQL. No se implementa un store de sesiones manual.
- **Backend (Express + `express-session`):** configura cookies seguras (`HttpOnly`, `Secure` en producción, `SameSite`), regenera el `sid` al registrar e iniciar sesión (prevención de *Session Fixation*, requiriendo que el frontend obtenga un nuevo token CSRF asociado a la nueva sesión), destruye la sesión en logout, consulta en PostgreSQL que `usuarios.estado = 'active'` en cada solicitud autenticada y elimina todas las sesiones de una cuenta al desactivarla o bloquearla mediante:
  ```sql
  DELETE FROM sesiones WHERE (sess->>'userId') = $1;
  ```
  *(pasando el `usuario_id` serializado como cadena de texto, consistente con `sess.userId`).*

---

## 5. Perfil de estilo

**Tabla:** `perfiles_estilo`

Almacena el perfil de estilo actual de cada usuario separando físicamente preferencias declaradas e inferidas.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL UNIQUE REFERENCES usuarios(id)` |
| `estilo_principal` | `VARCHAR(100)` | `NULL` — Estilo predominante (puede ser nulo si omitió el cuestionario) |
| `estilos_secundarios` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` |
| `preferencias_declaradas` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` — Preferencias expresadas por el usuario |
| `preferencias_inferidas` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` — Preferencias estimadas por reglas a partir de interacciones |
| `cuestionario_estado` | `VARCHAR(20)` | `NOT NULL DEFAULT 'pending' CHECK (cuestionario_estado IN ('pending', 'skipped', 'completed'))` |
| `version_perfil` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK (version_perfil >= 1)` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Reglas:**

- Cada usuario tiene un único perfil actual (`1:1`), creado al registrarse con `cuestionario_estado = 'pending'`.
- El cuestionario es **omitible durante el onboarding**: si el usuario lo omite, `cuestionario_estado` pasa a `'skipped'`; cuando lo completa, pasa a `'completed'`.
- `preferencias_declaradas` y `preferencias_inferidas` se almacenan en columnas separadas para garantizar que las ediciones manuales del usuario y los ajustes automáticos del motor nunca se sobrescriban mutuamente.
- Los valores almacenados representan preferencias de estilo personalizables, nunca características personales objetivas.

---

## 6. Cuestionario inicial e historial de envíos

El cuestionario es omitible durante el onboarding y puede responderse nuevamente en cualquier momento conservando el historial completo de envíos.

### 6.1. Preguntas

**Tabla:** `preguntas_cuestionario`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `codigo` | `VARCHAR(80)` | `NOT NULL` — Identificador interno en inglés (`UNIQUE (version_cuestionario, codigo)` para permitir versiones inmutables v1, v2+) |
| `enunciado` | `TEXT` | `NOT NULL` — Texto mostrado en interfaz (español) |
| `tipo_respuesta` | `VARCHAR(30)` | `NOT NULL CHECK (tipo_respuesta IN ('single_choice', 'multiple_choice', 'free_text', 'scale'))` |
| `orden` | `INTEGER` | `NOT NULL DEFAULT 1` |
| `activa` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `version_cuestionario` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK (version_cuestionario >= 1)` |

**Restricción clave (migración `0008`):** `UNIQUE (version_cuestionario, codigo)`. Las preguntas y opciones de una versión publicada son inmutables; cualquier cambio futuro se publica como una nueva versión sin sobrescribir el catálogo histórico.

**Catálogo inicial v1 (11 preguntas en orden, sembradas en `0008_seed_questionnaire_v1.js`):**

1. `main_style` (`single_choice`, obligatoria) — catálogo de 10 estilos (`casual`, `minimalist`, `classic`, `elegant`, `romantic`, `streetwear`, `sporty`, `bohemian`, `edgy`, `preppy`) → `estilo_principal`.
2. `secondary_styles` (`multiple_choice`, opcional, máx. 4) — mismo catálogo de 10 estilos → `estilos_secundarios`.
3. `desired_feelings` (`multiple_choice`, opcional, 8 opciones) → `preferencias_declaradas.desiredFeelings`.
4. `preferred_colors` (`multiple_choice`, opcional, 12 colores) → `preferencias_declaradas.preferredColors`.
5. `avoided_colors` (`multiple_choice`, opcional, 12 colores) → `preferencias_declaradas.avoidedColors`.
6. `avoided_styles` (`multiple_choice`, opcional, 10 estilos) → `preferencias_declaradas.avoidedStyles`.
7. `comfort_level` (`single_choice`, opcional, 3 niveles: `high`, `medium`, `low`) → `preferencias_declaradas.comfortLevel`.
8. `preferred_fits` (`multiple_choice`, opcional, máx. 5, 10 opciones) → `preferencias_declaradas.preferredFits`.
9. `avoided_details` (`free_text`, opcional, máx. 300 caracteres) → `preferencias_declaradas.avoidedDetails`.
10. `frequent_occasions` (`multiple_choice`, opcional, 7 ocasiones) → `preferencias_declaradas.frequentOccasions`.
11. `style_goal` (`free_text`, opcional, máx. 300 caracteres) → `preferencias_declaradas.styleGoal`.

### 6.2. Opciones

**Tabla:** `opciones_cuestionario`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `pregunta_id` | `BIGINT` | `NOT NULL REFERENCES preguntas_cuestionario(id)` |
| `texto` | `VARCHAR(255)` | `NOT NULL` — Etiqueta presentada en español |
| `valor` | `VARCHAR(100)` | `NOT NULL` — Valor interno en inglés (`snake_case`) |
| `orden` | `INTEGER` | `NOT NULL DEFAULT 1` |

**Restricciones clave:**
- `UNIQUE (id, pregunta_id)` (habilita clave foránea compuesta desde `respuestas_cuestionario` para impedir opciones de otra pregunta).
- `UNIQUE (pregunta_id, valor)` *(incorporada en la migración `0008`)* para garantizar unicidad de valores por pregunta e idempotencia del catálogo.

### 6.3. Envíos del cuestionario (historial y envío vigente)

**Tabla:** `envios_cuestionario`

Agrupa de manera individual cada vez que un usuario completa o actualiza el cuestionario.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL REFERENCES usuarios(id)` |
| `version_cuestionario` | `INTEGER` | `NOT NULL CHECK (version_cuestionario >= 1)` |
| `es_vigente` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `fecha_envio` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones e índices clave:**

- `UNIQUE (id, usuario_id)` (permite aislamiento relacional desde `respuestas_cuestionario`).
- Índice único parcial de envío vigente:
  `CREATE UNIQUE INDEX uq_envios_cuestionario_vigente ON envios_cuestionario (usuario_id) WHERE es_vigente = TRUE;`

### 6.4. Respuestas del cuestionario

**Tabla:** `respuestas_cuestionario`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `envio_id` | `BIGINT` | `NOT NULL` |
| `usuario_id` | `BIGINT` | `NOT NULL` |
| `pregunta_id` | `BIGINT` | `NOT NULL REFERENCES preguntas_cuestionario(id)` |
| `opcion_id` | `BIGINT` | `NULL` |
| `respuesta_texto` | `TEXT` | `NULL` |
| `pregunta_snapshot` | `JSONB` | `NULL` *(migración `0008`)* — Snapshot inmutable `{ code, statement, type, order }` al momento del envío |
| `opcion_snapshot` | `JSONB` | `NULL` *(migración `0008`)* — Snapshot inmutable `{ value, label }` cuando aplica opción |
| `fecha_respuesta` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones clave:**

- FK compuesta de aislamiento: `FOREIGN KEY (envio_id, usuario_id) REFERENCES envios_cuestionario (id, usuario_id)`.
- FK compuesta de coherencia pregunta-opción: `FOREIGN KEY (opcion_id, pregunta_id) REFERENCES opciones_cuestionario (id, pregunta_id)`.
- `CHECK (opcion_id IS NOT NULL OR (respuesta_texto IS NOT NULL AND LENGTH(TRIM(respuesta_texto)) > 0))`.

**Reglas:**

- Al enviar nuevas respuestas, dentro de una transacción el backend bloquea `perfiles_estilo` con `SELECT ... FOR UPDATE`, marca el envío anterior del usuario con `es_vigente = FALSE`, crea un nuevo registro en `envios_cuestionario` con `es_vigente = TRUE`, inserta las respuestas con sus snapshots históricos ligadas al nuevo `envio_id` y recalcula `perfiles_estilo` (`estilo_principal`, `estilos_secundarios`, las 9 claves administradas de `preferencias_declaradas`, `cuestionario_estado = 'completed'` y `version_perfil = version_perfil + 1`) conservando claves ajenas a M2 y sin alterar `preferencias_inferidas`.
- Nunca se sobrescriben ni eliminan las respuestas de envíos anteriores.

---

## 7. Categorías y subcategorías de prendas

### 7.1. Categorías principales fijas

**Tabla:** `categorias_prenda`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `codigo` | `VARCHAR(50)` | `NOT NULL UNIQUE` — Identificador interno en inglés |
| `nombre` | `VARCHAR(100)` | `NOT NULL UNIQUE` — Nombre visible en interfaz (español) |
| `rol_outfit` | `VARCHAR(30)` | `NOT NULL CHECK (rol_outfit IN ('upper_body', 'lower_body', 'full_body', 'outerwear', 'footwear', 'accessory'))` |
| `descripcion` | `TEXT` | `NULL` |
| `activa` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |

Las **siete categorías principales son fijas** y están controladas exclusivamente por ClawSET. Los usuarios no pueden crear, editar ni eliminar categorías principales.

| # | `codigo` (interno) | `nombre` (interfaz español) | `rol_outfit` |
|---|---|---|---|
| 1 | `tops_blouses` | Polos y blusas | `upper_body` |
| 2 | `pants_jeans` | Pantalones y jeans | `lower_body` |
| 3 | `skirts_shorts` | Faldas y shorts | `lower_body` |
| 4 | `dresses_jumpsuits` | Vestidos y enterizos | `full_body` |
| 5 | `jackets_coats` | Chaquetas y abrigos | `outerwear` |
| 6 | `footwear` | Calzado | `footwear` |
| 7 | `accessories` | Accesorios | `accessory` |

El campo `rol_outfit` permite que el motor de inteligencia verifique la validez estructural de un outfit sin depender de nombres de categorías escritos directamente en código.

### 7.2. Subcategorías

**Tabla:** `subcategorias_prenda`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `categoria_id` | `BIGINT` | `NOT NULL REFERENCES categorias_prenda(id)` |
| `usuario_id` | `BIGINT` | `NULL REFERENCES usuarios(id)` — Propietario si es personalizada |
| `nombre` | `VARCHAR(100)` | `NOT NULL` |
| `es_predeterminada` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `activa` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |

**Restricciones e índices clave:**

- `UNIQUE (id, categoria_id)` (habilita FK compuesta desde `prendas` para impedir asignar una subcategoría de otra categoría principal).
- Coherencia predeterminada vs. personalizada:
  `CHECK ((es_predeterminada = TRUE AND usuario_id IS NULL) OR (es_predeterminada = FALSE AND usuario_id IS NOT NULL))`
- Unicidad parcial sin conflictos con `NULL` ni mayúsculas/minúsculas:
  - Predeterminadas: `CREATE UNIQUE INDEX uq_subcat_default ON subcategorias_prenda (categoria_id, LOWER(nombre)) WHERE es_predeterminada = TRUE AND activa = TRUE;`
  - Personalizadas: `CREATE UNIQUE INDEX uq_subcat_custom ON subcategorias_prenda (categoria_id, usuario_id, LOWER(nombre)) WHERE es_predeterminada = FALSE AND activa = TRUE;`

**Reglas:**

- Los usuarios solo pueden crear, editar o desactivar/eliminar **subcategorías personalizadas** dentro de las siete categorías principales existentes.
- Las subcategorías predeterminadas son compartidas y no pueden modificarse ni eliminarse por usuarios (`403 FORBIDDEN`).
- Ningún usuario puede ver, usar, editar ni eliminar subcategorías personalizadas de otra cuenta (`404 RESOURCE_NOT_FOUND`).

---

## 8. Archivos temporales e imágenes y prendas del armario digital

### 8.1. Archivos subidos y temporales

**Tabla:** `archivos_subidos`

Controla la propiedad, ciclo de vida y expiración de los archivos de imagen almacenados en el servicio privado de almacenamiento (no se guardan binarios en PostgreSQL).

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL REFERENCES usuarios(id)` |
| `storage_key` | `TEXT` | `NOT NULL UNIQUE` — Clave interna opaca (nunca ruta física expuesta) |
| `proposito` | `VARCHAR(30)` | `NOT NULL CHECK (proposito IN ('garment_image', 'external_snapshot'))` |
| `mime_type` | `VARCHAR(30)` | `NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp'))` |
| `tamano_bytes` | `INTEGER` | `NOT NULL CHECK (tamano_bytes > 0 AND tamano_bytes <= 5242880)` — Límite estricto de 5 MB |
| `estado` | `VARCHAR(20)` | `NOT NULL DEFAULT 'temporary' CHECK (estado IN ('temporary', 'attached', 'expired', 'deleted'))` |
| `atributos_ia_preliminares` | `JSONB` | `NULL` — Resultado del análisis visual antes de confirmar la prenda |
| `entidad_tipo` | `VARCHAR(30)` | `NULL CHECK (entidad_tipo IS NULL OR entidad_tipo IN ('garment', 'outfit_element'))` |
| `entidad_id` | `BIGINT` | `NULL` — Identificador del recurso al que quedó asociado |
| `fecha_creacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_expiracion` | `TIMESTAMPTZ` | `NULL` — Obligatoria mientras `estado = 'temporary'` |

**Restricciones clave:**

- `UNIQUE (id, usuario_id)` (habilita FK compuesta de propiedad desde `prendas` y `outfit_elementos`).
- `CHECK ((estado = 'temporary' AND fecha_expiracion IS NOT NULL) OR estado <> 'temporary')`.
- `CHECK ((estado = 'attached' AND entidad_tipo IS NOT NULL AND entidad_id IS NOT NULL) OR estado <> 'attached')`.

**Reglas de ciclo de vida y seguridad:**

- Solo se aceptan imágenes `JPEG`, `PNG` y `WebP` (verificadas por *magic bytes* en backend) de hasta **5 MB** (`5242880` bytes); **SVG queda estrictamente rechazado**.
- Antes de persistir el archivo en almacenamiento privado, el backend comprime/normaliza la imagen y **elimina metadatos EXIF sensibles** (coordenadas GPS, dispositivo).
- Cuando una prenda se confirma y crea (`POST /api/v1/garments`), dentro de la misma transacción el backend realiza una **transición atómica y condicional** para impedir condiciones de carrera con la limpieza automática:
  ```sql
  UPDATE archivos_subidos
  SET estado = 'attached',
      entidad_tipo = 'garment',
      entidad_id = $3,
      fecha_expiracion = NULL
  WHERE id = $1
    AND usuario_id = $2
    AND estado = 'temporary'
    AND fecha_expiracion > NOW();
  ```
  El backend debe comprobar que la consulta afectó **exactamente una fila** (`rowCount === 1`) antes de confirmar la transacción; si no es así, revierte la transacción (`ROLLBACK`) y responde `404 RESOURCE_NOT_FOUND` (si el archivo no existe o pertenece a otra cuenta) o `409` (si pertenece al usuario pero ya estaba asociado, vencido o eliminado).
- **Limpieza automática de temporales expirados:** un proceso periódico controlado reclama atómicamente los registros vencidos **antes** de eliminar los archivos físicos del almacenamiento privado:
  ```sql
  UPDATE archivos_subidos
  SET estado = 'expired'
  WHERE estado = 'temporary'
    AND fecha_expiracion <= NOW()
  RETURNING id, storage_key;
  ```
  Únicamente sobre las filas reclamadas se elimina el objeto binario del almacenamiento privado y, tras confirmar su borrado físico, se actualiza su estado a `'deleted'`.
- Ningún usuario puede consultar, analizar ni asociar un archivo cuyo `usuario_id` no coincida con su sesión (`404 RESOURCE_NOT_FOUND`).

### 8.2. Prendas del armario digital

**Tabla:** `prendas`

Representa únicamente las prendas que pertenecen al armario digital de un usuario.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL REFERENCES usuarios(id)` |
| `categoria_id` | `BIGINT` | `NOT NULL REFERENCES categorias_prenda(id)` |
| `subcategoria_id` | `BIGINT` | `NULL` |
| `archivo_id` | `BIGINT` | `NOT NULL UNIQUE` — Referencia única al registro en `archivos_subidos` |
| `nombre` | `VARCHAR(150)` | `NOT NULL` |
| `descripcion` | `TEXT` | `NULL` |
| `color_principal` | `VARCHAR(50)` | `NOT NULL` |
| `colores_secundarios` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` |
| `estampado` | `VARCHAR(100)` | `NULL` |
| `material` | `VARCHAR(100)` | `NULL` — Declarado o estimado visualmente |
| `temporadas` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` |
| `estilos_asociados` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` |
| `atributos_ia` | `JSONB` | `NULL` — Copia de atributos sugeridos por IA al registrar |
| `estado` | `VARCHAR(20)` | `NOT NULL DEFAULT 'available' CHECK (estado IN ('available', 'unavailable'))` |
| `fecha_registro` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_eliminacion` | `TIMESTAMPTZ` | `NULL` — Marca de eliminación lógica |

**Restricciones clave:**

- `UNIQUE (id, usuario_id)` (habilita FK compuesta desde `outfit_elementos`).
- `UNIQUE (archivo_id)` (impide a nivel de PostgreSQL que un mismo archivo subido quede asociado a más de una prenda).
- FK compuesta categoría-subcategoría: `FOREIGN KEY (subcategoria_id, categoria_id) REFERENCES subcategorias_prenda (id, categoria_id)`.
- FK compuesta de propiedad de archivo: `FOREIGN KEY (archivo_id, usuario_id) REFERENCES archivos_subidos (id, usuario_id)`.

**Reglas:**

- Cada prenda pertenece a un único usuario y a una categoría principal fija existente.
- Si `subcategoria_id` no es `NULL`, debe pertenecer a `categoria_id` (garantizado por FK compuesta) y ser predeterminada o pertenecer al mismo `usuario_id` (validado en backend).
- El estado de disponibilidad es `available` o `unavailable`. Las prendas con `estado = 'unavailable'` o `fecha_eliminacion IS NOT NULL` quedan excluidas de nuevas recomendaciones.
- Al eliminar una prenda referenciada en outfits históricos, se realiza eliminación lógica estableciendo `fecha_eliminacion = NOW()` para preservar la trazabilidad del historial.

---

## 9. Solicitudes al estilista

**Tabla:** `solicitudes_outfit`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL REFERENCES usuarios(id)` |
| `ocasion` | `VARCHAR(150)` | `NOT NULL` |
| `estilo_deseado` | `VARCHAR(100)` | `NULL` |
| `clima` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` |
| `preferencias_adicionales` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` |
| `incluir_sugerencias_externas` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `estado` | `VARCHAR(20)` | `NOT NULL DEFAULT 'pending' CHECK (estado IN ('pending', 'processing', 'completed', 'failed'))` |
| `fecha_solicitud` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricción clave:** `UNIQUE (id, usuario_id)` (habilita FK compuesta desde `outfits`).

**Reglas:**

- Cada solicitud pertenece a un usuario y se conserva en el historial.
- `incluir_sugerencias_externas` tiene valor predeterminado `FALSE` y solo surte efecto cuando la Etapa 10 esté habilitada.
- Una solicitud puede generar uno o varios outfits.

---

## 10. Outfits e historial versionado

**Tabla:** `outfits`

Almacena cada outfit generado y cada versión producida al editar un outfit existente.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL REFERENCES usuarios(id)` |
| `origen` | `VARCHAR(20)` | `NOT NULL DEFAULT 'stylist' CHECK (origen IN ('stylist', 'manual'))` |
| `solicitud_id` | `BIGINT` | `NULL` — Obligatoria cuando `origen = 'stylist'` |
| `outfit_raiz_id` | `BIGINT` | `NOT NULL` — Identificador del outfit versión 1 de esta cadena |
| `outfit_padre_id` | `BIGINT` | `NULL` — Versión inmediatamente anterior (`NULL` en versión 1) |
| `numero_version` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK (numero_version >= 1)` |
| `es_version_vigente` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `nombre` | `VARCHAR(150)` | `NOT NULL` |
| `explicacion` | `TEXT` | `NULL` — Justificación basada en criterios realmente evaluados |
| `puntuacion_compatibilidad` | `NUMERIC(5,2)` | `NULL CHECK (puntuacion_compatibilidad IS NULL OR (puntuacion_compatibilidad >= 0 AND puntuacion_compatibilidad <= 100))` |
| `es_favorito` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `fecha_generacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones e índices clave:**

- `UNIQUE (id, usuario_id)` (habilita FKs compuestas desde `outfit_elementos`, `valoraciones_outfit` y `outfit_raiz_id`).
- `UNIQUE (id, outfit_raiz_id, usuario_id)` (habilita FK compuesta de `outfit_padre_id` garantizando misma cadena y mismo usuario).
- FK compuesta de aislamiento hacia solicitudes: `FOREIGN KEY (solicitud_id, usuario_id) REFERENCES solicitudes_outfit (id, usuario_id)`.
- FKs compuestas de aislamiento e integridad de linaje de versiones:
  - `FOREIGN KEY (outfit_raiz_id, usuario_id) REFERENCES outfits (id, usuario_id) DEFERRABLE INITIALLY DEFERRED`.
  - `FOREIGN KEY (outfit_padre_id, outfit_raiz_id, usuario_id) REFERENCES outfits (id, outfit_raiz_id, usuario_id)` *(garantiza mediante `MATCH SIMPLE` que, cuando `outfit_padre_id IS NOT NULL`, el padre pertenezca exactamente a la misma cadena raíz y al mismo usuario)*.
- Coherencia de origen (prepara la creación manual posterior fuera del MVP sin complejidad extra):
  `CHECK ((origen = 'stylist' AND solicitud_id IS NOT NULL) OR (origen = 'manual' AND solicitud_id IS NULL))`
- Coherencia estricta de versión y raíz:
  `CHECK ((numero_version = 1 AND outfit_padre_id IS NULL AND outfit_raiz_id = id) OR (numero_version > 1 AND outfit_padre_id IS NOT NULL AND outfit_raiz_id <> id))`
- Prohibición de auto-padre:
  `CHECK (outfit_padre_id IS NULL OR outfit_padre_id <> id)`
- Unicidad de número de versión en la cadena: `UNIQUE (outfit_raiz_id, numero_version)`.
- Unicidad de versión vigente por cadena:
  `CREATE UNIQUE INDEX uq_outfits_version_vigente ON outfits (outfit_raiz_id) WHERE es_version_vigente = TRUE;`

**Reglas de versionado, inserción ejecutable en PostgreSQL e historial:**

- **Inserción de Versión 1 (`GENERATED ALWAYS AS IDENTITY` + `outfit_raiz_id = id`):** para cumplir el `CHECK` de versión 1 en una sola sentencia `INSERT` ejecutable en PostgreSQL sin valores temporales inválidos, el backend obtiene el siguiente valor de la secuencia asociada a `outfits.id` dentro de la transacción y lo inserta usando `OVERRIDING SYSTEM VALUE`:
  ```sql
  SELECT nextval(pg_get_serial_sequence('outfits', 'id')) AS new_id;

  INSERT INTO outfits (
    id, usuario_id, origen, solicitud_id,
    outfit_raiz_id, outfit_padre_id, numero_version, es_version_vigente,
    nombre, explicacion, puntuacion_compatibilidad, es_favorito
  )
  OVERRIDING SYSTEM VALUE
  VALUES (
    $newId, $userId, 'stylist', $solicitudId,
    $newId, NULL, 1, TRUE,
    $nombre, $explicacion, $puntuacion, FALSE
  )
  RETURNING *;
  ```
- **Edición de cualquier versión de la cadena (Versión 2+):** la usuaria puede editar la versión vigente o cualquier versión histórica de la cadena (por ejemplo, si existen V1, V2 y V3 y edita V1, se crea V4 sin modificar V1, V2 ni V3). Dentro de una **única transacción**:
  1. Se bloquea la fila raíz de la cadena con `SELECT id FROM outfits WHERE id = $outfitRaizId AND usuario_id = $userId FOR UPDATE;` para serializar ediciones simultáneas y evitar colisiones sobre `(outfit_raiz_id, numero_version)` o `uq_outfits_version_vigente`.
  2. Se calcula `nuevo_numero_version = (SELECT MAX(numero_version) + 1 FROM outfits WHERE outfit_raiz_id = $outfitRaizId AND usuario_id = $userId)`.
  3. Se actualiza la versión vigente actual de la cadena estableciendo `es_version_vigente = FALSE`.
  4. Se inserta la nueva versión (con `id` autogenerado normalmente por `GENERATED ALWAYS AS IDENTITY`) estableciendo `outfit_raiz_id = editada.outfit_raiz_id`, `outfit_padre_id = editada.id`, `numero_version = nuevo_numero_version`, `es_version_vigente = TRUE`, `explicacion = NULL`, `puntuacion_compatibilidad = NULL` y `es_favorito = editada.es_favorito` (heredado de la versión editada).
  5. Se insertan los nuevos registros en `outfit_elementos` vinculados a la nueva versión. Todas las versiones anteriores y sus elementos permanecen **100% intactos** en el historial.
- Todos los outfits y versiones permanecen en el historial; cambiar `es_favorito` aplica exclusivamente a la versión indicada, nunca elimina el registro y nunca desmarca automáticamente otras versiones de la cadena.
- Al editar cualquier versión, todas las prendas propias resultantes de la nueva versión (nuevas o heredadas) deben estar activas y en estado `available` (`422 GARMENT_UNAVAILABLE` si alguna prenda heredada fue retirada o marcada no disponible y no se reemplazó); las versiones históricas permanecen intactas conservando sus advertencias.
- Las valoraciones (`valoraciones_outfit`) se vinculan por versión (`UNIQUE (usuario_id, outfit_id)`): crear V2 desde V1 no hereda la valoración de V1 y preserva intacta la valoración histórica de V1.
- En el MVP únicamente se crean registros con `origen = 'stylist'`; el valor `'manual'` queda reservado para la funcionalidad posterior de creación manual desde cero.

---

## 11. Elementos de un outfit

**Tabla:** `outfit_elementos`

Permite que una versión de outfit combine prendas propias del armario y sugerencias de productos externos sin confundirlas.

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL` |
| `outfit_id` | `BIGINT` | `NOT NULL` |
| `tipo_elemento` | `VARCHAR(30)` | `NOT NULL CHECK (tipo_elemento IN ('wardrobe_garment', 'external_suggestion'))` |
| `prenda_id` | `BIGINT` | `NULL` — Obligatorio si `tipo_elemento = 'wardrobe_garment'` |
| `archivo_snapshot_id` | `BIGINT` | `NULL` — Referencia opcional a imagen snapshot permitida en `archivos_subidos` |
| `datos_snapshot` | `JSONB` | `NULL` — Copia descriptiva obligatoria si `tipo_elemento = 'external_suggestion'` |
| `tienda_nombre` | `VARCHAR(150)` | `NULL` |
| `url_producto` | `TEXT` | `NULL` |
| `estado_disponibilidad` | `VARCHAR(20)` | `NOT NULL DEFAULT 'unknown' CHECK (estado_disponibilidad IN ('available', 'unavailable', 'unknown'))` |
| `fecha_verificacion` | `TIMESTAMPTZ` | `NULL` |
| `posicion` | `INTEGER` | `NOT NULL CHECK (posicion >= 1)` |
| `rol` | `VARCHAR(30)` | `NOT NULL CHECK (rol IN ('upper_body', 'lower_body', 'full_body', 'outerwear', 'footwear', 'accessory'))` |
| `fecha_registro` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones clave:**

- `UNIQUE (id, outfit_id)` (habilita FK compuesta desde `valoracion_motivos`).
- `UNIQUE (outfit_id, posicion)`.
- FKs compuestas de aislamiento entre usuarios:
  - `FOREIGN KEY (outfit_id, usuario_id) REFERENCES outfits (id, usuario_id)`
  - `FOREIGN KEY (prenda_id, usuario_id) REFERENCES prendas (id, usuario_id)`
  - `FOREIGN KEY (archivo_snapshot_id, usuario_id) REFERENCES archivos_subidos (id, usuario_id)`
- Coherencia estricta por tipo de elemento:
  ```sql
  CHECK (
    (tipo_elemento = 'wardrobe_garment' AND prenda_id IS NOT NULL AND url_producto IS NULL AND tienda_nombre IS NULL)
    OR
    (tipo_elemento = 'external_suggestion' AND prenda_id IS NULL AND datos_snapshot IS NOT NULL)
  )
  ```

**Reglas:**

- Los productos externos nunca se registran en `prendas`.
- El snapshot descriptivo se guarda al generarse el outfit y se conserva en su versión histórica aunque la tienda retire el producto (actualizando únicamente `estado_disponibilidad = 'unavailable'`).
- La imagen externa solo se copia a `archivos_subidos` (`proposito = 'external_snapshot'`) cuando los permisos de la fuente lo permitan; en caso contrario se conserva el snapshot descriptivo y se muestra una representación alternativa permitida.
- Al consultar un outfit histórico, para elementos `wardrobe_garment` el backend verifica `prendas.estado` y `prendas.fecha_eliminacion` para advertir en la respuesta si la prenda propia fue retirada o marcada como no disponible.

---

## 12. Valoraciones de outfits

### 12.1. Valoraciones

**Tabla:** `valoraciones_outfit`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL` |
| `outfit_id` | `BIGINT` | `NOT NULL` |
| `puntuacion` | `INTEGER` | `NOT NULL CHECK (puntuacion BETWEEN 1 AND 5)` |
| `le_gusta` | `BOOLEAN` | `NOT NULL` |
| `comentario` | `TEXT` | `NULL` |
| `fecha_valoracion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Restricciones clave:**

- FK compuesta de aislamiento: `FOREIGN KEY (outfit_id, usuario_id) REFERENCES outfits (id, usuario_id)`.
- Una valoración vigente por usuario y versión de outfit: `UNIQUE (usuario_id, outfit_id)`.
- `UNIQUE (id, outfit_id)` (habilita FK compuesta desde `valoracion_motivos`).

### 12.2. Motivos de valoración

**Tabla:** `motivos_valoracion`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `codigo` | `VARCHAR(60)` | `NOT NULL UNIQUE` — Identificador interno en inglés |
| `nombre` | `VARCHAR(100)` | `NOT NULL` — Etiqueta en español para interfaz |
| `descripcion` | `TEXT` | `NULL` |
| `polaridad` | `VARCHAR(20)` | `NOT NULL CHECK (polaridad IN ('positive', 'negative', 'neutral'))` |
| `activa` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |

Catálogo inicial sugerido: `like_combination` (*Me gusta la combinación*), `comfortable` (*Es cómodo*), `not_my_style` (*No representa mi estilo*), `unsuitable_occasion` (*No es adecuado para la ocasión*), `unsuitable_weather` (*No se adapta al clima*), `dislike_colors` (*No me gustan esos colores*), `dislike_item` (*No me gusta una de las prendas*).

### 12.3. Relación entre valoraciones y motivos

**Tabla:** `valoracion_motivos`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` — Identificador sustituto válido en PostgreSQL |
| `valoracion_id` | `BIGINT` | `NOT NULL` |
| `outfit_id` | `BIGINT` | `NOT NULL` |
| `motivo_id` | `BIGINT` | `NOT NULL REFERENCES motivos_valoracion(id)` |
| `outfit_elemento_id` | `BIGINT` | `NULL` — Elemento concreto del outfit, si aplica |

**Restricciones e índices clave (solución válida en PostgreSQL para columna nullable):**

- FKs compuestas que garantizan que el elemento referenciado pertenezca exactamente al outfit valorado:
  - `FOREIGN KEY (valoracion_id, outfit_id) REFERENCES valoraciones_outfit (id, outfit_id) ON DELETE CASCADE`
  - `FOREIGN KEY (outfit_elemento_id, outfit_id) REFERENCES outfit_elementos (id, outfit_id)`
- Unicidad sin duplicados tanto para motivos generales (`outfit_elemento_id IS NULL`) como específicos (`NOT NULL`):
  ```sql
  ALTER TABLE valoracion_motivos
    ADD CONSTRAINT uq_valoracion_motivo_elemento
    UNIQUE NULLS NOT DISTINCT (valoracion_id, motivo_id, outfit_elemento_id);
  ```
  *(Nota: en PostgreSQL < 15 se reemplaza por dos índices únicos parciales: `(valoracion_id, motivo_id) WHERE outfit_elemento_id IS NULL` y `(valoracion_id, motivo_id, outfit_elemento_id) WHERE outfit_elemento_id IS NOT NULL`.)*

---

## 13. Avatar

**Tabla:** `avatares`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL UNIQUE REFERENCES usuarios(id)` |
| `tipo` | `VARCHAR(20)` | `NOT NULL DEFAULT 'generic' CHECK (tipo IN ('generic', 'custom'))` |
| `configuracion` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Reglas:** el avatar es opcional; el usuario puede usar maniquí genérico (`generic`), personalizarlo (`custom`) o restablecer/eliminar su configuración personalizada.

---

## 14. Medidas corporales

**Tabla:** `medidas_corporales`

| Campo | Tipo | Restricciones / Descripción |
|---|---|---|
| `id` | `BIGINT GENERATED ALWAYS AS IDENTITY` | `PRIMARY KEY` |
| `usuario_id` | `BIGINT` | `NOT NULL UNIQUE REFERENCES usuarios(id)` |
| `altura` | `NUMERIC(5,2)` | `NULL CHECK (altura IS NULL OR (altura >= 50 AND altura <= 260))` — En centímetros |
| `otras_medidas` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` |
| `fecha_actualizacion` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

**Reglas:** completamente opcionales, privadas y eliminables por el usuario (`DELETE /api/v1/profile/measurements`).

---

## 15. Relaciones y cardinalidades

| Relación | Cardinalidad | Garantía relacional clave |
|---|---|---|
| `usuarios` — `perfiles_estilo` | 1:1 | `UNIQUE (usuario_id)` |
| `usuarios` — `envios_cuestionario` | 1:N | Índice único parcial `WHERE es_vigente = TRUE` |
| `envios_cuestionario` — `respuestas_cuestionario` | 1:N | FK compuesta `(envio_id, usuario_id)` |
| `preguntas_cuestionario` — `opciones_cuestionario` | 1:N | FK compuesta `(opcion_id, pregunta_id)` desde respuestas |
| `usuarios` — `archivos_subidos` | 1:N | `UNIQUE (id, usuario_id)` |
| `usuarios` — `prendas` | 1:N | FK compuesta `(archivo_id, usuario_id)` |
| `categorias_prenda` — `subcategorias_prenda` | 1:N | `UNIQUE (id, categoria_id)` |
| `subcategorias_prenda` — `prendas` | 1:N | FK compuesta `(subcategoria_id, categoria_id)` |
| `usuarios` — `solicitudes_outfit` | 1:N | `UNIQUE (id, usuario_id)` |
| `solicitudes_outfit` — `outfits` | 1:N | FK compuesta `(solicitud_id, usuario_id)` |
| `outfits` (raíz/padre) — `outfits` (versiones) | 1:N | FKs compuestas con `usuario_id` + índice único de versión vigente |
| `outfits` — `outfit_elementos` | 1:N | FK compuesta `(outfit_id, usuario_id)` |
| `prendas` — `outfit_elementos` | 1:N | FK compuesta `(prenda_id, usuario_id)` |
| `outfits` — `valoraciones_outfit` | 1:1 por usuaria | FK compuesta `(outfit_id, usuario_id)` + `UNIQUE (usuario_id, outfit_id)` |
| `valoraciones_outfit` — `valoracion_motivos` | 1:N | FKs compuestas con `outfit_id` + `UNIQUE NULLS NOT DISTINCT` |
| `usuarios` — `avatares` | 1:1 | `UNIQUE (usuario_id)` |
| `usuarios` — `medidas_corporales` | 1:1 | `UNIQUE (usuario_id)` |

---

## 16. Correspondencia oficial de valores internos (BD / API / Interfaz)

Los valores internos en PostgreSQL y la API utilizan exactamente el mismo catálogo en **inglés**, mientras la interfaz los muestra en **español**:

| Dominio | Valor interno (BD y API) | Etiqueta de interfaz (español) |
|---|---|---|
| Estado de cuenta (`usuarios.estado`) | `active` / `deactivated` / `blocked` | Activa / Desactivada / Bloqueada |
| Estado de cuestionario (`perfiles_estilo.cuestionario_estado`) | `pending` / `skipped` / `completed` | Pendiente / Omitido / Completado |
| Rol de categoría/elemento (`rol_outfit`, `outfit_elementos.rol`) | `upper_body` / `lower_body` / `full_body` / `outerwear` / `footwear` / `accessory` | Parte superior / Parte inferior / Prenda completa / Abrigo / Calzado / Accesorio |
| Disponibilidad de prenda (`prendas.estado`) | `available` / `unavailable` | Disponible / No disponible |
| Estado de archivo (`archivos_subidos.estado`) | `temporary` / `attached` / `expired` / `deleted` | Temporal / Asociado / Expirado / Eliminado |
| Estado de solicitud (`solicitudes_outfit.estado`) | `pending` / `processing` / `completed` / `failed` | Pendiente / Procesando / Completada / Fallida |
| Origen de outfit (`outfits.origen`) | `stylist` / `manual` | Estilista IA / Manual *(posterior)* |
| Tipo de elemento (`outfit_elementos.tipo_elemento`) | `wardrobe_garment` / `external_suggestion` | Prenda de mi armario / Sugerencia externa |
| Disponibilidad externa (`outfit_elementos.estado_disponibilidad`) | `available` / `unavailable` / `unknown` | Disponible / No disponible / Desconocida |
| Tipo de avatar (`avatares.tipo`) | `generic` / `custom` | Maniquí genérico / Personalizado |

---

## 17. Tipos de datos y uso de JSONB

Se utilizan columnas relacionales con restricciones y claves foráneas para relaciones, estados, propiedad e integridad, y `JSONB` únicamente para estructuras genuinamente flexibles (`preferencias_declaradas`, `preferencias_inferidas`, `estilos_secundarios`, `colores_secundarios`, `temporadas`, `estilos_asociados`, `atributos_ia`, `clima`, `preferencias_adicionales`, `datos_snapshot`, `configuracion`, `otras_medidas`).

---

## 18. Índices recomendados (orientados a consultas reales)

Además de los índices únicos y parciales ya definidos (`uq_usuarios_correo_lower`, `uq_envios_cuestionario_vigente`, `uq_subcat_default`, `uq_subcat_custom`, `uq_outfits_version_vigente`, `uq_valoracion_motivo_elemento`):

- **Sesiones:** `sesiones (expire)` e índice funcional `sesiones ((sess->>'userId'))`.
- **Armario paginado y filtrado (solo prendas activas):**
  - `prendas (usuario_id, estado, categoria_id, fecha_registro DESC) WHERE fecha_eliminacion IS NULL`
  - `prendas (usuario_id, subcategoria_id) WHERE fecha_eliminacion IS NULL`
- **Archivos temporales por expirar:**
  - `archivos_subidos (estado, fecha_expiracion) WHERE estado = 'temporary'`
  - `archivos_subidos (usuario_id, estado)`
- **Historial y favoritos de outfits paginados:**
  - `outfits (usuario_id, fecha_generacion DESC)`
  - `outfits (usuario_id, es_version_vigente, fecha_generacion DESC)`
  - `outfits (usuario_id, fecha_generacion DESC) WHERE es_favorito = TRUE`
  - `outfits (solicitud_id)`
- **Solicitudes recientes:**
  - `solicitudes_outfit (usuario_id, fecha_solicitud DESC)`
- **Elementos y valoraciones:**
  - `outfit_elementos (outfit_id, posicion)`
  - `outfit_elementos (prenda_id) WHERE prenda_id IS NOT NULL`
  - `valoraciones_outfit (usuario_id, fecha_valoracion DESC)`

---

## 19. Seguridad, privacidad y transacciones

- Contraseñas mediante Argon2id o bcrypt; nunca en texto plano.
- Todas las consultas SQL utilizan parámetros vinculados (prevención de inyección SQL).
- Operaciones multi-tabla obligatoriamente transaccionales:
  1. Envío de cuestionario (`envios_cuestionario` + `respuestas_cuestionario` + `perfiles_estilo`).
  2. Registro de prenda (`prendas` + actualización de `archivos_subidos` de `temporary` a `attached`).
  3. Generación de outfits (`solicitudes_outfit` + `outfits` + `outfit_elementos`).
  4. Edición versionada de outfit (`outfits` anterior `es_version_vigente = FALSE` + nuevo `outfits` + nuevos `outfit_elementos`).
  5. Valoración de outfit (`valoraciones_outfit` + reemplazo de `valoracion_motivos`).
  6. Desactivación lógica de cuenta (`usuarios.estado = 'deactivated'` + eliminación de sesiones activas en `sesiones`).

---

## 20. Aspectos técnicos pendientes de concreción

- Herramienta definitiva de migraciones SQL (Etapa 2).
- Política legal de retención, anonimización o purga definitiva para cuentas en estado `deactivated`.
- Proveedor concreto de almacenamiento privado de archivos (filesystem privado local en desarrollo vs. object storage en producción).
- Periodicidad exacta del proceso de verificación de disponibilidad de productos externos (Etapa 10) y frecuencia del job de limpieza de `archivos_subidos` expirados.

---

## 21. Criterios de aceptación

El modelo se considerará correctamente implementado cuando:

- Las migraciones reproduzcan las 19 tablas, FKs compuestas, `CHECK`s e índices sin errores en PostgreSQL 15+.
- Las siete categorías principales fijas con `rol_outfit` y el catálogo inicial de `motivos_valoracion` estén precargados.
- Ningún registro de un usuario pueda asociarse a prendas, solicitudes, archivos, envíos u outfits de otro usuario a nivel de base de datos.
- La eliminación de cuenta sea lógica (`deactivated`) con invalidación de sesiones y sin borrado físico indiscriminado.
- El historial de envíos del cuestionario conserve envíos previos e identifique un único envío vigente.
- Los archivos temporales se registren con expiración, límite de 5 MB y formatos permitidos, sin SVG.
- Las ediciones de outfits generen nuevas versiones conservando intacta la versión anterior y sus snapshots.
- `valoracion_motivos` permita motivos generales (`NULL`) y motivos asociados a un elemento concreto del mismo outfit sin duplicados ni errores de clave primaria.

---

**Fin del documento 05.**
