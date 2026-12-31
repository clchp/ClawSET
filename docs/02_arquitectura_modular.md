# **ClawSET — Arquitectura modular**

**Versión:** 2.0  
**Estado:** Estructura modular validada y sin dependencias circulares

## **1\. Objetivo**

Definir la organización funcional de ClawSET mediante módulos con responsabilidades específicas.

Esta separación permitirá desarrollar, mantener, probar y ampliar el sistema de manera ordenada.

Los módulos representan divisiones lógicas del sistema. No implican que cada uno deba funcionar como un servidor independiente.

## **2\. Módulos del sistema**

### **Módulo 1\. Usuarios y autenticación**

**Responsabilidad:** administrar las cuentas, las sesiones seguras y el control de acceso al sistema.

Funcionalidades:

* Registro de usuarios.  
* Inicio y cierre de sesión.  
* Gestión de credenciales (hashing seguro).  
* Autenticación mediante sesiones seguras basadas en cookies (`HttpOnly`, `Secure`, `SameSite`) con persistencia en PostgreSQL (por ejemplo, `connect-pg-simple`), protección CSRF y política CORS.  
* Consulta y actualización de datos básicos de la cuenta.  
* Eliminación lógica (desactivación) de la cuenta con invalidación de sesiones y bloqueo de acceso a recursos.  
* Protección de rutas privadas y verificación de propiedad de identidad.

*(Nota: la recuperación de contraseña queda fuera del MVP y no forma parte del alcance actual.)*

Dependencias salientes:

* Ninguna dependencia hacia otros módulos de dominio (es el módulo base consumido por los demás módulos).

### **Módulo 2\. Perfil y preferencias**

**Responsabilidad:** administrar el cuestionario de estilo, su historial de envíos y el perfil de preferencias declaradas e inferidas.

Funcionalidades:

* Consulta del cuestionario de estilo (omitible durante el onboarding).  
* Registro de envíos del cuestionario conservando el historial e identificando el envío vigente.  
* Construcción y actualización del perfil de estilo (estilo principal y estilos secundarios).  
* Administración separada de preferencias declaradas (colores, prendas, comodidad, estilos evitados) y preferencias inferidas.  
* Edición manual del perfil de preferencias declaradas sin sobrescribir ni confundir las preferencias inferidas.  
* Exposición de operaciones internas controladas para actualizar preferencias inferidas a partir de resultados calculados por el motor de inteligencia.

*(Nota: actualizar el perfil y las preferencias a partir de respuestas o interacciones constituye personalización basada en reglas y datos, no entrenamiento automático de modelos de IA.)*

Dependencias salientes:

* M1 (Usuarios y autenticación).

### **Módulo 3\. Armario digital**

**Responsabilidad:** administrar las prendas registradas por cada usuario, el catálogo fijo de categorías principales y las subcategorías personalizadas.

Funcionalidades:

* Consulta de las siete categorías principales fijas controladas por ClawSET (`Polos y blusas`, `Pantalones y jeans`, `Faldas y shorts`, `Vestidos y enterizos`, `Chaquetas y abrigos`, `Calzado`, `Accesorios`).  
* Consulta de subcategorías predeterminadas y administración (crear, editar, eliminar/desactivar) de subcategorías personalizadas dentro de las categorías principales existentes.  
* Carga, validación (JPEG/PNG/WebP, máx. 5 MB, rechazo de SVG, eliminación de metadatos EXIF) y control de archivos temporales de fotografías mediante el servicio transversal de almacenamiento.  
* Solicitud de análisis visual opcional al componente de visión de M5 y confirmación/corrección manual de atributos.  
* Registro manual o asistido, consulta paginada/filtrada y edición de prendas.  
* Gestión de disponibilidad (`available` / `unavailable`).  
* Eliminación lógica de prendas preservando referencias históricas en outfits.

Información principal:

* Identificador de prenda y usuario propietario.  
* Nombre y descripción.  
* Categoría principal fija y subcategoría opcional.  
* Color principal y colores secundarios.  
* Estampado, material estimado/declarado, estilos asociados y temporadas.  
* Atributos sugeridos por IA (cuando existan).  
* Referencia privada a fotografía.  
* Estado de disponibilidad (`available` / `unavailable`) y marca de eliminación lógica.

Dependencias salientes:

* M1 (Usuarios y autenticación).  
* Servicio transversal de almacenamiento y archivos temporales.  
* Componente de visión de M5 (Motor de inteligencia) únicamente para el análisis opcional de imágenes.

### **Módulo 4\. Estilista inteligente**

**Responsabilidad:** orquestar las solicitudes de outfits, coordinar la generación y regeneración de recomendaciones y presentar los resultados al usuario.

Funcionalidades:

* Recibir y validar solicitudes de outfits (ocasión, estilo deseado, clima, preferencias adicionales y opción `includeExternalSuggestions`).  
* Registrar las solicitudes en el historial.  
* Obtener el perfil y preferencias desde M2 y las prendas disponibles desde M3.  
* Invocar a M5 (Motor de inteligencia) entregándole los datos estructurados necesarios para aplicar restricciones obligatorias, validar estructura, evaluar compatibilidad y generar explicaciones.  
* Coordinar la consulta de sugerencias de productos externos cuando la funcionalidad esté habilitada y solicitada, diferenciándolos siempre de las prendas del armario.  
* Delegar en M6 la persistencia de los outfits generados y sus elementos.  
* Coordinar la regeneración de recomendaciones cuando el usuario lo solicite.

Dependencias salientes:

* M1 (Usuarios y autenticación).  
* M2 (Perfil y preferencias).  
* M3 (Armario digital).  
* M5 (Motor de inteligencia).  
* M6 (Gestión de outfits).

*(M4 no depende de M7 Avatar.)*

### **Módulo 5\. Motor de inteligencia**

**Responsabilidad:** componente de procesamiento puro encargado de analizar imágenes, verificar restricciones obligatorias y validez estructural, evaluar compatibilidad difusa, generar explicaciones y calcular ajustes graduales de preferencias inferidas.

Componentes previstos:

**Reconocimiento de prendas (visión artificial):**

* Analizar fotografías mediante adaptadores de proveedores externos.  
* Identificar características visuales y niveles de confianza cuando el proveedor lo permita.  
* Proporcionar atributos estimados que requieren confirmación del usuario.

**Validación obligatoria y estructura de outfits:**

* Aplicar restricciones obligatorias (disponibilidad, propiedad, restricciones explícitas de la solicitud) antes de cualquier evaluación subjetiva.  
* Verificar la validez estructural mínima del outfit usando los roles de las categorías fijas (`rol_outfit`).

**Motor de lógica difusa:**

* Evaluar compatibilidad subjetiva entre prendas (colores, estilos, ocasión, clima y preferencias).  
* Producir puntuaciones de compatibilidad explicables y reproducibles.

**Generación de explicaciones:**

* Interpretar los criterios y resultados realmente evaluados.  
* Proporcionar justificaciones comprensibles sin inventar atributos no evaluados.

**Cálculo de personalización (`M5/preferences`):**

* Interpretar valoraciones explícitas y motivos (incluyendo `dislike_item` focalizado en un elemento específico) de forma determinista e idempotente sobre las últimas 100 valoraciones almacenadas.  
* Calcular ajustes graduales amortiguados (`k = 6`, afinidades en `[0.10, 0.90]`) sobre `preferencias_inferidas` sin sobrescribir `preferencias_declaradas`, sin penalizar automáticamente todas las prendas ante un rechazo y sin modificar todavía la fórmula del motor difuso v1.1 (`fuzzyConfig.v1.json`).

Dependencias salientes:

* Ninguna dependencia hacia M4 (Estilista) ni hacia los repositorios/controladores de M1, M2, M3 o M6. M5 recibe datos estructurados (DTOs) como entrada y devuelve resultados estructurados como salida, apoyándose únicamente en adaptadores internos para proveedores externos.

### **Módulo 6\. Gestión de outfits**

**Responsabilidad:** persistir y administrar los outfits generados, su historial versionado, favoritos, snapshots de productos externos y valoraciones.

Funcionalidades:

* Persistir outfits generados y sus elementos (prendas del armario y snapshots de productos externos).  
* Consultar historial completo de outfits, versiones y detalles (incluyendo avisos si una prenda propia fue eliminada lógicamente o dejó de estar disponible).  
* Marcar y quitar favoritos sin eliminar el outfit del historial.  
* Editar outfits creando una **nueva versión** que conserva intacta la versión anterior en el historial e identifica la versión vigente.  
* Conservar snapshots descriptivos y visuales permitidos de productos externos y gestionar su estado de disponibilidad sin convertirlos nunca en prendas del armario.  
* Consultar catálogo de motivos de valoración y registrar/actualizar valoraciones y motivos (generales o por elemento específico).  
* Invocar el cálculo de ajuste de preferencias en M5 y solicitar la actualización de preferencias inferidas en M2.

*(Nota: la creación manual de outfits desde cero queda fuera del MVP como funcionalidad posterior. La regeneración de recomendaciones pertenece a M4, no a M6.)*

Dependencias salientes:

* M1 (Usuarios y autenticación).  
* M3 (Armario digital, para verificar pertenencia y disponibilidad de prendas al editar).  
* M5 (Motor de inteligencia, únicamente para calcular ajustes de preferencias inferidas a partir de valoraciones).  
* M2 (Perfil y preferencias, para aplicar el ajuste de preferencias inferidas).  
* Servicio transversal de almacenamiento (para snapshots visuales permitidos).

*(M6 no depende de M4 Estilista.)*

### **Módulo 7\. Avatar y visualización**

**Responsabilidad:** representar visualmente los outfits mediante modelos virtuales opcionales y administrar medidas corporales opcionales.

Funcionalidades:

* Seleccionar un maniquí genérico (`generic`).  
* Crear, personalizar y restablecer un avatar (`custom`).  
* Configurar características visuales y proporciones aproximadas.  
* Registrar, actualizar y eliminar medidas corporales opcionales de forma privada.  
* Visualizar outfits sobre el avatar o maniquí.

Evolución futura (fuera del MVP):

* Prueba virtual 3D avanzada con simulación de caída y adaptación de prendas.

Dependencias salientes:

* M1 (Usuarios y autenticación).  
* M3 (Armario digital).  
* M6 (Gestión de outfits).

### **Servicio transversal: Almacenamiento y archivos temporales**

Componente compartido de infraestructura interna (ubicado en `shared/storage`, no es un módulo de negocio independiente) responsable de:

* Validar formato real (JPEG/PNG/WebP, rechazo de SVG) y tamaño máximo (5 MB).  
* Comprimir imágenes y eliminar metadatos EXIF sensibles.  
* Almacenar y entregar de forma privada imágenes de prendas, archivos temporales y snapshots externos permitidos sin exponer rutas físicas.  
* Coordinar el registro y limpieza de archivos temporales expirados en PostgreSQL.

## **3\. Relaciones entre módulos y dirección de dependencias**

Las dependencias entre módulos forman un **grafo acíclico** (sin dependencias circulares):

```text
M1 (Usuarios y autenticación)  [Base de identidad]
  ▲
  ├── M2 (Perfil y preferencias)
  ├── M3 (Armario digital) ──────────────────────────► M5 (Motor de inteligencia: visión)
  ├── M6 (Gestión de outfits) ──► M3, M5 (feedback), M2
  ├── M4 (Estilista: orquestador) ──► M2, M3, M5 (motor), M6
  └── M7 (Avatar y visualización) ──► M3, M6
```

El proceso principal de recomendación funciona de la siguiente manera:

1. El usuario autenticado (validado por M1) solicita un outfit a M4 (Estilista).  
2. M4 registra la solicitud y obtiene preferencias desde M2 y prendas disponibles desde M3.  
3. M4 entrega esos datos estructurados a M5 (Motor de inteligencia).  
4. M5 aplica restricciones obligatorias, verifica validez estructural, evalúa compatibilidad con lógica difusa y genera explicaciones.  
5. Si está habilitado y solicitado, M4 coordina la obtención de sugerencias de productos externos.  
6. M4 delega en M6 (Gestión de outfits) la persistencia transaccional de los outfits y sus elementos en el historial.  
7. M4 devuelve las recomendaciones y explicaciones al frontend.  
8. Posteriormente, el usuario interactúa con M6 para consultar historial, marcar favoritos, editar (creando una nueva versión) o valorar; M6 usa M5 y M2 para actualizar gradualmente las preferencias inferidas.  
9. Opcionalmente, M7 representa el outfit seleccionado sobre el avatar o maniquí.

## **4\. Principios de organización**

* Cada módulo debe tener responsabilidades claras.  
* Se debe evitar duplicar lógica de negocio.  
* Los módulos deben comunicarse mediante interfaces definidas.  
* El acceso a información personal debe estar protegido.  
* El motor de inteligencia debe poder evolucionar sin obligar a reescribir todo el sistema.  
* Las funcionalidades complejas se incorporarán progresivamente.

## **5\. Estrategia de implementación**

Se propone comenzar con una arquitectura de backend modular utilizando Node.js y Express.

Los módulos se organizarán dentro de una misma aplicación, con separación de responsabilidades, rutas, controladores y servicios según corresponda.

No se implementarán microservicios inicialmente.

La integración de modelos de IA y visualización 3D podrá evolucionar posteriormente sin cambiar la organización funcional principal.

## **6\. Estado**

Los siete módulos han sido revisados y aprobados como estructura funcional inicial de ClawSET.

La distribución interna de archivos, clases, servicios y componentes se definirá durante el diseño técnico.

&nbsp;