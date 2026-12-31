# ClawSET — Diseño de pantallas

**Versión:** 2.0  
**Documento:** 04 — Diseño de pantallas  
**Estado:** Diseño visual alineado con requisitos y plan de implementación.

## 1\. Objetivo

Documentar la estructura visual de ClawSET y registrar las pantallas diseñadas para escritorio y dispositivos móviles.

Google Stitch contiene los diseños visuales de referencia. Este documento permite identificar cada pantalla y establece criterios que deberán respetarse durante la implementación.

## 2\. Sistema de diseño

El proyecto cuenta con un sistema visual denominado:

**ClawSET \- Design System**

Sus características generales son:

- Paleta de lavandas suaves y blancos cálidos.  
- Tipografía editorial, moderna y legible.  
- Estética minimalista, elegante y relacionada con la moda.  
- Tarjetas y componentes con bordes ligeramente redondeados.  
- Jerarquía visual clara.  
- Componentes y estilos consistentes entre módulos.  
- Adaptación responsive para escritorio y dispositivos móviles.

Los diseños existentes en Stitch constituyen la referencia visual principal.

## 3\. Inventario de pantallas

### 3.1. Dashboard

- ClawSET — Dashboard (Escritorio).  
- ClawSET — Dashboard (Móvil).

Incluye bienvenida personalizada, acceso al estilista, recomendaciones, resumen del armario, perfil de estilo y avatar.

*(Nota de habilitación progresiva: los accesos y bloques del Dashboard correspondientes a módulos de etapas posteriores —Estilista, Outfits y Avatar— se habilitan progresivamente conforme se implemente su backend; durante la Etapa 6 no deben mostrarse como operativos accesos sin funcionalidad real.)*

### 3.2. Estilista inteligente

**Solicitud de outfit**

- ClawSET — Solicitar Outfit (Escritorio).  
- ClawSET — Solicitar Outfit (Móvil).

**Resultados**

- ClawSET — Resultados Estilista (Escritorio).  
- ClawSET — Resultados Estilista (Móvil).

**Detalle**

- ClawSET — Detalle de Outfit (Escritorio).  
- ClawSET — Detalle de Outfit (Móvil).

Permite configurar solicitudes (incluyendo la opción de sugerencias externas cuando la Etapa 10 esté habilitada), visualizar recomendaciones, consultar explicaciones, marcar favoritos, pasar a edición versionada y calificar outfits (reutilizando la vista o modal *Calificar Outfit* directamente desde resultados o detalle). También contempla avisos cuando el cuestionario inicial fue omitido o cuando el armario aún no cuenta con prendas suficientes.

### 3.3. Mi armario

**Vista principal**

- ClawSET — Mi Armario (Escritorio).  
- ClawSET — Mi Armario (Móvil).

**Registro**

- ClawSET — Agregar Prenda (Escritorio).  
- ClawSET — Agregar Prenda (Móvil).

**Análisis (Etapa 8A)**

- ClawSET — Análisis IA de Prenda (Escritorio).  
- ClawSET — Análisis IA de Prenda (Móvil).

**Confirmación**

- ClawSET — Confirmar Prenda (Escritorio).  
- ClawSET — Confirmar Prenda (Móvil).

**Detalle**

- ClawSET — Detalle de Prenda (Escritorio).  
- ClawSET — Detalle de Prenda (Móvil).

Permite buscar y filtrar prendas por las siete categorías principales fijas, subcategorías, color o disponibilidad; gestionar subcategorías personalizadas (mediante modal o panel integrado en *Mi Armario* sin requerir pantalla separada); cargar fotografías válidas (JPEG, PNG, WebP hasta 5 MB, rechazando SVG); registrar atributos manualmente (alternativa obligatoria cuando el análisis de IA no está habilitado o falla) o confirmando los sugeridos por IA; y editar, cambiar disponibilidad o eliminar lógicamente prendas desde *Detalle de Prenda* (con confirmación modal para eliminación).

### 3.4. Mis outfits

**Colección (Favoritos)**

- ClawSET — Mis Outfits (Escritorio).  
- ClawSET — Mis Outfits (Móvil).

**Historial**

- ClawSET — Historial de Recomendaciones (Escritorio).  
- ClawSET — Historial de Recomendaciones (Móvil).

**Detalle**

- ClawSET — Detalle de Outfit Guardado (Escritorio).  
- ClawSET — Detalle de Outfit Guardado (Móvil).

**Edición (Versionada)**

- ClawSET — Editar Outfit (Escritorio).  
- ClawSET — Editar Outfit (Móvil).

**Calificación**

- ClawSET — Calificar Outfit (Escritorio).  
- ClawSET — Calificar Outfit (Móvil).

Permite consultar favoritos e historial completo con trazabilidad de versiones (mostrando por defecto una tarjeta por cadena correspondiente a su versión vigente y ofreciendo un conmutador «Todas las versiones» que distingue visualmente versiones vigentes e históricas, además de navegación por la cadena completa en el detalle), quitar de favoritos sin eliminar del historial ni desmarcar versiones históricas, editar elementos generando una nueva versión que conserva intacta la anterior (exigiendo reemplazar prendas retiradas o no disponibles antes de guardar), consultar y actualizar valoraciones con motivos (`outfitElementId` exclusivo para `dislike_item`), y mostrar advertencias en outfits históricos cuando alguna prenda propia fue retirada del armario o marcada como no disponible. *(La creación manual de outfits desde cero queda fuera del MVP.)*

### 3.5. Perfil de estilo

**Perfil**

- ClawSET — Mi Perfil (Escritorio).  
- ClawSET — Mi Perfil (Móvil).

**Estilo**

- ClawSET — Mi Estilo (Escritorio).  
- ClawSET — Mi Estilo (Móvil).

**Preferencias**

- ClawSET — Editar Preferencias (Escritorio).  
- ClawSET — Editar Preferencias (Móvil).

**Cuestionario**

- ClawSET — Cuestionario de Estilo (Escritorio).  
- ClawSET — Cuestionario de Estilo (Móvil).

Permite consultar y editar datos básicos de cuenta, revisar por separado preferencias declaradas e inferidas, editar preferencias declaradas, consultar el historial de envíos del cuestionario o responderlo nuevamente, cerrar sesión y solicitar la desactivación lógica de la cuenta (mediante modal de confirmación dentro de *Mi Perfil*).

### 3.6. Avatar

**Vista principal**

- ClawSET — Mi Avatar (Escritorio).  
- ClawSET — Mi Avatar (Móvil).

**Personalización**

- ClawSET — Personalizar Avatar (Escritorio).  
- ClawSET — Personalizar Avatar (Móvil).

**Medidas**

- ClawSET — Medidas Corporales (Escritorio).  
- ClawSET — Medidas Corporales (Móvil).

**Maniquí**

- ClawSET — Maniquí Genérico (Escritorio).  
- ClawSET — Maniquí Genérico (Móvil).

La personalización y el registro de medidas son opcionales.

### 3.7. Acceso

**Bienvenida**

- ClawSET — Bienvenida (Escritorio).  
- ClawSET — Bienvenida (Móvil).

**Registro**

- ClawSET — Crear Cuenta (Escritorio).  
- ClawSET — Crear Cuenta (Móvil).

**Inicio de sesión**

- ClawSET — Iniciar Sesión (Escritorio).  
- ClawSET — Iniciar Sesión (Móvil).

*(Nota de alcance: la recuperación de contraseña queda **fuera del MVP**. Cualquier pantalla de borrador de "Recuperar Contraseña" existente en el lienzo original de Stitch queda excluida del alcance actual y **no debe implementarse ni enlazarse** desde Iniciar Sesión.)*

### 3.8. Configuración inicial (Onboarding)

**Bienvenida**

- ClawSET — Bienvenida Onboarding (Escritorio).  
- ClawSET — Bienvenida Onboarding (Móvil).

**Cuestionario**

- ClawSET — Cuestionario Inicial (Escritorio).  
- ClawSET — Cuestionario Inicial (Móvil).

**Resumen**

- ClawSET — Resumen del Perfil (Escritorio).  
- ClawSET — Resumen del Perfil (Móvil).

**Finalización**

- ClawSET — Onboarding Completado (Escritorio).  
- ClawSET — Onboarding Completado (Móvil).

*(El flujo de onboarding contempla una acción clara de **Omitir por ahora** para permitir ingresar a ClawSET sin completar el cuestionario de inmediato.)*

### 3.9. Estados vacíos

**Dashboard**

- ClawSET — Dashboard Sin Prendas (Escritorio).  
- ClawSET — Dashboard Sin Prendas (Móvil).

**Armario**

- ClawSET — Mi Armario Vacío (Escritorio).  
- ClawSET — Mi Armario Vacío (Móvil).

**Outfits**

- ClawSET — Mis Outfits Vacío (Escritorio).  
- ClawSET — Mis Outfits Vacío (Móvil).

**Historial**

- ClawSET — Historial Vacío (Escritorio).  
- ClawSET — Historial Vacío (Móvil).

**Estilista (armario insuficiente)**

- Estado de interfaz integrado dentro de *Solicitar Outfit* (Escritorio y Móvil), sin requerir pantalla separada: orienta al usuario a registrar o habilitar prendas mínimas antes de generar recomendaciones.

Estos estados orientan al usuario cuando todavía no tiene información o contenido registrado.

### 3.10. Correspondencia de pantallas con las etapas de implementación

Siguiendo el orden oficial definido en `docs/10_plan_implementacion.md`, las pantallas se integran progresivamente conforme su backend está disponible:

| Etapa (`10_plan_implementacion.md`) | Grupos de pantallas a integrar |
|---|---|
| **Etapa 6** | Acceso (Bienvenida, Crear Cuenta, Iniciar Sesión — sin recuperación de contraseña), Onboarding (con opción de omitir), Dashboard base y Dashboard Sin Prendas *(habilitando únicamente los módulos ya operativos; los accesos a Estilista, Outfits y Avatar se incorporan progresivamente en sus etapas)*, Perfil y Preferencias (incluyendo cuestionario y desactivación lógica), Mi Armario (Vista, Vacío, Agregar/Confirmar en modo manual, Detalle con edición/eliminación y modal de subcategorías). |
| **Etapa 7** | Estilista Inteligente (Solicitar Outfit con estado de armario insuficiente, Resultados y Detalle básico con prendas propias). |
| **Etapa 8A** | Mi Armario — Análisis IA de Prenda y flujo asistido en Confirmar Prenda (manteniendo alternativa manual). |
| **Etapa 8B** | Enriquecimiento visual en Resultados y Detalle del Estilista (explicaciones basadas en criterios evaluados y ordenamiento difuso). |
| **Etapa 9** | Mis Outfits (Colección favoritos, Vacío, Historial, Historial Vacío, Detalle con versiones y advertencias de prendas retiradas, Editar Outfit versionado y Calificar Outfit). |
| **Etapa 10** | Integración de sugerencias externas opcionales en Estilista (conmutador «Incluir sugerencias externas» desmarcado por defecto, banner contextual de estado `provider_disabled`/`provider_unavailable`/`no_matches`/`applied` y estado de error `503`), Mis Outfits (indicadores de sugerencia externa/demostración y placeholders), Detalle (ficha diferenciada con marca, tienda, precio referencial, disponibilidad, enlace HTTPS opcional y placeholder sin enlace al armario propio), Edición versionada (reemplazo por prenda propia, retiro y reorden) y Modal de valoraciones (`dislike_item` con nombre real y etiqueta externa). |
| **Etapa 11** | Mi Avatar, Personalizar Avatar, Medidas Corporales y Maniquí Genérico (opcionales). |

## 4\. Criterios de implementación visual

- Mantener la identidad visual del Design System.  
- Respetar la jerarquía y distribución de los diseños aprobados.  
- Mantener consistencia entre escritorio y móvil.  
- Adaptar los componentes a diferentes tamaños de pantalla.  
- Reutilizar componentes visuales cuando cumplan la misma función.  
- Evitar introducir estilos incompatibles con el sistema de diseño.  
- Mantener identificables las acciones principales y secundarias.  
- No sustituir las funcionalidades definidas en los requisitos por elementos meramente decorativos.

## 5\. Estados de interfaz adicionales

Durante la implementación se deberán contemplar los siguientes estados:

- Carga: cuando se procesan solicitudes, fotografías o recomendaciones.  
- Error: cuando una operación no puede completarse.  
- Sin resultados: cuando una búsqueda o filtro no encuentra coincidencias.  
- Confirmación: cuando una operación importante se completa.  
- Validación: cuando faltan datos o existen valores incorrectos.

Estos estados deberán mantener la identidad visual de ClawSET y comunicar claramente qué ocurrió y qué puede hacer el usuario.

## 6\. Referencia de diseño

Los diseños originales se encuentran en el proyecto de Google Stitch:

**Proyecto:** `ClawSET AI Stylist Dashboard`

Los nombres de las pantallas indicados en este documento permiten identificar los diseños correspondientes. Toda la interfaz visible para la usuaria estará en **español**.

Los diseños de Stitch son referencias visuales para la implementación; no sustituyen los requisitos funcionales, las exclusiones de alcance (como la exclusión de recuperación de contraseña del MVP) ni las decisiones de arquitectura del proyecto.

&nbsp;