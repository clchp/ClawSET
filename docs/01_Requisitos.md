# ClawSET — Documento de definición del producto y requisitos

**Versión:** 2.0  
**Estado:** Definición consolidada del producto y requisitos

## 1\. Descripción general

ClawSET es una aplicación web de estilismo personal inteligente que utiliza inteligencia artificial para ayudar a las personas a organizar su armario, descubrir su estilo y crear outfits personalizados.

El sistema analiza las prendas registradas por cada usuario, sus preferencias personales y el contexto en el que desea vestirse para generar recomendaciones de outfits.

Además, busca aprender progresivamente de las valoraciones e interacciones de cada usuario, ofreciendo recomendaciones cada vez más alineadas con sus gustos.

## 2\. Problema que busca resolver

Muchas personas tienen diferentes prendas en su armario, pero no siempre saben cómo combinarlas o qué utilizar para determinadas ocasiones.

Esto puede ocasionar:

- Dificultad para elegir qué ponerse.  
- Pérdida de tiempo buscando combinaciones.  
- Falta de inspiración para crear outfits.  
- Dificultad para identificar o desarrollar un estilo personal.  
- Compras de prendas que no necesariamente complementan el armario existente.

ClawSET busca solucionar estos problemas mediante un estilista virtual personalizado.

## 3\. Público objetivo

El público objetivo inicial está compuesto principalmente por mujeres de entre 18 y 25 años.

Sin embargo, la aplicación estará diseñada para que pueda ser utilizada por personas de cualquier género y edad.

## 4\. Objetivos del producto

- Facilitar la elección de outfits.  
- Aprovechar las prendas que el usuario ya posee.  
- Ayudar a descubrir y desarrollar un estilo personal.  
- Generar recomendaciones personalizadas mediante IA.  
- Permitir visualizar outfits sobre un avatar virtual.  
- Adaptar las recomendaciones a partir de las preferencias e interacciones del usuario.

## 5\. Funcionalidades principales

### 5.1. Registro, autenticación y cuenta

- Crear una cuenta.  
- Iniciar y cerrar sesión mediante sesiones seguras basadas en cookies persistidas en PostgreSQL.  
- Consultar y actualizar datos básicos de la cuenta.  
- Desactivar (eliminar lógicamente) la cuenta propia.  
- Mantener la información de cada usuario separada y privada.

Cada usuario tendrá su propio armario y perfil de estilo.

**Reglas de cuenta y alcance:**

- **Eliminación lógica de cuenta:** cuando un usuario elimina su cuenta, esta pasa a estado desactivado (`deactivated`), se invalidan sus sesiones activas, se impide iniciar sesión o acceder a sus recursos y se conserva la trazabilidad de los registros relacionados sin realizar eliminaciones físicas indiscriminadas en cascada. Las políticas legales de retención o anonimización definitiva se definirán posteriormente.
- **Recuperación de contraseña:** queda **fuera del MVP** y no forma parte del alcance ni del plan de implementación actual.

### 5.2. Cuestionario inicial de estilo

Durante el onboarding posterior al registro, el usuario podrá completar un cuestionario para establecer sus preferencias iniciales de estilo.

- El cuestionario será **omitible durante el onboarding**, permitiendo al usuario ingresar a ClawSET sin completarlo de inmediato.
- Cuando el usuario intente utilizar funcionalidades que requieran información de estilo (como el estilista inteligente), el sistema podrá solicitarle o sugerirle completarlo.

Se recopilará información sobre:

- Estilos que le gustan.  
- Estilo principal.  
- Estilos secundarios.  
- Colores favoritos y colores que evita.  
- Tipos de prendas que prefiere.  
- Estilos o prendas que no le gustan.  
- Qué busca transmitir mediante su vestimenta.  
- Preferencias de comodidad y ocasiones habituales.

El usuario podrá volver a responder o modificar posteriormente su cuestionario. El sistema conservará el **historial de envíos** del cuestionario e identificará claramente cuál es el **envío vigente** utilizado para construir el perfil de estilo actual, sin sobrescribir definitivamente las respuestas anteriores.

**Aclaración importante:** las respuestas del cuestionario personalizan las recomendaciones y construyen el perfil de estilo mediante reglas y parámetros; no entrenan automáticamente un modelo de inteligencia artificial.

### 5.3. Perfil de estilo inteligente

El perfil tendrá un estilo principal y varios estilos secundarios cuando corresponda.

Se actualizará mediante dos fuentes diferenciadas:

- **Preferencias declaradas:** información proporcionada directamente por el usuario (cuestionario y edición manual).
- **Preferencias inferidas:** información estimada progresivamente por el sistema a partir de valoraciones, elecciones y modificaciones de outfits.

Las preferencias inferidas no sobrescribirán automáticamente las preferencias declaradas. El usuario conservará el control de su perfil y podrá modificar manualmente sus preferencias declaradas.

### 5.4. Armario digital

Cada usuario podrá registrar sus prendas de forma manual o asistida mediante fotografías.

**Reglas de fotografías:**

- Tamaño máximo permitido: **5 MB** por fotografía (validado en frontend y obligatoriamente en backend).
- Formatos aceptados: **JPEG, PNG y WebP**. El formato **SVG queda estrictamente rechazado**.
- Las imágenes se comprimen y procesan en el backend para eliminar metadatos sensibles (como EXIF y coordenadas GPS) antes de almacenarse de forma privada.

Cuando el reconocimiento visual por IA esté habilitado, el sistema analizará la fotografía para sugerir características como:

- Categoría principal probable.  
- Subcategoría o tipo de prenda.  
- Color principal y colores secundarios.  
- Estampado.  
- Material estimado (tratado siempre como estimación visual, no como dato confirmado).  
- Estilos asociados.  
- Temporada o condiciones de uso.

El usuario siempre podrá revisar y corregir los atributos antes de guardar la prenda, y podrá registrar o editar los atributos manualmente si el análisis de IA falla o no está disponible.

**Organización del armario (categorías principales fijas):**

Las siete categorías principales son fijas y están administradas exclusivamente por ClawSET:

1. Polos y blusas.  
2. Pantalones y jeans.  
3. Faldas y shorts.  
4. Vestidos y enterizos.  
5. Chaquetas y abrigos.  
6. Calzado.  
7. Accesorios.

Los usuarios **no podrán crear, editar ni eliminar categorías principales**. Solamente podrán crear, editar y administrar **subcategorías personalizadas** dentro de las siete categorías principales existentes, además de utilizar subcategorías predeterminadas definidas por ClawSET.

**Disponibilidad y eliminación de prendas:**

- **Disponible (`available`):** puede utilizarse en nuevas recomendaciones.  
- **No disponible (`unavailable`):** se conserva en el armario, pero queda excluida de nuevas recomendaciones.  
- **Eliminación lógica:** retirar una prenda del armario activo se realiza mediante eliminación lógica (marca de fecha de eliminación) cuando existan referencias históricas, de modo que los outfits previos no pierdan su trazabilidad.

### 5.5. Estilista inteligente

El usuario podrá solicitar un outfit proporcionando:

- Ocasión.  
- Estilo deseado.  
- Clima.  
- Otras preferencias (incluyendo colores deseados/evitados y si desea habilitar sugerencias de productos externos).

El estilista analizará estos datos junto con el perfil personal y las prendas disponibles, aplicando primero restricciones obligatorias y verificando la validez estructural del outfit antes de evaluar compatibilidad.

Podrá generar:

- **Outfits con prendas existentes:** combinaciones construidas exclusivamente con prendas disponibles del armario.
- **Outfits con sugerencias de productos externos:** combinaciones que incorporan productos adicionales sugeridos desde fuentes externas cuando la funcionalidad esté habilitada y el usuario lo solicite.

Los productos externos deberán identificarse claramente para diferenciarlos de las prendas propias y **nunca se convertirán automáticamente en prendas del armario**. Sus datos descriptivos y representación visual permitida se conservarán como snapshot histórico dentro del outfit.

### 5.6. Sistema de retroalimentación

El usuario podrá interactuar con las recomendaciones mediante:

- Valoración (puntuación y me gusta / no me gusta).  
- Motivos de aceptación o rechazo (generales o asociados a un elemento específico del outfit).  
- Edición o reemplazo de prendas del outfit.

Estas interacciones ayudarán a ajustar progresivamente las **preferencias inferidas** del usuario mediante reglas deterministas e idempotentes (sin entrenar modelos independientes por usuario). En la Etapa 9, el recálculo gradual de `preferencias_inferidas` se basa exclusivamente en valoraciones explícitas (no en ediciones de outfits) con prior neutro `k = 6`, afinidades acotadas en `[0.10, 0.90]` y ventana de las últimas 100 valoraciones, sin sobrescribir jamás `preferencias_declaradas` y sin alterar la fórmula del motor difuso v1.1 (cuya integración queda reservada para una futura versión v1.2).

Una valoración negativa de un outfit **no se interpretará automáticamente como rechazo de todas las prendas** que lo componen; deberá considerar el motivo y el elemento concreto cuando se indique.

### 5.7. Gestión de outfits e historial

El usuario podrá:

- Consultar el **historial completo** de outfits generados.  
- Marcar y quitar outfits como favoritos (quitar un favorito lo retira de favoritos, pero **no elimina el outfit del historial**).  
- **Editar outfits generando una nueva versión:** al modificar un outfit (reemplazar, agregar, quitar o reorganizar elementos), se crea una nueva versión (por ejemplo, versión 2) mientras la versión anterior (versión 1) permanece intacta en el historial. El sistema identificará claramente la relación entre versiones y cuál es la versión vigente.  
- Consultar explicaciones y detalles de cada versión.  
- Solicitar nuevas recomendaciones al estilista.

**Funcionalidad posterior (fuera del MVP):** ClawSET contempla a futuro la **creación manual de outfits desde cero** seleccionando prendas directamente del armario; esta funcionalidad queda fuera del alcance del MVP y del plan de implementación inicial.

### 5.8. Avatar virtual y maniquí

ClawSET ofrecerá dos modalidades de visualización.

**Avatar personalizado:**

El usuario podrá personalizar:

- Tono de piel.  
- Cabello y peinado.  
- Rostro y rasgos visuales.  
- Altura aproximada.  
- Proporciones corporales.  
- Accesorios.

Las medidas corporales serán opcionales.

**Maniquí virtual:**

El usuario podrá utilizar un modelo genérico sin proporcionar información corporal.

La prueba virtual avanzada, que simula cómo cae y se adapta la ropa al cuerpo, se considera una funcionalidad de mayor complejidad técnica.

### 5.9. Explicación de recomendaciones

Cada outfit incluirá una explicación de por qué fue recomendado.

Podrá considerar:

- Compatibilidad con el estilo del usuario.  
- Adecuación a la ocasión.  
- Adaptación al clima.  
- Preferencias de color.  
- Compatibilidad entre prendas.  
- Disponibilidad de las prendas.

Las explicaciones deberán basarse en los criterios realmente evaluados por el sistema.

## 6\. Arquitectura conceptual de inteligencia artificial

ClawSET utilizará una arquitectura híbrida.

**Modelo de visión:** Analiza las fotografías y extrae características visuales de las prendas.

**Perfil de usuario:** Almacena preferencias declaradas e inferidas por separado.

**Motor de lógica difusa:** Evalúa la compatibilidad de las combinaciones considerando criterios como estilo, ocasión, clima y preferencias personales.

**Generador de recomendaciones y explicaciones:** Presenta los outfits y comunica por qué fueron seleccionados.

**Retroalimentación:** Utiliza las valoraciones del usuario para ajustar progresivamente su perfil.

No será necesario entrenar un modelo completo e independiente para cada usuario. La personalización podrá comenzar mediante perfiles, puntuaciones y parámetros adaptativos.

## 7\. Privacidad, seguridad e idioma

- Cada usuario tendrá acceso únicamente a su propia información.  
- Las fotografías del armario y archivos temporales serán privados y nunca se expondrán mediante enlaces públicos permanentes ni rutas físicas del servidor.  
- Las fotografías cargadas tendrán un límite de 5 MB, solo aceptarán JPEG, PNG y WebP (rechazando SVG) y se procesarán para eliminar metadatos EXIF sensibles (como ubicación GPS).  
- Las preferencias y datos personales estarán protegidos.  
- Las medidas corporales y el avatar serán opcionales.  
- El usuario podrá modificar sus datos básicos y solicitar la eliminación lógica (desactivación) de su cuenta; una cuenta desactivada no podrá iniciar sesión ni acceder a recursos.  
- El backend verificará la sesión activa, el estado de la cuenta y la propiedad de los recursos antes de permitir cualquier consulta o modificación.  
- Las contraseñas se almacenarán mediante hash seguro (nunca en texto plano) y las sesiones se gestionarán mediante cookies seguras persistidas en PostgreSQL.  
- **Convención de idioma:** la interfaz de usuario estará en español, mientras que los identificadores técnicos y valores internos de la base de datos y la API utilizarán inglés de manera consistente.

## 8\. Tecnologías previstas

**Frontend:**

- HTML.  
- CSS.  
- JavaScript.

**Backend (monolito modular):**

- Node.js.  
- Express.  
- API REST.  
- Gestión de sesiones persistidas en PostgreSQL (por ejemplo, `express-session` + `connect-pg-simple`).

**Base de datos:**

- PostgreSQL.  
- SQL.

**Inteligencia artificial:**

- Proveedor externo de visión artificial para reconocimiento de prendas.  
- Motor propio de lógica difusa para compatibilidad.  
- Servicios de preferencias, recomendaciones y explicaciones.

**Herramientas auxiliares:**

- Python (para experimentación, procesamiento y pruebas del motor, sin requerir servidor independiente inicial).  
- Git y GitHub.  
- Antigravity IDE y Google Stitch (referencia visual).

Las dependencias y proveedores específicos de visión artificial, productos externos y visualización 3D se seleccionarán en la etapa técnica correspondiente.

## 9\. Alcance y etapas de desarrollo

El orden oficial y detallado de ejecución se encuentra en `docs/10_plan_implementacion.md` (única fuente de verdad para la secuencia de etapas). De forma resumida, el alcance del proyecto se organiza en los siguientes bloques progresivos:

### Bloque 1: Base funcional del MVP (Etapas 1 a 7 de `10_plan_implementacion.md`)

- Preparación del entorno, base de datos PostgreSQL y autenticación por sesiones (con desactivación lógica de cuenta; sin recuperación de contraseña).  
- Cuestionario de estilo omitible con historial de envíos y perfil de estilo (preferencias declaradas e inferidas).  
- Armario digital con 7 categorías principales fijas, subcategorías predeterminadas y personalizadas, carga segura de imágenes privadas y registro manual de prendas.  
- Integración progresiva del frontend para los módulos con backend operativo.  
- Primera versión del estilista con reglas controladas, restricciones obligatorias, validez estructural de outfits y persistencia en historial.

### Bloque 2: Inteligencia, personalización y productos externos (Etapas 8A, 8B, 9 y 10)

- **Etapa 8A:** visión artificial para análisis sugerido de prendas y confirmación/corrección manual.  
- **Etapa 8B:** motor de lógica difusa, evaluación de compatibilidad y generación de explicaciones basadas en criterios evaluados.  
- **Etapa 9:** historial completo, favoritos, edición versionada de outfits, valoraciones con motivos y actualización gradual de preferencias inferidas.  
- **Etapa 10:** sugerencias de productos externos claramente diferenciados y conservados mediante snapshots históricos.

### Bloque 3: Visualización opcional y entrega integral (Etapas 11 y 12)

- Avatar personalizable, maniquí genérico y medidas corporales opcionales.  
- Pruebas integrales, verificación de seguridad y preparación de entrega.

### Funcionalidades posteriores (fuera del MVP y del plan actual)

- Creación manual de outfits desde cero seleccionando prendas del armario.  
- Prueba virtual 3D avanzada con simulación física de caída de prendas.  
- Compartir outfits, recomendaciones sociales y comunidad de usuarios.  
- Integración directa con tiendas y compra dentro de la aplicación.

*(Nota: la recuperación de contraseña queda expresamente excluida del MVP y no se incluye en el plan actual.)*

## 10\. Criterio de éxito

### Criterio de éxito del núcleo funcional (Etapas 1 a 7)

1. Crear su cuenta, iniciar/cerrar sesión y, si lo desea, desactivar su cuenta de forma lógica.  
2. Completar u omitir el cuestionario inicial y gestionar sus preferencias declaradas.  
3. Registrar y administrar prendas en su armario bajo las siete categorías fijas y sus subcategorías personalizadas.  
4. Solicitar un outfit indicando ocasión, estilo, clima y preferencias, y recibir combinaciones estructuralmente válidas basadas en sus prendas disponibles.

### Criterio de éxito completo del producto inteligente (Etapas 8A a 9+)

5. Analizar fotografías de prendas mediante visión artificial y confirmar o corregir los atributos sugeridos.  
6. Recibir combinaciones evaluadas mediante lógica difusa junto con explicaciones basadas en los criterios realmente evaluados.  
7. Consultar el historial de outfits, editar outfits generando nuevas versiones sin perder las anteriores y valorar los resultados para ajustar gradualmente sus preferencias inferidas.

**Visión final:** ClawSET no busca únicamente decirle al usuario qué ponerse, sino ayudarlo a descubrir su estilo, aprovechar su armario y tomar decisiones de vestimenta con mayor facilidad y confianza.

&nbsp;