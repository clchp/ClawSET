# **ClawSET — Mapa de navegación**

**Versión:** 2.0  
**Documento:** 03 — Mapa de navegación

## **1\. Objetivo**

Definir la estructura de navegación de ClawSET, identificando las pantallas principales, sus relaciones y los flujos que puede realizar el usuario dentro de la aplicación.

Este documento establece cómo se organiza la experiencia de navegación, sin definir todavía los detalles visuales de cada pantalla.

## **2\. Estructura general**

ClawSET tendrá las siguientes áreas principales:

1. Inicio de sesión y registro.  
2. Inicio o Dashboard.  
3. Mi armario.  
4. Estilista inteligente.  
5. Mis outfits.  
6. Mi perfil y preferencias.  
7. Mi avatar.

## **3\. Flujo de acceso**

### **3.1. Usuario no registrado**

El usuario podrá:

* Acceder a la pantalla de bienvenida.  
* Registrarse.  
* Iniciar sesión si ya tiene una cuenta.

### **3.2. Usuario registrado**

Después de iniciar sesión (si la cuenta se encuentra en estado activo `active`):

* Si todavía no completó ni omitió el onboarding inicial, accederá a la pantalla de bienvenida y cuestionario de estilo, con la opción explícita de **completarlo** o **omitirlo por ahora** para ingresar directamente al Dashboard.  
* Si ya completó el cuestionario o lo omitió previamente, accederá directamente al Dashboard.  
* Si la cuenta fue desactivada (eliminación lógica), el sistema impedirá el inicio de sesión y cualquier acceso a áreas privadas.

*(Nota de alcance: la recuperación de contraseña queda **fuera del MVP** y no forma parte de los flujos ni pantallas del alcance actual.)*

## **4\. Dashboard**

El Dashboard será el punto central de navegación de ClawSET.

Permitirá acceder a:

* Mi armario.  
* Estilista inteligente.  
* Mis outfits.  
* Mi perfil.  
* Mi avatar.

También podrá mostrar información resumida, como prendas registradas, outfits guardados y recomendaciones recientes.

## **5\. Mi armario**

El área del armario permitirá administrar las prendas del usuario.

### **Pantallas y acciones**

* **Vista del armario:** consultar las prendas registradas con paginación.  
* **Buscar y filtrar prendas:** filtrar por alguna de las siete categorías principales fijas (`Polos y blusas`, `Pantalones y jeans`, `Faldas y shorts`, `Vestidos y enterizos`, `Chaquetas y abrigos`, `Calzado`, `Accesorios`), por subcategoría, por estado de disponibilidad (`Disponible` / `No disponible`), por color o mediante búsqueda de texto.  
* **Gestionar subcategorías personalizadas:** crear, editar y desactivar/eliminar subcategorías propias dentro de las siete categorías principales fijas (no se permite crear categorías principales).  
* **Agregar prenda:** subir una fotografía válida (JPEG, PNG o WebP; máximo 5 MB; SVG rechazado) y registrar atributos de forma manual o asistida por IA.  
* **Analizar prenda (Etapa 8A):** visualizar los atributos sugeridos por la IA a partir de la fotografía.  
* **Confirmar o editar prenda:** revisar y corregir los atributos sugeridos antes de guardar, o ingresarlos manualmente si el análisis de IA no está disponible o falla.  
* **Detalle de prenda:** consultar su información completa.  
* **Editar prenda:** modificar sus atributos permitidos (desde el detalle o panel de edición).  
* **Cambiar disponibilidad:** indicar si una prenda está `Disponible` o `No disponible` para nuevas recomendaciones.  
* **Eliminar prenda:** retirar la prenda del armario activo mediante eliminación lógica cuando existan referencias históricas en outfits.

### **Flujos principales**

* **Flujo manual (disponible desde el MVP):** Vista del armario → Agregar prenda → Subir fotografía → Completar atributos manualmente → Guardar prenda.  
* **Flujo asistido por IA (Etapa 8A):** Vista del armario → Agregar prenda → Subir fotografía → Análisis de IA → Revisar o corregir atributos → Confirmar → Guardar prenda. *(Si falla el análisis de IA, el flujo permite continuar por la alternativa manual sin perder la fotografía cargada.)*

## **6\. Estilista inteligente**

Será el área desde donde el usuario solicitará recomendaciones de outfits.

### **Pantallas y acciones**

* **Aviso de cuestionario omitido (si aplica):** si el usuario omitió el cuestionario inicial, podrá invitársele a completarlo antes de generar recomendaciones personalizadas (o continuar con los parámetros de la solicitud).  
* **Estado de armario insuficiente:** si aún no existen prendas disponibles mínimas para armar un outfit estructuralmente válido, se informará claramente y se ofrecerá acceso directo a *Mi armario* para registrar prendas.  
* **Solicitud de outfit:** seleccionar ocasión, estilo deseado, clima, preferencias adicionales y (cuando la Etapa 10 esté habilitada) si desea incluir sugerencias de productos externos (`includeExternalSuggestions`, desactivado por defecto).  
* **Procesamiento de solicitud:** evaluar restricciones obligatorias, validez estructural, compatibilidad y preferencias del usuario.  
* **Resultados:** visualizar los outfits recomendados.  
* **Detalle de outfit recomendado:** consultar las prendas, sus etiquetas de origen (prenda propia vs. producto externo) y la explicación de la recomendación.  
* **Calificar outfit:** valorar el outfit (puntuación, me gusta / no me gusta y motivos opcionales generales o sobre un elemento específico) directamente desde los resultados o el detalle, sin necesidad de marcarlo como favorito primero.  
* **Marcar favorito / Editar / Regenerar:** marcar como favorito, pasar a edición (generando una nueva versión) o solicitar nuevas recomendaciones al estilista.

### **Flujo principal**

Estilista inteligente → Completar solicitud → Generar recomendaciones → Visualizar resultados → Consultar detalle → Calificar, marcar como favorito, editar (nueva versión) o regenerar recomendaciones.

Todos los outfits generados correctamente se conservan automáticamente en el historial. Los productos externos deben identificarse claramente y nunca se convierten en prendas del armario.

## **7\. Mis outfits**

Esta área permitirá administrar las combinaciones generadas por ClawSET y consultar su historial completo.

### **Pantallas y acciones**

* **Outfits favoritos (guardados):** consultar las combinaciones marcadas como favoritas.  
* **Historial de recomendaciones:** revisar todas las recomendaciones generadas y sus distintas versiones.  
* **Detalle de outfit:** visualizar sus prendas, su número de versión (identificando si es la versión vigente o una versión histórica), la explicación de la recomendación y advertencias si alguna prenda propia fue retirada (eliminada lógicamente) o marcada como no disponible.  
* **Editar outfit (versionado):** reemplazar, agregar, quitar o reorganizar elementos. Guardar una edición crea una **nueva versión** (por ejemplo, versión 2) mientras la versión anterior (versión 1) permanece intacta en el historial.  
* **Calificar outfit:** consultar la valoración actual, registrar o actualizar puntuación, me gusta / no me gusta y motivos (generales o asociados a un elemento específico).  
* **Quitar de favoritos:** retirar un outfit de la lista de favoritos sin eliminarlo del historial.

*(Nota de alcance: quitar un outfit de favoritos **no lo elimina del historial**. La creación manual de outfits desde cero seleccionando prendas del armario queda fuera del MVP como funcionalidad posterior.)*

### **Flujo principal**

Mis outfits (Favoritos o Historial) → Seleccionar outfit → Consultar detalle y versión → Marcar/quitar favorito, calificar o editar (creando una nueva versión).

## **8\. Mi perfil y preferencias**

Esta área permitirá administrar la información personal, la cuenta y las preferencias del usuario.

### **Pantallas y acciones**

* Consultar y actualizar datos básicos de la cuenta.  
* Consultar el estilo principal y los estilos secundarios.  
* Revisar por separado las **preferencias declaradas** y las **preferencias inferidas** por el sistema.  
* Modificar manualmente las preferencias declaradas (sin sobrescribir las inferidas).  
* Volver a responder o completar el cuestionario de estilo y consultar el historial de envíos (identificando el envío vigente).  
* Cerrar sesión.  
* **Desactivar cuenta (eliminación lógica):** solicitar la baja lógica de la cuenta con confirmación explícita, lo que invalida la sesión e impide futuros inicios de sesión conservando trazabilidad.

El perfil se actualiza a partir de las preferencias declaradas y, progresivamente, mediante ajustes controlados en las preferencias inferidas según la retroalimentación del usuario.

## **9\. Mi avatar**

El área del avatar permitirá configurar la representación visual del usuario.

### **Pantallas y acciones**

* Seleccionar un avatar personalizable.  
* Modificar características visuales, como tono de piel, cabello y accesorios.  
* Ajustar características físicas aproximadas.  
* Guardar los cambios.  
* Utilizar un maniquí genérico si no desea personalizar un avatar.

La personalización del avatar será opcional.

## **10\. Navegación principal**

Las áreas principales deberán estar disponibles mediante un mecanismo de navegación consistente.

Se propone una navegación principal que permita acceder a:

* Inicio.  
* Armario.  
* Estilista.  
* Outfits.  
* Perfil.

El acceso al avatar podrá realizarse desde el perfil o desde una sección dedicada del Dashboard.

La ubicación definitiva de los elementos de navegación se establecerá en el documento de diseño de pantallas.

## **11\. Reglas de navegación y acceso**

* Las áreas personales requieren que el usuario tenga una sesión activa y su cuenta esté en estado `active`.  
* Una cuenta desactivada (eliminada lógicamente) no podrá iniciar sesión ni acceder a ninguna sección ni archivo privado.  
* El usuario solo podrá acceder a su propio armario, perfil y outfits.  
* El cuestionario inicial puede omitirse durante el onboarding; las funcionalidades que requieran información de estilo podrán invitar a completarlo.  
* Las pantallas deberán permitir regresar a la sección anterior cuando corresponda.  
* Las operaciones de guardado, edición y eliminación deberán comunicar su resultado al usuario.  
* Si no existen prendas registradas, el área del armario deberá ofrecer una opción para agregar la primera prenda.  
* Si no existen prendas disponibles suficientes para conformar un outfit válido, el área del estilista deberá informar la situación y orientar al usuario para agregar o habilitar prendas en su armario.  
* Si no existen outfits favoritos o historial, las secciones correspondientes deberán orientar al usuario para generar su primer outfit.  
* Quitar un outfit de favoritos nunca lo elimina del historial; editar un outfit crea una nueva versión y conserva intacta la anterior.  
* El usuario podrá utilizar las funciones principales sin necesidad de configurar un avatar ni registrar medidas corporales.

## **12\. Consideraciones**

Este mapa define la navegación funcional de ClawSET, pero no determina:

* Colores y tipografías.  
* Distribución visual de los componentes.  
* Estilos de botones.  
* Animaciones y transiciones.  
* Diseño responsive detallado.

Estos aspectos se definirán en el documento de diseño de pantallas.

&nbsp;