# 08. Diseño del motor de inteligencia de ClawSET

**Versión:** 3.1  
**Estado:** Diseño funcional y calibración matemática v1.1 verificada en Python (Etapa 8B.2.1; pendiente de validación profesional)  
**Proyecto:** ClawSET

---

## 1. Objetivo

El motor de inteligencia es el componente encargado de analizar prendas, interpretar las preferencias de la usuaria y generar recomendaciones de outfits coherentes con el contexto de cada solicitud.

ClawSET no debe limitarse a combinar prendas por coincidencias de color. Debe considerar factores como:

- Ocasión.
- Estilo deseado.
- Clima.
- Preferencias declaradas.
- Preferencias inferidas a partir de interacciones.
- Características de las prendas.
- Compatibilidad entre prendas.
- Disponibilidad de las prendas.
- Preferencias adicionales indicadas en la solicitud.

El motor debe generar recomendaciones explicables y permitir que sus resultados mejoren mediante la retroalimentación de la usuaria.

## 2. Arquitectura del motor

El motor estará compuesto por los siguientes componentes:

### 2.1. Módulo de visión artificial

Responsable de analizar las imágenes de las prendas que la usuaria registra en su armario.

Puede identificar o estimar:

- Categoría principal.
- Tipo de prenda.
- Color predominante y colores secundarios.
- Tipo de estampado.
- Material aparente.
- Estilo visual estimado.
- Temporada o condiciones climáticas para las que podría resultar adecuada.

El resultado debe incluir niveles de confianza calibrados (`0..1`) únicamente cuando el proveedor de visión artificial los proporcione; en proveedores que no entregan probabilidades calibradas por campo (como Gemini REST `generateContent`), `confidence` se devuelve explícitamente como `null` sin inventar porcentajes ni interpretar texto verbal como probabilidad.

La identificación del material (`estimatedMaterial`) será considerada siempre una estimación visual, no una confirmación. La usuaria deberá confirmar y podrá corregir todos los atributos antes de guardar la prenda. Los resultados exitosos se almacenan en `archivos_subidos.atributos_ia_preliminares` como caché por `uploadId` (evitando llamadas duplicadas) y se copian a `prendas.atributos_ia` únicamente al confirmarse el registro definitivo.

**Importante:** el módulo de visión artificial analiza prendas individuales. No decide por sí solo si un outfit completo es adecuado ni crea prendas o subcategorías automáticamente.

### 2.2. Módulo de perfil de preferencias

Responsable de reunir la información necesaria para personalizar las recomendaciones.

Considerará:

- Respuestas originales del cuestionario inicial.
- Estilo principal declarado.
- Estilos secundarios declarados.
- Colores preferidos.
- Colores que la usuaria evita.
- Preferencias sobre tipos de prendas.
- Historial de solicitudes.
- Outfits marcados como favoritos (distinguiéndolos del historial general, que conserva todo outfit generado).
- Valoraciones y motivos de valoración.
- Cambios realizados manualmente en los outfits.

El sistema distinguirá estrictamente entre:

**Preferencias declaradas (`preferencias_declaradas`):** las que la usuaria expresa directamente en el cuestionario o edición manual.

**Preferencias inferidas (`preferencias_inferidas`):** las que el sistema estima gradualmente a partir de sus interacciones.

Las preferencias inferidas nunca reemplazan ni sobrescriben automáticamente las declaradas. La usuaria podrá revisar y modificar su perfil en cualquier momento. Asimismo, el cuestionario inicial es omitible durante el onboarding: si aún no se completó, el motor puede operar con las condiciones de la solicitud o el sistema puede invitar a completarlo para mejorar la personalización.

**Aclaración importante:** las respuestas del cuestionario y las interacciones personalizan recomendaciones mediante reglas y parámetros de perfil; no entrenan automáticamente un modelo de IA por usuaria.

### 2.3. Motor de lógica difusa

Será el componente encargado de evaluar la compatibilidad entre prendas y determinar qué tan apropiado puede resultar un outfit para una solicitud.

Se utilizará lógica difusa porque conceptos como elegancia, informalidad, comodidad o compatibilidad no siempre pueden representarse mediante condiciones estrictas.

Por ejemplo, un jean oscuro no tiene necesariamente un único nivel de formalidad. Su percepción puede cambiar dependiendo de la blusa, los zapatos y los accesorios con los que se combine.

El motor evaluará grados de pertenencia a conjuntos difusos, en lugar de depender exclusivamente de respuestas binarias como verdadero o falso.

### 2.4. Generador de explicaciones

Responsable de transformar los resultados del motor en explicaciones comprensibles.

Ejemplo:

"Te recomendamos este outfit porque combina prendas de tonos neutros, mantiene un estilo casual elegante y es adecuado para el clima indicado."

Las explicaciones deben basarse en los atributos y resultados realmente utilizados para generar la recomendación.

No debe inventar características de las prendas ni afirmar que una combinación cumple una condición que no fue evaluada.

### 2.5. Módulo de retroalimentación y personalización

Responsable de registrar las interacciones de la usuaria y utilizarlas para actualizar sus preferencias inferidas.

Ejemplos:

- Si guarda frecuentemente outfits con determinados colores, el sistema puede aumentar la afinidad estimada hacia esos colores.
- Si rechaza repetidamente determinados estilos, el sistema puede reducir su afinidad estimada hacia ellos.
- Si reemplaza una prenda, el sistema puede registrar qué característica de la combinación anterior no le convenció, cuando la usuaria proporcione esa información.

Los cambios en las preferencias inferidas deben ser graduales y revisables.

Guardar interacciones no significa entrenar automáticamente un modelo de inteligencia artificial. La adaptación inicial se implementará mediante reglas de actualización y análisis de interacciones.

## 3. Flujo general de generación de outfits

Cuando la usuaria solicita un outfit, el módulo de estilista (`M4`) entrega al motor (`M5`) el contexto de la solicitud, el perfil y las prendas candidatas, y el motor sigue este **orden obligatorio**:

1. **Aplicar restricciones obligatorias** sobre las prendas y el contexto de la solicitud.
2. **Verificar la validez estructural del outfit** generando únicamente combinaciones válidas según los roles de las categorías fijas (`rol_outfit`).
3. **Evaluar compatibilidad mediante el motor de lógica difusa** sobre las combinaciones estructuralmente válidas.
4. **Generar puntuaciones, ordenar resultados y construir explicaciones** basadas únicamente en los criterios realmente evaluados.
5. **Devolver las recomendaciones** al módulo de estilista (`M4`) para su persistencia en el historial (`M6`) y presentación a la usuaria.

*(Las interacciones posteriores —favoritos, ediciones versionadas y valoraciones— alimentan posteriormente el módulo de retroalimentación para ajustar de forma gradual las preferencias inferidas.)*

### 3.1. Restricciones obligatorias (paso 1)

Las restricciones obligatorias se aplican **siempre antes** de construir o puntuar combinaciones en el motor difuso:

- Excluir cualquier prenda con `estado = 'unavailable'` o con `fecha_eliminacion IS NOT NULL`.
- Garantizar que todas las prendas propias pertenezcan a la usuaria autenticada.
- Excluir prendas que incumplan una restricción explícita de la solicitud (por ejemplo, colores evitados o prendas excluidas manualmente).
- Evitar duplicar una misma prenda o asignar elementos contradictorios en un mismo rol dentro de una combinación.

Estas reglas son deterministas y nunca se compensan con una puntuación difusa alta.

### 3.2. Estructura mínima de outfit válido (paso 2)

El motor opera exclusivamente sobre el campo `rol_outfit` de las **siete categorías principales fijas** controladas por ClawSET (`upper_body`, `lower_body`, `full_body`, `outerwear`, `footwear`, `accessory`), sin depender nunca de nombres de categorías escritos en código ni de subcategorías personalizadas para determinar estructura.

Una combinación se considera **estructuralmente válida** si cumple exactamente una de estas dos plantillas base:

1. **Outfit de dos piezas:** `1 upper_body` (*Polos y blusas*) + `1 lower_body` (*Pantalones y jeans* o *Faldas y shorts*) + `1 footwear` (*Calzado*).
2. **Outfit de prenda completa:** `1 full_body` (*Vestidos y enterizos*) + `1 footwear` (*Calzado*).

**Capas opcionales según clima y ocasión:**

- `outerwear` (*Chaquetas y abrigos*): opcional; priorizado ante clima frío, lluvia o formalidad.
- `accessory` (*Accesorios*): opcional (0 o más elementos compatibles sin duplicados).

**Reglas de control:**

- **Armario insuficiente:** si las prendas disponibles no permiten formar al menos una combinación estructuralmente válida (y las sugerencias externas no están habilitadas), el motor informa qué roles mínimos faltan en lugar de devolver combinaciones incompletas o inventar prendas.
- **Acotación combinatoria:** cuando el armario contiene muchas prendas por rol, se pre-selecciona un subconjunto acotado de candidatas elegibles antes de generar el producto combinatorio, manteniendo tiempos de respuesta razonables.

## 4. Especificación técnica y matemática del motor de lógica difusa (Etapa 8B.1)

Esta sección consolida el diseño conceptual y matemático del motor difuso de compatibilidad de outfits de ClawSET previo a su calibración en Python (`Etapa 8B.2`) e implementación en Node.js (`Etapa 8B.3`).

> **Principio epistemológico:** El motor difuso de ClawSET no pretende presentar gustos estéticos como verdades científicas universales. Cada componente clasifica explícitamente el origen de sus decisiones en cuatro niveles:
> - **[PUB]** Fundamentado en evidencia o principios de publicaciones académicas verificadas.
> - **[PROF]** Derivado de criterios profesionales habituales de estilismo e ingeniería de sistemas difusos.
> - **[HIP]** Propuesto como hipótesis inicial de diseño ante ausencias de norma objetiva o limitaciones de datos.
> - **[VAL]** Requiere validación empírica posterior (experimentos en Python y revisión con especialistas de estilismo / usuarias).

### 4.1. Fundamento conceptual y revisión de fuentes

El diseño se apoya en literatura verificada sobre armonía cromática, compatibilidad de moda, personalización, confort térmico y sistemas Mamdani. Se registra expresamente qué afirmación respalda realmente cada fuente (y qué no cubre), evitando extrapolar conclusiones más allá de lo verificado en los registros bibliográficos y resúmenes indexados:

| Área | Fuente verificada | Qué respalda realmente | Qué NO respalda / Límite en ClawSET |
|---|---|---|---|
| **Color** | O'Connor (2010), *Colour harmony revisited*, *Color Research & Application*, `10.1002/col.20578` | No existe consenso universal ni objetivo sobre «armonía cromática»; las teorías históricas (Newton, Goethe, Chevreul, Munsell, Itten) contienen definiciones contradictorias y ambiguas. | Impide justificar reglas rígidas del tipo «dos colores siempre/nunca combinan». |
| **Color** | Ou & Luo (2006), *A colour harmony model for two-colour combinations*, *Color Research & Application*, 31(3), 191–204 | Experimento psicofísico con 1,431 pares en CIELAB (17 observadores): la armonía depende de **matiz, luminosidad y croma**; el matiz igual/cercano fue el principio clásico con mayor poder predictivo individual, mientras la luminosidad suele favorecer contraste moderado. | Sus ecuaciones cuantitativas requieren CIELAB continuo ($L^*, a^*, b^*$). ClawSET hoy solo dispone de 12 etiquetas nominales de color, por lo que no se aplican sus coeficientes numéricos exactos. |
| **Color** | Li et al. (2025), *Establishing colour harmony evaluation and recommendation model for clothing colour matching*, *Fashion and Textiles*, `10.1186/s40691-025-00433-y` | Experimento psicofísico específico de vestimenta: la percepción contemporánea de armonía en ropa difiere significativamente de teorías clásicas heredadas, exigiendo contraste con percepción humana actual. | No fija una matriz universal de 12 etiquetas; refuerza que nuestras reglas cromáticas iniciales son hipótesis sujetas a validación humana. |
| **Color + Fuzzy** | Shamoi, Inoue & Kawanaka (2020), *Modeling aesthetic preferences: Color coordination and fuzzy sets*, *Fuzzy Sets and Systems*, 395, 217–234, `10.1016/j.fss.2019.02.014` | La apreciación estética del color en ropa es subjetiva e imprecisa, por lo que conjuntos difusos y variables lingüísticas son adecuados; la preferencia global integra armonía cromática + preferencia personal por colores básicos. | Emplea espacio continuo FHSI (Fuzzy HSI). ClawSET adopta la separación conceptual (armonía general vs. preferencia personal) y el uso de lógica difusa, reconociendo la menor granularidad de sus 12 colores. |
| **Estilo** | Vaccaro et al. (2016), *The Elements of Fashion Style*, ACM UIST, `10.1145/2984511.2984573` | Sobre >500,000 outfits de Polyvore, los conceptos de alto nivel (estilos, estaciones, eventos) emergen de la interacción de atributos de bajo nivel (color, material, silueta, detalles). | No proporciona reglas explícitas para el catálogo de 10 estilos de ClawSET; justifica integrar múltiples atributos y contexto en lugar de una sola etiqueta. |
| **Estilo y Explicabilidad** | Mo, Zou & Wong (2022), *Neural stylist: Towards online styling service*, *Expert Systems with Applications*, 203, 117333, `10.1016/j.eswa.2022.117333` | Un servicio de estilismo digital útil requiere evaluaciones **explicables** basadas en rasgos visuales y semánticos, más allá de una etiqueta binaria opaca. | Su implementación usa CNNs visuales-semánticas entrenadas; ClawSET adopta el principio de explicabilidad mediante reglas difusas trazables. |
| **Moda e IA** | Shirkhani et al. (2023), *Study of AI-Driven Fashion Recommender Systems*, *SN Computer Science*, `10.1007/s42979-023-01932-9` | Revisión de 10 años: en moda predomina la **compatibilidad/complementariedad** entre piezas distintas (outfit completo) frente a la simple similitud; el dominio es subjetivo y multimodal. | No define fórmulas de puntuación difusa; justifica no exigir etiquetas idénticas entre prendas y evaluar el outfit completo. |
| **Personalización** | Abugabah, Cheng & Wang (2020), *Learning Context-Aware Outfit Recommendation*, *Symmetry*, 12(6), 873, `10.3390/sym12060873` | Integrar contexto y preferencias individuales junto con compatibilidad visual mejora la recomendación respecto a enfoques descontextualizados. | Su método de Markov secuencial sobre compras no aplica aún en 8B (sin historial de retroalimentación hasta Etapa 9). |
| **Personalización** | Nie et al. (2023), *Attention-Based Personalized Compatibility Learning for Fashion Matching*, *Applied Sciences*, 13(17), 9638, `10.3390/app13179638` | Separar la compatibilidad intrínseca entre prendas (color, forma, material, patrón) de la afinidad personal del usuario supera a los modelos puramente genéricos. | Su arquitectura neuronal PCE-Net + BPR no se adopta en el MVP; sí se adopta la separación arquitectónica entre compatibilidad general y afinidad personal. |
| **Confort térmico** | Islam, Golovin & Dolez (2023), *Clothing Thermophysiological Comfort: A Textile Science Perspective*, *Textiles*, 3(4), 431–460, `10.3390/textiles3040024` | El confort termofisiológico real depende de resistencia térmica seca, resistencia evaporativa, transferencia de calor/humedad, microclima de cámara de aire piel-prenda y propiedades textiles físicas. | **Confirma que ClawSET NO puede calcular confort termofisiológico real** con sus atributos actuales; solo realiza una estimación heurística de adecuación climática. |
| **Inferencia difusa** | MathWorks — *Fuzzy Logic Toolbox* (`mamfis`, `trimf`, `trapmf`, `centroid`, `AggregationMethod`) | Formaliza sistemas Mamdani con funciones triangulares/trapezoidales, operadores `min`/`max`, pesos de regla, agregación (`max` / `sum`) y desfuzzificación por centroide discreto. | Los parámetros específicos del dominio de moda no provienen de MathWorks y deben calibrarse en `Etapa 8B.2`. |

*(Nota de verificación: las fuentes académicas anteriores fueron verificadas mediante sus DOIs y registros/resúmenes publicados; cuando no se consultó el texto íntegro bajo suscripción, no se adoptaron constantes numéricas ni ecuaciones no verificadas de dichos trabajos.)*

### 4.2. Arquitectura matemática del motor difuso

ClawSET adopta un **Sistema de Inferencia Difusa tipo Mamdani Ponderado por Capas** **[PUB/PROF]** ejecutado sobre las combinaciones que ya superaron los pasos deterministas obligatorios (Secciones 3.1 y 3.2):

1. **Evaluabilidad y extracción de características ($x_d \in [0, 1]$):** para cada una de las 5 dimensiones $d \in \{C, S, O, W, P\}$, un extractor puro determina primero si existe información suficiente (`evaluable: true | false`) y, en caso afirmativo, calcula un índice normalizado $x_d \in [0, 1]$ junto con la traza estructurada de evidencia utilizada.
2. **Redistribución de pesos sobre dimensiones evaluables ($D_{\text{eval}}$):** toda dimensión con `evaluable = false` se omite (nunca se rellena con `0.5`) y los pesos base $w_d^0$ de las dimensiones activas se renormalizan exactamente:
   $$w_d = \frac{w_d^0}{\sum_{k \in D_{\text{eval}}} w_k^0}, \qquad \sum_{d \in D_{\text{eval}}} w_d = 1$$
3. **Fuzzificación (`trapmf` / `trimf`):** cada entrada $x_d$ se mapea a tres conjuntos difusos lingüísticos (`low`, `medium`, `high`), definidos mediante funciones trapezoidales y triangulares estándar (MathWorks `trapmf` y `trimf`) **[PUB]**:
   - **Triangular (`trimf`):**
     $$\mu_{\text{tri}}(x; a, b, c) = \max\!\left(\min\!\left(\frac{x - a}{b - a},\; \frac{c - x}{c - b}\right),\; 0\right)$$
   - **Trapezoidal (`trapmf`):**
     $$\mu_{\text{trap}}(x; a, b, c, d) = \max\!\left(\min\!\left(\frac{x - a}{b - a},\; 1,\; \frac{d - x}{d - c}\right),\; 0\right)$$
     *(con hombro izquierdo $a = b = 0$ valiendo $1$ en $[0, c]$, y hombro derecho $c = d = 1$ valiendo $1$ en $[b, 1]$).*
4. **Evaluación de reglas e implicación (`min`):**
   - Conjunción `AND`: operador $\min(\mu_1, \mu_2, \dots)$ **[PUB]**.
   - Disyunción `OR`: operador $\max(\mu_1, \mu_2, \dots)$ **[PUB]**.
   - Negación `NOT`: $1 - \mu$ **[PUB]**.
   - Implicación Mamdani sobre el consecuente $B_r$: recorte (*clipping*) $\mu'_r(y) = \min(\alpha_r, \mu_{B_r}(y))$, escalado por el peso efectivo de la regla $\omega_r > 0$ **[PUB]**.
   - **Omisión limpia:** toda regla cuyo antecedente dependa de una dimensión $d \notin D_{\text{eval}}$ no se activa (evitando contradicciones e inferencias ficticias).
5. **Agregación de reglas (`algebraic_sum` — actualizado en Calibración v1.1):**
   - Tras comparar experimentalmente en Python (`Etapa 8B.2`) los tres operadores acotados (`max`, `bounded_sum` y `algebraic_sum`) frente a la suma sin acotar de v1.0 (`max_mu = 1.1929 > 1.0`), se adopta definitivamente la **suma algebraica / probabilística (`algebraic_sum`)** **[PUB/PROF]**:
     $$\mu_{\text{agg}}(y) = 1 - \prod_{r \in R_{\text{activas}}} \Big(1 - \omega_r \cdot \min\!\big(\alpha_r,\; \mu_{B_r}(y)\big)\Big)$$
   - **Justificación matemática y experimental:** garantiza estrictamente $\mu_{\text{agg}}(y) \in [0, 1]$ (t-conorma estándar), evita el colapso de consenso entre dimensiones de Capa A observado en `max` (que falló `ESC-10 > ESC-24`), elimina la saturación plana en `1.0` de `bounded_sum` (`11`–`37` puntos saturados) y conserva suavidad y poder discriminativo.
6. **Desfuzzificación mediante centroide discreto (`centroid`):** sobre la malla discreta $Y = \{0, 1, 2, \dots, 100\}$ ($N = 101$ puntos) **[PUB]**:
   $$y^* = \text{round}_2\!\left(\frac{\sum_{i=0}^{100} \mu_{\text{agg}}(y_i)\cdot y_i}{\sum_{i=0}^{100} \mu_{\text{agg}}(y_i)}\right) \in [0.00,\; 100.00]$$
   Protegido contra división entre cero (si $D_{\text{eval}} = \emptyset$ o $\sum \mu_{\text{agg}}(y_i) = 0$, se aplica la política de respaldo de la Sección 4.7 devolviendo `compatibilityScore = null`).

### 4.3. Diseño detallado de las cinco dimensiones y variables lingüísticas

Todas las entradas se normalizan en el rango $x_d \in [0, 1]$. En la **calibración v1.1** (`Etapa 8B.2.1`) se sustituyó la partición inicial v1.0 (cuyo cruce real caía a `0.4444 < 0.50` y cuya meseta `[0.75, 1.00]` impedía distinguir `0.78` de `0.95`) por una **partición Ruspini exacta con transición gradual** **[PROF/HIP/VAL]**:

| Conjunto de entrada | Función | Parámetros v1.1 $[a, b, c(, d)]$ | Referencia v1.0 (histórica) | Origen |
|---|---|---|---|---|
| **Baja** / **Poco adecuada** (`low`) | `trapmf` | $[0.00,\; 0.00,\; 0.15,\; 0.50]$ | $[0.00,\; 0.00,\; 0.25,\; 0.45]$ | **[PROF/HIP/VAL]** |
| **Media** / **Moderadamente adecuada** (`medium`) | `trimf` | $[0.15,\; 0.50,\; 0.90]$ | $[0.25,\; 0.50,\; 0.75]$ | **[PROF/HIP/VAL]** |
| **Alta** / **Muy adecuada** (`high`) | `trapmf` | $[0.50,\; 0.90,\; 1.00,\; 1.00]$ | $[0.55,\; 0.75,\; 1.00,\; 1.00]$ | **[PROF/HIP/VAL]** |

*Propiedades matemáticas formalmente verificadas sobre 1,001 puntos en $[0, 1]$:*
- **Partición Ruspini exacta:** $\mu_{\text{low}}(x) + \mu_{\text{medium}}(x) + \mu_{\text{high}}(x) = 1.0000$ en todo $[0, 1]$, incluidos los extremos `0.0` y `1.0`.
- **Cobertura sin depresiones:** $\max(\mu_{\text{low}}, \mu_{\text{medium}}, \mu_{\text{high}}) \ge 0.50$ en todo el dominio (cruces exactos en `0.325` y `0.70`, ambos con grado `0.50`).
- **Discriminación en zona alta:** diferencia limpiamente valores buenos (`x = 0.78 → 0.70 Alta / 0.30 Media`) de valores excelentes (`x = 0.95 → 1.00 Alta`), eliminando empates artificiales como `ESC-20A == ESC-20B`.

**Mecanismo de agregación en extractores v1.1 (`worstStructuralBlend = 0.25`):**
Para evitar que un promedio favorable oculte una incompatibilidad severa en una prenda estructural (ej. calzado deportivo con vestido formal en `ESC-05` o camisa de verano a 10 °C en `ESC-22`), los extractores de `C` (pares), `S`, `O` y `W` combinan el promedio ponderado por rol visual con el mínimo entre **piezas estructurales** (`upper_body`, `lower_body`, `full_body`, `footwear`, `outerwear`), excluyendo explícitamente los accesorios del término mínimo para que no dominen la evaluación:
$$v_{\text{sub}} = 0.75 \cdot \bar{v}_{\text{ponderado}} + 0.25 \cdot \min_{i \in \text{estructurales}} v_i$$
*(Parámetros `roleVisualWeights`, `structuralRoles`, `worstStructuralBlend: 0.25` y `strongNeutralAnchorRatio: 0.45` centralizados en `fuzzyConfig.v1.json`; prendas sin atributos opcionales se excluyen tanto del promedio como del mínimo sin penalización.)*

#### Variable de salida: Compatibilidad general del outfit ($Y \in [0, 100]$)

| Conjunto de salida | Función | Parámetros en $[0, 100]$ | Centroide unitario ($h=1$) | Origen |
|---|---|---|---|---|
| **Muy baja** (`very_low`) | `trapmf` | $[0,\; 0,\; 10,\; 25]$ | $\approx 9.29$ | **[HIP/VAL]** |
| **Baja** (`low`) | `trimf` | $[15,\; 30,\; 45]$ | $30.00$ | **[HIP/VAL]** |
| **Media** (`medium`) | `trimf` | $[35,\; 55,\; 75]$ | $55.00$ | **[HIP/VAL]** |
| **Alta** (`high`) | `trimf` | $[60,\; 77.5,\; 95]$ | $77.50$ | **[HIP/VAL]** |
| **Muy alta** (`very_high`) | `trapmf` | $[80,\; 90,\; 100,\; 100]$ | $\approx 92.22$ | **[HIP/VAL]** |

*(El uso de hombros en `[0, 25]` y `[80, 100]` evita emitir un `100.00` o `0.00` absoluto, coherente con el carácter estimativo y subjetivo de la puntuación.)*

---

#### Dimensión 1: Compatibilidad cromática ($C$)

- **Datos disponibles hoy en ClawSET:** `prendas.color_principal` (obligatorio, 12 valores oficiales: `black`, `white`, `gray`, `beige`, `brown`, `blue`, `green`, `red`, `pink`, `purple`, `yellow`, `orange`), `prendas.colores_secundarios` (opcional, array de 12 valores), `prendas.estampado` (texto libre opcional) y `rol_outfit` (permite aproximar el peso visual relativo de cada prenda).
- **Datos ausentes que limitarían mayor precisión:** coordenadas continuas CIELAB ($L^*, a^*, b^*$) o FHSI (matiz exacto, croma/saturación real, luminosidad real), porcentaje de área visual por color y subtono cálido/frío.
- **Regla anti-dogmatismo [PUB: O'Connor 2010; Li et al. 2025]:** no existen pares de colores «prohibidos universalmente» ni reglas absolutas; se evalúa la estructura global del conjunto en cuatro subcomponentes ponderados **[PROF/HIP/VAL]**:
  1. **Estructura y carga de paleta ($0.30$):** distingue neutros (`black`, `white`, `gray`, `beige`, `brown`) de cromáticos (`blue`, `green`, `red`, `pink`, `purple`, `yellow`, `orange`). Favorece paletas neutras, monocromáticas o de 1–2 cromáticos anclados con neutros; penaliza gradualmente la sobrecarga de 3 o más cromáticos distintos sin anclaje neutro.
  2. **Relación cromática entre prendas ponderada por peso visual ($0.35$):** pondera los pares según área estimada por rol (`full_body: 2.0`, `upper_body: 1.4`, `lower_body: 1.4`, `outerwear: 1.3`, `footwear: 0.9`, `accessory: 0.6`). Evalúa afinidad orientativa sobre círculo aproximado de los 7 cromáticos y su relación con neutros (monocromático/análogo y neutro+cromático en zona alta; contraste complementario con anclaje neutro en zona media-alta como contraste intencional válido; múltiples cromáticos no análogos sin ancla en zona baja-media).
  3. **Contraste de luminosidad aproximado ($0.20$):** inspirado en Ou & Luo (2006) **[PUB]** pero aproximado mediante niveles nominales de luminosidad (`oscuro`: `black`, `brown`, `purple`; `medio`: `gray`, `blue`, `green`, `red`, `orange`; `claro`: `white`, `beige`, `pink`, `yellow`) **[HIP/VAL]**. Favorece contraste moderado entre prendas principales sin penalizar bloques monocromáticos intencionales (ej. total *black* o total *white*/*beige*).
  4. **Cohesión de distribución y colores secundarios ($0.15$):** valora la repetición de color entre prendas principales, calzado o accesorios (puente de color) y reduce la puntuación si varios colores secundarios distintos introducen ruido visual sin repetición.
- **Evaluabilidad:** siempre evaluable en outfits estructuralmente válidos (`color_principal` es obligatorio en todas las prendas).

#### Dimensión 2: Compatibilidad estilística ($S$)

- **Datos disponibles hoy en ClawSET:** `prendas.estilos_asociados` (opcional, 10 valores oficiales: `casual`, `minimalist`, `classic`, `elegant`, `romantic`, `streetwear`, `sporty`, `bohemian`, `edgy`, `preppy`), `solicitudes_outfit.estilo_deseado` (opcional), `rol_outfit`/`categoria_codigo`, `prendas.material` (texto libre opcional) y `prendas.estampado` (texto libre opcional).
- **Principio [PUB: Shirkhani 2023; Vaccaro 2016]:** no exige que todas las prendas compartan exactamente la misma etiqueta de estilo; evalúa complementariedad entre estilos afines, relación entre prendas principales y complementarias y consistencia con `desiredStyle` cuando la usuaria lo solicita. *(Para evitar doble conteo con la dimensión $P$, el estilo del perfil `mainStyle`/`secondaryStyles` se evalúa en $P$, mientras $S$ evalúa la coherencia del outfit y el `desiredStyle` de la solicitud.)*
- **Matriz inicial de afinidad entre los 10 estilos ($A_{\text{style}} \in [0, 1]$, simétrica) [PROF/HIP/VAL]:**

| Estilo | `casual` | `minimalist` | `classic` | `elegant` | `romantic` | `streetwear` | `sporty` | `bohemian` | `edgy` | `preppy` |
|---|---|---|---|---|---|---|---|---|---|---|
| `casual` | 1.00 | 0.82 | 0.72 | 0.45 | 0.62 | 0.80 | 0.78 | 0.72 | 0.60 | 0.70 |
| `minimalist` | 0.82 | 1.00 | 0.88 | 0.80 | 0.58 | 0.65 | 0.55 | 0.48 | 0.65 | 0.72 |
| `classic` | 0.72 | 0.88 | 1.00 | 0.88 | 0.70 | 0.38 | 0.30 | 0.42 | 0.42 | 0.85 |
| `elegant` | 0.45 | 0.80 | 0.88 | 1.00 | 0.80 | 0.25 | 0.15 | 0.45 | 0.52 | 0.72 |
| `romantic` | 0.62 | 0.58 | 0.70 | 0.80 | 1.00 | 0.30 | 0.22 | 0.80 | 0.38 | 0.70 |
| `streetwear` | 0.80 | 0.65 | 0.38 | 0.25 | 0.30 | 1.00 | 0.85 | 0.45 | 0.82 | 0.42 |
| `sporty` | 0.78 | 0.55 | 0.30 | 0.15 | 0.22 | 0.85 | 1.00 | 0.30 | 0.48 | 0.40 |
| `bohemian` | 0.72 | 0.48 | 0.42 | 0.45 | 0.80 | 0.45 | 0.30 | 1.00 | 0.50 | 0.45 |
| `edgy` | 0.60 | 0.65 | 0.42 | 0.52 | 0.38 | 0.82 | 0.48 | 0.50 | 1.00 | 0.38 |
| `preppy` | 0.70 | 0.72 | 0.85 | 0.72 | 0.70 | 0.42 | 0.40 | 0.45 | 0.38 | 1.00 |

- **Subcomponentes de $x_S$ (normalizados dinámicamente según datos presentes):**
  1. **Coherencia interna entre prendas ($0.55$ si existe `desiredStyle`, o $0.85$ si no):** para cada par de prendas con estilos declarados, se toma la afinidad máxima entre sus etiquetas ponderada por importancia del rol (`core` > `outerwear`/`footwear` > `accessory`).
  2. **Alineación con `request.desiredStyle` ($0.35$, solo si se indicó en la solicitud):** promedio ponderado por rol de la mejor afinidad de cada prenda etiquetada con `desiredStyle`.
  3. **Coherencia de estampados y materiales ($0.10$–$0.15$, solo si al menos 2 prendas declaran `pattern` o `material`):** valora equilibrio entre prendas lisas y un máximo de 1 estampado protagonista (reduciendo levemente ante 2+ estampados complejos competidores) y detecta contrastes abruptos de registro textil (ej. tejidos técnicos deportivos frente a telas de gala). Si faltan `pattern`/`material`, se omite sin penalizar.
- **Evaluabilidad:** evaluable si al menos 2 prendas del outfit poseen `associatedStyles` no vacío, O si existe `request.desiredStyle` y al menos 1 prenda posee `associatedStyles` no vacío. En caso contrario, $S$ se omite.

#### Dimensión 3: Adecuación a la ocasión ($O$)

- **Datos disponibles hoy en ClawSET:** `solicitudes_outfit.ocasion` (obligatorio, 7 valores oficiales), `prendas.estilos_asociados`, `categorias_prenda.codigo`/`rol_outfit` y pistas opcionales de `material`/`estampado`.
- **Regla clave:** las expectativas de vestimenta por ocasión **nunca** operan como restricciones eliminatorias; expresan grados de adecuación difusa (`Poco adecuada`, `Moderadamente adecuada`, `Muy adecuada`).
- **Matriz inicial de adecuación Estilo × Ocasión ($M_{\text{occ}} \in [0, 1]$) [PROF/HIP/VAL]:**

| Estilo \ Ocasión | `daily` | `work_study` | `formal_events` | `parties` | `dates` | `sports` | `travel` |
|---|---|---|---|---|---|---|---|
| `casual` | 0.95 | 0.75 | 0.25 | 0.55 | 0.68 | 0.60 | 0.95 |
| `minimalist` | 0.88 | 0.92 | 0.78 | 0.72 | 0.82 | 0.42 | 0.85 |
| `classic` | 0.80 | 0.95 | 0.88 | 0.68 | 0.82 | 0.20 | 0.75 |
| `elegant` | 0.45 | 0.78 | 0.98 | 0.90 | 0.92 | 0.10 | 0.35 |
| `romantic` | 0.68 | 0.62 | 0.82 | 0.80 | 0.92 | 0.15 | 0.55 |
| `streetwear` | 0.88 | 0.55 | 0.18 | 0.78 | 0.65 | 0.70 | 0.85 |
| `sporty` | 0.75 | 0.35 | 0.10 | 0.22 | 0.28 | 0.98 | 0.88 |
| `bohemian` | 0.80 | 0.50 | 0.40 | 0.68 | 0.78 | 0.22 | 0.82 |
| `edgy` | 0.68 | 0.42 | 0.42 | 0.90 | 0.78 | 0.32 | 0.65 |
| `preppy` | 0.78 | 0.88 | 0.72 | 0.60 | 0.78 | 0.32 | 0.72 |

- **Ajustes suaves de categoría/estructura ($0.15$ cuando aplican) [HIP/VAL]:** por ejemplo, `outerwear` estructurado aporta una bonificación moderada en `work_study`/`formal_events` (si el clima no es caluroso); `dresses_jumpsuits` en `sports` recibe reducción suave; `skirts_shorts` en `formal_events` se atenúa si no está acompañado de estilo `elegant`/`classic`/`romantic`.
- **Evaluabilidad:** evaluable si al menos una prenda principal (`upper_body`, `lower_body`, `full_body`, `footwear`) posee `associatedStyles` no vacío, O si la ocasión posee señal estructural clara a partir de categorías presentes (ej. `sports` o `formal_events`). Si ninguna prenda tiene `associatedStyles` ni `material` y la ocasión es amplia (`daily`, `travel`), $O$ se marca como no evaluable para evitar puntajes artificiales.

#### Dimensión 4: Adecuación climática ($W$)

- **Datos disponibles hoy en ClawSET:** `solicitudes_outfit.clima` (`temperature` en $[-20, 55]$ °C y/o `condition` en `{sunny, cloudy, rainy, windy, cold, hot, mild}`), `prendas.temporadas` (`spring`, `summer`, `autumn`, `winter`, `all_season`), capas (`rol_outfit`) y pistas léxicas opcionales en `prendas.material`.
- **Limitación científica expresa [PUB: Islam et al., 2023]:** ClawSET **no calcula confort termofisiológico real** (carece de valor *clo*, espesor/gramaje, resistencia térmica y evaporativa, microclima de aire, humedad relativa, velocidad del viento y tasa metabólica). Calcula únicamente una **estimación heurística de adecuación climática**.
- **Naturaleza de la dimensión:** es una **dimensión difusa de alta relevancia**, nunca una restricción eliminatoria (aunque una incompatibilidad severa dispara reglas de salvaguarda hacia compatibilidad `Baja`/`Muy baja`).
- **Subcomponentes cuando existe contexto climático [PROF/HIP/VAL]:**
  1. **Compatibilidad de temporadas ($0.50$, sobre prendas que declaren `seasons`):**
     - Frío (`temperature <= 14` o `condition = 'cold'`): `winter: 1.00`, `autumn: 0.78`, `all_season: 0.68`, `spring: 0.35`, `summer: 0.12`.
     - Fresco / lluvioso / ventoso (`15 <= temperature <= 19` o `condition ∈ {'rainy', 'windy'}`): `autumn: 0.95`, `spring: 0.85`, `all_season: 0.85`, `winter: 0.70`, `summer: 0.30`.
     - Templado (`20 <= temperature <= 25` o `condition ∈ {'mild', 'cloudy', 'sunny'}` sin temperatura extrema): `spring: 0.95`, `all_season: 0.95`, `autumn: 0.80`, `summer: 0.75`, `winter: 0.30`.
     - Caluroso (`temperature >= 26` o `condition = 'hot'`): `summer: 1.00`, `spring: 0.78`, `all_season: 0.68`, `autumn: 0.32`, `winter: 0.10`.
     *(Las prendas con `seasons = []` no se penalizan y se excluyen del promedio de este subcomponente.)*
  2. **Adecuación de capas ($0.35$):** evalúa presencia o ausencia de `outerwear` (y `skirts_shorts` en frío extremo). En frío (`<= 15 °C` o `cold`) o lluvia/viento (`rainy`, `windy`), llevar `outerwear` suma alto (`0.95`) y no llevarlo reduce (`0.30`–`0.45`); en calor (`>= 27 °C` o `hot`), no llevar `outerwear` suma alto (`0.95`) y llevarlo penaliza (`0.20`).
  3. **Estimación léxica de aislamiento del material ($0.15$, solo cuando al menos una prenda declara un `material` reconocible):** agrupa términos comunes en español/inglés en ligero/transpirable (*lino, algodón ligero, gasa, seda, viscosa, malla*), medio (*algodón, denim, mezclilla, gabardina, punto fino, poliéster*) y abrigado/protector (*lana, cachemir, paño, franela, pana, polar, cuero, impermeable*). Si ninguna prenda tiene material reconocible, su peso se redistribuye entre temporadas y capas sin penalizar.
- **Evaluabilidad (regla estricta):** si `request.weather` está ausente o no incluye ni `temperature` ni `condition`, **$W$ es NO evaluable y se omite por completo**. Si existe `weather` pero ninguna prenda tiene `seasons` ni `material` y el clima es templado/neutro (donde la ausencia de capas tampoco aporta discriminación), $W$ se omite para no introducir ruido.

#### Dimensión 5: Afinidad con preferencias personales ($P$)

- **Datos disponibles hoy en ClawSET (exclusivamente M2 `perfiles_estilo` + preferencias blandas de solicitud):**
  - `mainStyle`, `secondaryStyles` (perfil).
  - Las 9 claves de `declaredPreferences` (catálogo v1 de M2): `desiredFeelings`, `preferredColors`, `avoidedColors`, `avoidedStyles`, `comfortLevel`, `preferredFits`, `avoidedDetails`, `frequentOccasions`, `styleGoal`.
  - `request.additionalPreferences.preferredColors` (preferencia positiva explícita de la solicitud).
  - *(Nota de alcance: `preferencias_inferidas`, favoritos, valoraciones y ediciones **NO** intervienen en Etapa 8B; se incorporan en Etapa 9.)*
- **Tratamiento honesto de cada campo de M2:**

| Campo de M2 | Uso en Etapa 8B | Justificación |
|---|---|---|
| `mainStyle`, `secondaryStyles` | **Evaluado directamente** (afinidades con estilos de las prendas). | Catálogo cerrado alineado 1:1 con `prendas.estilos_asociados`. |
| `preferredColors` (+ solicitud) | **Evaluado directamente** (coincidencia positiva con colores del outfit). | Catálogo cerrado alineado 1:1 con `color_principal`/`colores_secundarios`. |
| `avoidedColors` | **Evaluado como penalización blanda** (reduce $x_P$, nunca provoca `422`). | Regla de producto aprobada en Etapa 7 y Shamoi (2020) **[PUB]**. |
| `avoidedStyles` | **Evaluado como penalización blanda** (reduce $x_P$, nunca provoca `422`). | Catálogo cerrado alineado 1:1; evita contradicciones rígidas. |
| `desiredFeelings` | **Evaluado mediante mapa suave hacia estilos afines** **[HIP/VAL]** (ej. `elegant_sophisticated` → `elegant`/`classic`/`minimalist`; `comfortable_relaxed` → `casual`/`sporty`/`bohemian`; `creative_original` → `bohemian`/`edgy`/`streetwear`; `classic_timeless` → `classic`/`minimalist`/`preppy`; `feminine_delicate` → `romantic`/`elegant`; `bold_striking` → `edgy`/`streetwear`; `modern_trendy` → `minimalist`/`streetwear`; `confident_authentic` → refuerza `mainStyle`). | Traduce sensaciones declaradas a señales observables del armario sin inventar atributos inexistentes. |
| `comfortLevel` (`high`/`medium`/`low`) | **Evaluado suavemente** **[HIP/VAL]**: `high` favorece estilos/piezas de alta comodidad (`casual`, `sporty`, `minimalist`, `bohemian`) y atenúa configuraciones muy rígidas si hay alternativa; `medium` es equilibrado; `low` no penaliza piezas formales/estructuradas. | Aprovecha un catálogo cerrado de 3 niveles sin convertirlo en filtro duro. |
| `preferredFits` | **No puntuado con peso principal (solo señal informativa opcional si aparece en `nombre`/`descripcion` o diferido).** | Limitación real detectada: `prendas` hoy no tiene columna estructurada `fit`/`cut`. |
| `avoidedDetails`, `styleGoal` | **No puntuados matemáticamente en 8B.** | Son texto libre (`<= 300` caracteres); evaluarlos con heurísticas frágiles generaría falsos positivos/negativos. |
| `frequentOccasions` | **No penaliza la solicitud actual.** | Que una usuaria vista frecuentemente `daily` no significa que un outfit pedido para `formal_events` sea incompatible. |

- **Evaluabilidad:** evaluable únicamente si existe al menos una señal estructurada aplicable entre `{mainStyle, secondaryStyles, preferredColors (perfil o solicitud), avoidedColors, avoidedStyles, desiredFeelings, comfortLevel}` **y** el outfit posee al menos un atributo comparable contra dichas señales. Si la usuaria omitió el cuestionario (`pending`/`skipped`) y no indicó `preferredColors` en la solicitud, **$P$ se marca NO evaluable y se omite**.

### 4.4. Pesos de dimensiones y evaluación crítica

Se evaluó la distribución preliminar (`Color 20%`, `Estilo 25%`, `Ocasión 20%`, `Clima 25%`, `Preferencias 10%`) frente a la literatura revisada y la granularidad real de los datos de ClawSET:

| Dimensión | Propuesta preliminar | Propuesta recomendada inicial (`w⁰`) | Justificación (sin presentarla como verdad científica) | Nivel de confianza |
|---|---|---|---|---|
| **Compatibilidad cromática ($C$)** | 20 % | **20 %** | Alta relevancia visual (Ou & Luo 2006; Shamoi 2020), pero limitada por 12 etiquetas discretas sin CIELAB (O'Connor 2010; Li 2025). Mantener 20 % evita sobreponderar una aproximación nominal. | Media **[HIP/VAL]** |
| **Compatibilidad estilística ($S$)** | 25 % | **25 %** | Eje central de coherencia de outfit completo (Vaccaro 2016; Shirkhani 2023) y cuenta con catálogo cerrado de 10 estilos. | Media-Alta **[PROF/VAL]** |
| **Adecuación a la ocasión ($O$)** | 20 % | **20 %** | Es el único parámetro obligatorio de toda solicitud y define el contexto social de uso (Abugabah 2020). | Media-Alta **[PROF/VAL]** |
| **Adecuación climática ($W$)** | 25 % | **20 %** *(+ regla de salvaguarda fuerte si `Clima = Baja`)* | Islam et al. (2023) muestra que sin propiedades textiles reales ClawSET solo estima adecuación climática heurísticamente. Reducir el peso lineal a 20 % evita ruido en climas templados, mientras la **regla de salvaguarda `W = Baja → Muy baja`** conserva impacto severo ante conflictos climáticos claros. | Media **[HIP/VAL]** |
| **Afinidad con preferencias ($P$)** | 10 % | **15 %** | Shamoi (2020) y Nie et al. (2023) muestran que la preferencia individual debe diferenciar resultados entre usuarias. Con solo 10 %, dos perfiles distintos podrían producir diferencias imperceptibles; 15 % permite diferenciación real cuando existe perfil (y se redistribuye a `23.5% / 29.4% / 23.5% / 23.5%` si se omitió el cuestionario). | Media **[HIP/VAL]** |

*Ambos esquemas (`20/25/20/25/10` y `20/25/20/20/15`) se someterán a análisis de sensibilidad en Python (`Etapa 8B.2`) antes de congelar los pesos definitivos.*

### 4.5. Matriz completa de reglas difusas

La base de reglas se estructura en dos capas complementarias diseñadas para evitar contradicciones, garantizar cobertura total y bloquear el ocultamiento de incompatibilidades graves **[PROF/HIP/VAL]**:

#### Capa A — Reglas de contribución por dimensión evaluable (15 reglas base, 3 por dimensión)

Para cada dimensión $d \in D_{\text{eval}}$ con peso normalizado $w_d$:
- `RA-d1`: SI $d$ es **Baja** (o Poco adecuada) ENTONCES Compatibilidad es **Baja** (peso $\omega = w_d$).
- `RA-d2`: SI $d$ es **Media** (o Moderadamente adecuada) ENTONCES Compatibilidad es **Media** (peso $\omega = w_d$).
- `RA-d3`: SI $d$ es **Alta** (o Muy adecuada) ENTONCES Compatibilidad es **Alta** (peso $\omega = w_d$).

#### Capa B — Reglas de interacción, sinergia y salvaguarda (13 reglas multi-dimensión — Calibración v1.1)

Una regla de Capa B solo participa si **todas** las dimensiones de su antecedente están en $D_{\text{eval}}$. En **v1.1** se amplía la guarda de conflictos severos a $G_{\text{sin\_conflicto}} = \min\{\,1 - \mu_{d,\text{low}} \mid d \in \{\text{weather}, \text{occasion}, \text{style}\} \cap D_{\text{eval}}\,\}$ (valiendo `1.0` si ninguna de esas tres dimensiones está en $D_{\text{eval}}$, de modo que las dimensiones omitidas nunca bloquean reglas):

| ID | Antecedente (operadores `AND = min`, `OR = max`) | Consecuente | Peso $\omega$ | Tipo / Cambio v1.1 |
|---|---|---|---|---|
| **R1** | `C es Alta` AND `S es Alta` AND $G_{\text{sin\_conflicto}}$ | **Muy alta** | `0.30` | Sinergia — guarda ampliada a W/O/S |
| **R2** | `W es Baja` | **Muy baja** | `0.85` | **Salvaguarda climática fuerte** (calibrada 0.90→0.85) |
| **R3** | `O es Muy adecuada` AND `S es Alta` AND $G_{\text{sin\_conflicto}}$ | **Muy alta** | `0.30` | Sinergia — guarda ampliada a W/O/S |
| **R4a** | `P es Alta` AND `C es Media` AND (`S es Alta` OR `O es Muy adecuada`) AND $G_{\text{sin\_conflicto}}$ | **Alta** | `0.25` | Interacción — Regla inicial #4 (rama alta) |
| **R4b** | `P es Alta` AND `C es Media` AND `S es Media` AND `O es Moderadamente adecuada` AND $G_{\text{sin\_conflicto}}$ | **Media** | `0.20` | Interacción — Regla inicial #4 (rama media) |
| **R5** | `S es Baja` AND `O es Poco adecuada` | **Muy baja** | `0.55` | **Refuerzo doble fallo** estilo + ocasión (0.85→0.55 para evitar sobreconteo con R9/R10) |
| **R6** | `C es Alta` AND `O es Muy adecuada` AND `W es Alta` AND $G_{\text{sin\_conflicto}}$ | **Muy alta** | `0.25` | Sinergia integral — añade guarda para no ocultar `S = Baja` |
| **R7** | `C es Baja` AND `S es Baja` | **Muy baja** | `0.50` | **Refuerzo doble incoherencia** color + estilo (0.75→0.50) |
| **R8** | `O es Poco adecuada` AND `W es Baja` | **Muy baja** | `0.40` | **Refuerzo doble fallo contextual** ocasión + clima (0.80→0.40 para evitar sobreconteo con R2/R9) |
| **R9** | `O es Poco adecuada` | **Muy baja** | `0.60` | **Salvaguarda de ocasión** (v1.1: pasa de `low` 0.35 a `very_low` 0.60 para evitar ocultamiento en `ESC-08`/`ESC-19B`) |
| **R10** | `S es Baja` | **Baja** | `0.55` | **Atenuación estilística** (reemplaza antigua regla duplicada con P para evitar sobreconteo con R12) |
| **R11** | `C es Alta` AND `P es Alta` AND $G_{\text{sin\_conflicto}}$ | **Muy alta** | `0.20` | **Corregida en v1.1** (`high` → `very_high`, eliminando la paradoja `ESC-01 < ESC-02`) |
| **R12** | `P es Baja` | **Baja** | `0.30` | **Nueva en v1.1:** atenuación moderada por baja afinidad personal sin destruir compatibilidad intrínseca (`ESC-13 = 83.21` vs. `ESC-14 = 70.65`) |

**Propiedades garantizadas de la matriz v1.1:**
- **Separación entre compatibilidad intrínseca y afinidad personal:** las dimensiones intrínsecas (`C, S, O, W`) y la afinidad personal (`P`) se rastrean por separado; `P = Baja` (`R12`, `low` 0.30) diferencia claramente preferencias opuestas (`+12.56` pts entre `ESC-13` y `ESC-14`) sin convertir un gusto personal en una incompatibilidad universal (`ESC-14` se mantiene en `70.65`, no cae a `< 40`).
- **Sin contradicciones ni paradojas:** `R11` ahora refuerza `very_high`, y ninguna sinergia positiva dispara con fuerza si `W`, `O` o `S` presentan conflicto severo.
- **Sin doble conteo excesivo:** las reglas compuestas (`R5`, `R7`, `R8`) actúan como refuerzos calibrados sobre las reglas unitarias (`R2`, `R9`, `R10`), logrando gradación limpia entre conflicto simple (`ESC-10 = 37.92`) y doble conflicto (`ESC-24 = 30.87`).

### 4.6. Referencias numéricas verificadas (v1.0 histórica vs. calibración v1.1)

Los tres ejemplos calculados analíticamente en la especificación inicial `8B.1` (`83.06`, `40.34`, `82.50`) corresponden a la **configuración histórica v1.0** (integral continua + suma sin acotar) y se conservan solo como referencia documental. Con la **configuración calibrada v1.1** (partición Ruspini gradual, `algebraic_sum`, centroide discreto `0..100`, pesos `20/25/20/20/15`), los mismos vectores crisp producen:

| Caso de referencia | Entradas crisp (`C, S, O, W, P`) | Ref. histórica v1.0 (continua, unb.) | **Calibración v1.1 (`algebraic_sum`, discreta)** | Lectura técnica |
|---|---|---|---|---|
| **Ejemplo 1** (Alta coherencia, 5 dim.) | `0.85, 0.88, 0.90, 0.82, 0.80` | `83.06` *(max_mu = 1.19 > 1)* | **`79.35`** *(y `83.96` cuando todas $\ge 0.90$)* | Refleja la transición gradual `[0.50, 0.90]` que distingue «muy bueno» (`0.80–0.88`) de «excelente» (`>= 0.90`). |
| **Ejemplo 2** (Conflicto climático severo) | `0.85, 0.85, 0.80, 0.15, 0.80` | `40.34` | **`39.38`** (`Baja`) | Mantiene anti-ocultamiento estricto con `max_mu = 0.85 <= 1.0`. |
| **Ejemplo 3** (Sin clima ni cuestionario) | `0.85, 0.88, 0.90, omit, omit` | `82.50` | **`79.87`** *(y `82.63` en `ESC-15`)* | Escala estable sin penalizar datos omitidos ni rellenar `0.5`. |

### 4.7. Política explícita de datos ausentes

1. **Prohibido rellenar con `0.5`:** ninguna dimensión sin información suficiente recibe un valor neutro por defecto; se marca `evaluable: false` y se excluye de $D_{\text{eval}}$.
2. **Redistribución proporcional:** los pesos $w_d^0$ de las dimensiones en $D_{\text{eval}}$ se normalizan para sumar `1.0` exactamente.
3. **No penalización por atributos opcionales vacíos:** dentro de una dimensión evaluable, si una prenda carece de `seasons`, `associatedStyles`, `material` o `pattern`, no recibe un `0` automático; el subcomponente correspondiente promedia solo las prendas que sí poseen ese dato o se omite si ninguna lo posee.
4. **Cero invención de contexto:** nunca se asume clima templado si `request.weather` está vacío, ni perfil casual si el cuestionario fue omitido.
5. **Protección numérica y respaldo honesto:** si $D_{\text{eval}} = \emptyset$ (caso extremo en que ninguna dimensión puede evaluarse) o si $\sum \mu_{\text{agg}}(y_i) = 0$, el motor devuelve `compatibilityScore = null` (nunca `NaN` ni `0`) y una explicación honesta indicando que la combinación cumple la estructura válida del armario pero faltan atributos para calcular su compatibilidad.

### 4.8. Generación acotada y evaluación de outfits completos

A diferencia de la Etapa 7 (donde `outerwear` y `accessory` se adjuntaban después de elegir la combinación base), en la Etapa 8B **toda combinación candidata se evalúa completa** (incluyendo `upper_body`, `lower_body`, `full_body`, `footwear`, `outerwear` y `accessory`), evitando al mismo tiempo una explosión combinatoria **[PROF]**:

1. **Paso 1 (M5/rules):** aplicar restricciones obligatorias (`applyMandatoryRules`) y validar `includedGarmentIds`. Nunca compensables por el motor difuso.
2. **Paso 2 (Pre-selección acotada por rol):** cuando un rol supera el tope, se pre-seleccionan las candidatas más prometedoras mediante un filtro determinista rápido (`MAX_CORE_PER_ROLE = 6`, `MAX_OUTERWEAR = 3`, `MAX_ACCESSORIES = 3`; prendas obligatorias siempre fijas en su rol).
3. **Paso 3 (Construcción de combinaciones base + variantes de capas):**
   - Base Plantilla A (`1 upper_body + 1 lower_body + 1 footwear`) y Plantilla B (`1 full_body + 1 footwear`): máximo $6^3 + 6^2 = 252$ bases (y normalmente mucho menos).
   - Para las mejores $K = 40$ bases evaluadas inicialmente (o todas si hay $\le 40$), se expanden variantes estructuralmente válidas con capas opcionales (`sin outerwear` y `con cada outerwear del pool`, más `sin accesorio` y `con hasta 1 accesorio` o los obligatorios hasta 2), acotando el total de evaluaciones difusas a $\le 300$ combinaciones completas por solicitud (ejecutable en pocos milisegundos en Node.js).
4. **Paso 4 (Evaluación difusa y selección diversificada):** cada combinación completa pasa por `fuzzyEngine`, se ordena de mayor a menor `compatibilityScore` (desempate determinista por clave de IDs) y se seleccionan hasta **3 alternativas diversificadas** (penalizando reutilización repetitiva de prendas base no obligatorias solo en la selección de la 2.ª y 3.ª opción, sin alterar su `compatibilityScore` real).
5. **Sin umbral arbitrario de rechazo (`422`):** si existen combinaciones estructuralmente válidas pero todas obtienen puntuación baja, se devuelven hasta 3 alternativas válidas ordenadas con su puntuación real y una explicación honesta de los desajustes encontrados.

### 4.9. Conjunto de referencia para calibración (22 escenarios cualitativos)

Los escenarios siguientes constituyen el banco inicial de calibración para `Etapa 8B.2`. No contienen puntuaciones inventadas de especialistas; sus expectativas son cualitativas y se validarán antes de cerrar parámetros **[HIP/VAL]**:

| ID | Categoría | Prendas (resumen) | Contexto | Preferencias | Dim. evaluables | Expectativa cualitativa | Justificación y criterio | Confianza |
|---|---|---|---|---|---|---|---|---|
| **ESC-01** | Armonía cromática | Blusa blanca (`minimalist`), pantalón beige (`minimalist`), mocasines marrones (`classic`) | `work_study`, `minimalist`, 21 °C `mild` | Perfil `minimalist`, fav `beige`/`white` | C, S, O, W, P | **Alta / Muy alta** | Paleta neutra con contraste suave de luminosidad y coherencia total de estilo/ocasión (Ou & Luo 2006; Vaccaro 2016). | Alta |
| **ESC-02** | Contraste intencional | Polo blanco (`casual`), jean azul (`casual`), zapatillas rojas (`streetwear`) | `daily`, `casual`, 22 °C `sunny` | Sin perfil (`skipped`) | C, S, O, W | **Media-Alta / Alta** | Acento cromático rojo anclado en base neutra+azul; contraste intencional válido, no error (O'Connor 2010; Li 2025). | Media-Alta |
| **ESC-03** | Conflicto cromático | Top naranja (`casual`), falda morada (`romantic`), botas verdes (`edgy`), bolso amarillo (`bohemian`) | `daily`, 20 °C `cloudy` | Sin perfil | C, S, O, W | **Baja / Media-Baja** | Sobrecarga de 4 cromáticos distantes sin anclaje neutro + dispersión de estilos (Shamoi 2020; reglas R7). | Media-Alta |
| **ESC-04** | Estilos complementarios | Blusa blanca (`classic`), pantalón negro (`minimalist`), tacones beige (`elegant`) | `work_study`, `classic`, 20 °C `mild` | Perfil `classic`/`minimalist` | C, S, O, W, P | **Alta / Muy alta** | Etiquetas distintas pero altamente complementarias según matriz $A_{\text{style}}$ (Shirkhani 2023). | Alta |
| **ESC-05** | Estilos poco coherentes | Vestido de seda negro (`elegant`), zapatillas deportivas neón (`sporty`) | `formal_events`, `elegant`, 19 °C `cloudy` | Perfil `elegant` | C, S, O, W, P | **Baja** | Choque `elegant` vs. `sporty` en ocasión formal (Vaccaro 2016; reglas R5/R9). | Alta |
| **ESC-06** | Ocasión formal adecuada | Vestido azul marino (`elegant`, `all_season`), blazer negro (`classic`, `autumn`), tacones negros (`elegant`) | `formal_events`, `elegant`, 17 °C `cloudy` | Perfil `elegant` | C, S, O, W, P | **Alta / Muy alta** | Coherencia plena de ocasión formal, capas adecuadas al fresco y paleta sobria. | Alta |
| **ESC-07** | Ocasión deportiva adecuada | Polo transpirable gris (`sporty`, `summer`), short negro (`sporty`, `summer`), zapatillas blancas (`sporty`) | `sports`, `sporty`, 24 °C `sunny` | Perfil `comfortLevel: high` | C, S, O, W, P | **Alta / Muy alta** | Alta adecuación a `sports`, confort alto y temporadas consistentes. | Alta |
| **ESC-08** | Ocasión deportiva con prendas formales | Blusa seda blanca (`elegant`), pantalón sastre negro (`classic`), zapatos de vestir (`elegant`) | `sports`, 22 °C `sunny` | Sin perfil | C, S, O, W | **Baja** | Excelente color/estilo interno, pero inadecuado para `sports` (regla R9/penalización de ocasión). | Alta |
| **ESC-09** | Clima frío adecuado | Suéter beige (`winter`, lana), pantalón negro (`autumn`/`winter`), abrigo gris (`winter`), botines negros (`winter`) | `work_study`, 9 °C `cold` | Perfil `minimalist` | C, S, O, W, P | **Alta / Muy alta** | Temporadas invernales, capa `outerwear` presente y materiales abrigados (estimación heurística). | Alta |
| **ESC-10** | Conflicto climático frío | Top tirantes blanco (`summer`, lino), short beige (`summer`), sandalias (`summer`) sin abrigo | `daily`, 7 °C `cold` | Perfil `casual`, fav `white`/`beige` | C, S, O, W, P | **Baja** (nunca Alta) | Prueba anti-ocultamiento: gran color/preferencias pero conflicto severo con 7 °C `cold` (regla R2). | Alta |
| **ESC-11** | Conflicto climático calor | Suéter lana gris (`winter`), pantalón grueso negro (`winter`), abrigo negro (`winter`), botines (`winter`) | `daily`, 32 °C `hot` | Perfil `minimalist`, fav `black` | C, S, O, W, P | **Baja** (nunca Alta) | Conflicto severo con calor extremo + `outerwear` innecesario (regla R2). | Alta |
| **ESC-12** | Clima lluvioso con abrigo | Polo blanco (`all_season`), jean azul (`all_season`), chaqueta impermeable negra (`rainy`/`autumn`), botines negros (`autumn`) | `travel`, `casual`, 15 °C `rainy` | Perfil `comfortLevel: high` | C, S, O, W, P | **Alta** | Capa protectora presente + comodidad + paleta neutra/azul coherente. | Alta |
| **ESC-13** | Preferencias personales — Usuaria A | Blusa negra (`minimalist`), pantalón gris (`minimalist`), zapatillas blancas (`minimalist`) | `daily`, 21 °C `mild` | Usuaria A: `mainStyle: minimalist`, fav `black`/`gray` | C, S, O, W, P | **Superior a ESC-14** | Alineación directa con estilo y colores favoritos declarados (Shamoi 2020; Nie 2023). | Alta |
| **ESC-14** | Preferencias personales — Usuaria B (mismo outfit) | Mismo outfit exacto de ESC-13 | `daily`, 21 °C `mild` | Usuaria B: `mainStyle: romantic`, `avoidedColors: ['black','gray']`, `avoidedStyles: ['minimalist']` | C, S, O, W, P | **Inferior a ESC-13** (Media / Media-Baja) | Misma estética objetiva, pero penalizada por colores y estilo evitados del perfil (sin generar `422`). | Alta |
| **ESC-15** | Datos ausentes: sin clima ni perfil | Blusa blanca (`classic`), pantalón negro (`minimalist`), zapatos negros (`classic`) | `work_study`, sin `desiredStyle`, `weather: {}` | Cuestionario `skipped` sin preferencias | C, S, O (omite W y P) | **Alta** (sin caer a ~50) | Redistribución exacta de pesos sobre C, S, O sin rellenar `0.5` ni inventar clima/perfil. | Alta |
| **ESC-16** | Atributos faltantes en prendas | Polo blanco (`seasons: []`, `associatedStyles: []`, `material: null`), jean azul (`seasons: []`, `associatedStyles: []`), zapatillas blancas (`seasons: []`, `associatedStyles: []`) | `daily`, `weather: {}` | Cuestionario `pending` | Solo C (omite S, O, W, P) | **Media-Alta / Alta (basada solo en color)** | Evalúa únicamente color sin penalizar atributos ausentes; explicación indica explícitamente que solo se evaluó color. | Media-Alta |
| **ESC-17** | Cambio de 1 prenda: calzado coherente vs. discordante | Par base: vestido romántico rosa (`romantic`) + [A: sandalias beige `romantic` vs. B: botas negras `edgy`/`sporty`] | `dates`, `romantic`, 22 °C `mild` | Perfil `romantic` | C, S, O, W, P | **Variante A > Variante B** | Verifica sensibilidad del outfit completo al cambiar una única pieza (Sec. 4.4 / Shirkhani 2023). | Alta |
| **ESC-18** | Cambio de 1 prenda: añadir `outerwear` en clima frío vs. cálido | Base: blusa blanca + pantalón negro + botines negros (`all_season`) ± blazer negro (`autumn`) | Contexto 1: 12 °C `cold` / Contexto 2: 30 °C `hot` | Sin perfil | C, S, O, W | **En 12 °C: con blazer > sin blazer; en 30 °C: sin blazer > con blazer** | Verifica que la capa opcional se evalúe dentro de la combinación completa y responda al clima. | Alta |
| **ESC-19** | Cambio de contexto sobre el mismo outfit | Polo negro (`casual`), jean azul (`casual`), zapatillas blancas (`casual`, `all_season`) | Contexto A: `daily` 22 °C / Contexto B: `formal_events` 22 °C | Sin perfil | C, S, O, W | **Contexto A (Alta) >> Contexto B (Baja/Media-Baja)** | Demuestra dependencia real de la ocasión sin cambiar ninguna prenda. | Alta |
| **ESC-20** | Cohesión por acento de accesorio | Blusa blanca (`classic`), pantalón negro (`classic`), zapatos beige (`classic`), bolso beige (`classic`) vs. bolso verde (`sporty`) | `work_study`, `classic`, 21 °C `mild` | Sin perfil | C, S, O, W | **Bolso beige > bolso verde deportivo** | Evalúa distribución cromática por repetición de acento + coherencia estilística del accesorio. | Media-Alta |
| **ESC-21** | Mezcla de estampados múltiples | Blusa rayas azul/blanco (`pattern: "Rayas"`), falda floral rojo/verde (`pattern: "Floral"`), chaqueta cuadros (`pattern: "Cuadros"`), zapatos negros | `dates`, 20 °C `mild` | Sin perfil | C, S, O, W | **Media-Baja / Baja** | Penalización moderada por competencia de 3 estampados distintos + dispersión cromática (señal blanda de textura/patrón). | Media |
| **ESC-22** | Armario pequeño donde todas las combinaciones válidas son débiles | Único outfit posible: camisa deportiva roja (`sporty`, `summer`), pantalón formal gris (`elegant`, `winter`), sandalias amarillas (`casual`, `summer`) | `formal_events`, 10 °C `cold` | Perfil `minimalist` | C, S, O, W, P | **Baja** (se devuelve igualmente, sin `422`) | Cumple estructura mínima; devuelve la opción con puntuación honesta baja y explicación clara de desajustes (sin umbral de error arbitrario). | Alta |

### 4.10. Estrategia de experimentación Python y fuente única de verdad con Node.js

- **Rol de Python (`Etapa 8B.2`):** herramienta offline de investigación, calibración y verificación en `python/experiments/` (nunca servidor de producción):
  1. Graficar y auditar las funciones de pertenencia (`trapmf`, `trimf`) y las superficies de respuesta $y^*(x_i, x_j)$.
  2. Ejecutar automáticamente los 22+ escenarios de calibración y verificar todas las relaciones de orden esperadas (ej. `ESC-13 > ESC-14`, `ESC-19A >> ESC-19B`, `ESC-10 < 50`).
  3. Ejecutar análisis de sensibilidad sobre pesos (`20/25/20/20/15` vs. `20/25/20/25/10`), agregación (`sum` vs. `max`) y vértices de pertenencia, detectando contradicciones o zonas planas.
- **Fuente única de verdad de parámetros (cero divergencias):**
  Todos los parámetros numéricos calibrados (`schemaVersion: 1.1.0`, `configId: clawset-fuzzy-v1.1`: vértices de funciones de pertenencia Ruspini, método `algebraic_sum`, pesos base, roles estructurales, `worstStructuralBlend: 0.25`, matriz de afinidad de estilos $10\times 10$, matriz Estilo×Ocasión $10\times 7$, tablas de temporada/clima y AST declarativo de las 13 reglas de Capa B) residen en **`backend/src/modules/intelligence/fuzzy/fuzzyConfig.v1.json`**, leído directamente tanto por el entorno experimental Python (`python/experiments/`) como por el motor productivo en Node.js (`backend/src/modules/intelligence/fuzzy/fuzzyEngine.js` y `featureExtractors.js`). La paridad numérica Python ↔ Node.js se verifica automáticamente contra los fixtures dorados `backend/tests/fixtures/fuzzy_parity_v1_1.json` (generados por `python/experiments/export_parity_fixtures.py`) con tolerancia `<= 0.01` (desviación máxima medida: `0.00` en 106 evaluaciones).

### 4.11. Resultados de calibración v1.1, limitaciones e incertidumbres

**Balance honesto de la calibración v1.1 (`Etapa 8B.2.1`):**
- **Qué mejoró:** (a) cumplimiento formal de partición Ruspini exacta ($\sum \mu = 1.0000$, $\max \mu \ge 0.50$); (b) `13 / 13` relaciones de orden cualitativas cumplidas (`100 %`, rompiendo el empate `ESC-20A = 83.49 > ESC-20B = 79.86`) con `algebraic_sum` y `bounded_sum`; (c) eliminación de la paradoja `R11` (`ESC-01 = 83.06 > ESC-02 = 78.04`); (d) diferenciación clara de preferencias personales sin destruir compatibilidad intrínseca (`ESC-13 = 83.21` vs. `ESC-14 = 70.65`, `+12.56` pts); (e) corrección de ocultamiento de conflictos graves (`ESC-05: 69.48 → 57.35`, `ESC-08: 63.96 → 42.13`, `ESC-19B: 63.96 → 48.76`, `ESC-22: 55.33 → 40.93`); (f) verificación de no dominancia de accesorios (`ESC-23A = 80.76 > ESC-23B = 70.43`), doble conflicto (`ESC-24 = 30.87 < ESC-10 = 37.92`) y no penalización de prenda sin etiquetas (`ESC-25 = 83.71`).
- **Aclaración experimental sobre agregación (`12/13` vs. `13/13`):** verificado directamente contra `run_experiments.py`, `scenarios_v1.json` y los resultados reproducidos en Python y Node.js: **`algebraic_sum`** cumple **13/13** (`ESC-10: 37.92 > ESC-24: 30.87`, `+7.05`) y **`bounded_sum`** cumple **13/13** (`ESC-10: 40.91 > ESC-24: 30.86`, `+10.05`), mientras que **`max`** cumple únicamente **12/13** porque falla `ESC-10 > ESC-24` (`ESC-10: 25.47 < ESC-24: 27.20`, delta `-1.73`). La causa matemática es que `max` colapsa las cuatro contribuciones positivas de Capa A (`0.20..0.25`) a un único máximo (`0.25`) en `ESC-10`, mientras que en `ESC-24` (que omite `P`) el peso normalizado de `style` sube a `0.294` y el consecuente `very_low` queda acotado en `0.85` en ambos casos. Las pruebas unitarias en `test_fuzzy_experiments.py` evalúan las 13 relaciones de orden únicamente con el agregador por defecto (`algebraic_sum`) y comprueban cotas `[0, 1]` y determinismo en los tres agregadores, lo que podía dar lugar a malinterpretar el cumplimiento de `max`. Esta evidencia refuerza la selección productiva de `algebraic_sum`.
- **Qué cambió o requiere vigilancia (trade-offs):** (a) con la transición gradual `[0.50, 0.90]`, la sensibilidad local en `x = 0.65` es más moderada (`+0.60` a `+2.56` pts ante `±0.10`) porque el tramo de transición es más ancho (`0.40` vs. `0.20`); (b) los escenarios de conflicto exclusivamente cromático o de estampados en contextos favorables de clima y ocasión (`ESC-03 = 62.67`, `ESC-21 = 67.42`) permanecen en zona Media/Media-Alta debido a que no existe un veto absoluto por color ni por estampado en texto libre (coherente con O'Connor 2010 y Li et al. 2025, pero sujeto a revisión con especialistas).

**Limitaciones técnicas conocidas en el modelo de datos actual:**
1. **Color nominal sin espacio perceptual continuo:** `prendas` almacena 12 nombres categóricos sin CIELAB/HSI, luminosidad ni saturación real (ej. `blue` no distingue azul marino de celeste).
2. **Sin métricas textiles termofisiológicas:** `material` es texto libre opcional (y puede ser una estimación visual de IA confirmada por la usuaria); no existen gramaje, espesor, *clo* ni transpirabilidad.
3. **Sin atributos estructurados de corte/ajuste (`fit`/`cut`):** `perfiles_estilo.declaredPreferences.preferredFits` no tiene columna espejo estructurada en `prendas`.
4. **Campos de texto libre no estructurados:** `avoidedDetails`, `styleGoal`, `pattern` y `material` no siguen catálogos cerrados, limitando inferencia determinista sin NLP.
5. **Asimetría menor de mapeo interno en M3 *(resuelta en Etapa 8B.3)*:** `wardrobe.service.js` (`getInternalGarmentsByIdsForStylist`) ya mapea `pattern`, `material`, `description` y `subcategoryId` de manera idéntica a `getInternalAvailableGarmentsForStylist`, garantizando propagación completa de atributos al motor difuso incluso para prendas fijadas en `includedGarmentIds`.

**Aspectos que requieren validación posterior con especialistas en estilismo y usuarias (`[VAL]`):**
1. Revisar y ajustar la matriz $10 \times 10$ de afinidad entre estilos y la matriz $10 \times 7$ de Estilo × Ocasión.
2. Evaluar con estilistas reales los 22 escenarios de calibración (comparando su ordenamiento cualitativo con el del motor difuso).
3. Validar el tratamiento de contrastes cromáticos intencionales (*color blocking*, acentos en calzado/bolso) frente a conflictos cromáticos percibidos.
4. Confirmar los pesos relativos entre las 5 dimensiones (`20/25/20/20/15` vs. `20/25/20/25/10`) y la severidad de las reglas de salvaguarda (`R2`, `R5`, `R7`, `R8`).
5. Validar la naturalidad, claridad y ausencia de sesgo de las explicaciones generadas en español.

## 5. Generación de outfits

El motor podrá generar outfits utilizando dos tipos de elementos:

### 5.1. Prendas del armario

Son prendas registradas por la usuaria en su armario digital.

Se pueden utilizar si se encuentran disponibles y cumplen las restricciones de la solicitud.

### 5.2. Productos externos sugeridos

Son productos que ClawSET propone a partir de fuentes externas únicamente cuando la funcionalidad de la Etapa 10 esté habilitada y la solicitud indique `includeExternalSuggestions = true`.

Pueden complementar un outfit cuando el armario no contiene una prenda adecuada para un rol necesario o cuando una alternativa externa mejora la recomendación.

- Deben mostrarse claramente como `external_suggestion`, diferenciados de las prendas propias (`wardrobe_garment`).
- Nunca se registran como prendas propias en la tabla `prendas`.
- Desde el momento en que el outfit se genera y registra en el historial, se conserva una representación descriptiva (`datos_snapshot`) y visual permitida del producto de acuerdo con las reglas de `docs/05_modelo_datos.md`.
- Cuando la usuaria edita un outfit, se crea una **nueva versión** en el historial conservando intactos la versión anterior y sus snapshots históricos.

### 5.3. Estrategia de generación

El motor seguirá estrictamente esta secuencia:

1. Aplicar restricciones obligatorias sobre las prendas y la solicitud (descartar no disponibles, eliminadas y excluidas).
2. Construir combinaciones candidatas que cumplan la **validez estructural mínima** (Sección 3.2) usando `rol_outfit`.
3. Evaluar las combinaciones estructuralmente válidas mediante el motor de lógica difusa.
4. Ordenar las combinaciones por puntuación de compatibilidad y evitar recomendaciones repetitivas cuando existan suficientes alternativas.
5. Construir las explicaciones correspondientes a partir de los criterios realmente evaluados y devolver las mejores opciones.

## 6. Personalización a partir de interacciones

ClawSET conservará información que permita identificar patrones de preferencia.

Se considerarán las siguientes interacciones:

| Interacción | Posible interpretación |
|---|---|
| Marcar un outfit como favorito | Señal positiva de interés |
| Dar una valoración positiva | Señal positiva explícita |
| Dar una valoración negativa | Señal negativa explícita |
| Reemplazar una prenda | Preferencia por una alternativa |
| Rechazar una recomendación | Señal de desinterés |
| Solicitar repetidamente un estilo | Interés recurrente |

No todas las interacciones tendrán el mismo peso.

- Una valoración explícita debe tener mayor relevancia que una señal indirecta.
- **Regla de no penalización global ante valoración negativa:** una valoración negativa de un outfit **no debe penalizar automáticamente todas las prendas que lo componen**. El cálculo de ajuste considera los motivos seleccionados (`motivos_valoracion`) y el elemento concreto (`outfit_elemento_id`, permitido exclusivamente para `dislike_item`) para focalizar la señal únicamente en ese elemento sin castigar el resto de las prendas; asimismo, `unsuitable_weather` y `unsuitable_occasion` se tratan como señales contextuales que no contaminan afinidades personales de color ni estilo.
- **Implementación productiva Etapa 9 (`M5/preferences`):** el recálculo de `preferencias_inferidas` se dispara **exclusivamente** desde valoraciones explícitas (`PUT /api/v1/outfits/:id/ratings`, no desde ediciones de outfits), reconstruyéndose de forma determinista e idempotente sobre la ventana de las últimas **100 valoraciones** almacenadas mediante suavizado bayesiano hacia neutro (`0.5`) con prior **`k = 6`** y afinidades acotadas en **`[0.10, 0.90]`**:
  $$A(x) = \operatorname{clamp}\!\left(\frac{0.5 \cdot k + \sum_i w_i s_i}{k + \sum_i w_i},\; 0.10,\; 0.90\right)$$
  Cada valoración emite como máximo una señal consolidada por atributo (`w <= 1.0`, sin doble conteo) usando únicamente atributos confirmados (`mainColor`, `associatedStyles`; nunca `aiAttributes` sin confirmar). Los pesos `w_i` y objetivos `s_i` en `inferredPreferences.config.js` se documentan explícitamente como **hipótesis experimentales** pendientes de validación profesional, no como entrenamiento automático de modelos.
- **Separación estricta respecto al motor difuso v1.1:** en la Etapa 9, `preferencias_inferidas` se calcula, persiste en `perfiles_estilo` y se visualiza en *Mi Perfil* sin sobrescribir `preferencias_declaradas` y **sin participar todavía en la fórmula calibrada del motor difuso v1.1** (`fuzzyConfig.v1.json` permanece intacto; su futura integración queda reservada para una calibración experimental v1.2).

## 7. Explicabilidad

Cada recomendación debe comunicar en **español** los motivos reales por los que fue seleccionada y, cuando corresponda, advertir sobre posibles desajustes, respetando estrictamente el contrato API vigente (`compatibilityScore` numérico `0..100` o `null`, y `explanation` en texto plano en español, sin añadir campos públicos innecesarios).

### 7.1. Principios obligatorios del generador de explicaciones (`M5/explanations`)

1. **Basada exclusivamente en la traza real de evaluación:** la explicación se construye a partir de la estructura devuelta por `M5/fuzzy` (`evaluatedDimensions`, `omittedDimensions`, puntuaciones/niveles lingüísticos por dimensión, reglas de sinergia o salvaguarda activadas y atributos concretos de las prendas del outfit).
2. **Fortalezas e incompatibilidades explícitas:** destaca las 1–2 dimensiones mejor evaluadas como fortalezas y menciona explícitamente cualquier dimensión con nivel `Baja` / `Poco adecuada` o regla de salvaguarda disparada (ej. desajuste climático o de ocasión) cuando la puntuación general sea media o baja.
3. **Prohibición de mencionar criterios no evaluados:**
   - Si `W` fue omitida (no se indicó clima), la explicación **nunca** menciona temperatura ni clima.
   - Si `P` fue omitida (cuestionario omitido sin preferencias declaradas), **nunca** afirma que coincide con las preferencias del perfil.
   - Si solo se pudo evaluar `C`, aclara honestamente que la estimación se basó únicamente en los colores registrados.
4. **Diferenciación entre criterios generales y preferencias personales:** redacta por separado los criterios del conjunto/contexto (*«combina tonos neutros…»*, *«se adapta a trabajo o estudios…»*) frente a los gustos declarados (*«según tus preferencias declaradas, incluye tu color favorito beige…»*).
5. **Tono estimativo, nunca dogmático:** evita afirmar que una combinación es «correcta» o «incorrecta» de forma absoluta; utiliza formulaciones orientativas (*«estimamos una buena armonía…»*, *«podría resultar poco abrigado para los 9 °C indicados…»*).

### 7.2. Ejemplos de salidas esperadas

- **Compatibilidad alta (5 dimensiones):** *«Esta combinación destaca por una paleta neutra equilibrada (blanco, beige y marrón) y una buena coherencia de estilo minimalista para trabajo o estudios en clima templado (21 °C). Además, coincide con tus preferencias declaradas hacia tonos neutros.»*
- **Compatibilidad baja con advertencia (conflicto climático):** *«Aunque los colores y tu estilo casual combinan de forma armónica, estimamos una adecuación baja para los 7 °C indicados porque las prendas están etiquetadas para verano y no incluyen una capa de abrigo.»*
- **Datos parciales (sin clima ni cuestionario):** *«Basado en los datos disponibles (color, estilo y ocasión), esta combinación reúne prendas de tonos neutros con estilo clásico-minimalista adecuado para trabajo o estudios.»*

## 8. Manejo de incertidumbre

Los resultados de los modelos de visión artificial y de las estimaciones del motor pueden contener incertidumbre.

Por ello:

- Los atributos detectados con baja confianza podrán solicitar confirmación.
- La usuaria podrá corregir la información de una prenda.
- El motor no deberá tratar estimaciones visuales como datos confirmados.
- Si faltan datos importantes, podrá generar recomendaciones con la información disponible o solicitar una aclaración.
- Si no existen combinaciones adecuadas, deberá informar que no encontró una recomendación suficientemente compatible, en lugar de inventar resultados.

## 9. Integración técnica

El motor se implementa como el módulo `intelligence` (`M5`) dentro del monolito modular en Node.js y Express.

**Principio de desacoplamiento:** `M5` recibe datos estructurados como entrada (prendas, perfil, solicitud o valoración) y devuelve resultados estructurados como salida. **No depende directamente de `M4` (estilista) ni accede directamente a los controladores de otros módulos.**

Estructura interna conceptual de `backend/src/modules/intelligence/`:

- `vision/`: análisis de imágenes de prendas (Etapa 8A).
- `rules/`: restricciones obligatorias y validación estructural por `rol_outfit` (Etapa 7).
- `fuzzy/`: configuración compartida (`fuzzyConfig.v1.json`), funciones de pertenencia (`membershipFunctions.js`), extractores de características (`featureExtractors.js`) y motor de inferencia Mamdani v1.1 (`fuzzyEngine.js`) con agregación `algebraic_sum` y centroide discreto `0..100` (Etapa 8B.3).
- `recommendations/`: generación acotada de outfits completos y ordenamiento diversificado (`ruleBasedGenerator.js` de Etapa 7 y `fuzzyOutfitRecommender.js` de Etapa 8B.3 con límites centralizados en `GENERATION_LIMITS`: máx. 3 outfits, 6 prendas por rol base, 3 `outerwear`, 3 `accessory`, 40 bases expandidas y 300 evaluaciones difusas).
- `explanations/`: construcción de explicaciones en español basadas exclusivamente en la traza real de dimensiones evaluadas (`explanationGenerator.js`, sin exponer trazas internas en la API pública; Etapa 8B.3).
- `preferences/`: cálculo puro, determinista e idempotente de `preferencias_inferidas` (`inferredPreferences.config.js`, `signalExtractor.js`, `affinityCalculator.js`, `inferredPreferences.service.js`, `k = 6`, `[0.10, 0.90]`, últimas 100 valoraciones; sin participación todavía en la fórmula del motor difuso v1.1) (Etapa 9).
- `providers/`: adaptadores para proveedores externos de visión artificial (Etapa 8A).

Python se utiliza como herramienta auxiliar para experimentar con funciones de pertenencia, probar reglas difusas, analizar datos y comparar resultados. No se despliega un servidor Python independiente en el MVP.

## 10. Pruebas y validación

El motor deberá probarse con escenarios controlados.

Ejemplos:

**Prueba 1: Compatibilidad de colores**

Dadas varias prendas con colores conocidos, evaluar si el motor identifica combinaciones coherentes según las reglas definidas.

**Prueba 2: Compatibilidad de estilos**

Comprobar que el resultado considere el estilo solicitado y no solamente los colores.

**Prueba 3: Adecuación al clima**

Verificar que las prendas que incumplen restricciones climáticas no sean recomendadas.

**Prueba 4: Preferencias personales**

Comprobar que dos usuarias con preferencias diferentes puedan recibir recomendaciones distintas ante solicitudes similares.

**Prueba 5: Retroalimentación**

Verificar que las valoraciones y reemplazos registrados influyan de manera controlada en las preferencias inferidas.

**Prueba 6: Disponibilidad**

Comprobar que una prenda marcada como no disponible no aparezca en nuevas recomendaciones.

**Prueba 7: Explicabilidad**

Verificar que las explicaciones correspondan a los atributos y reglas que realmente influyeron en la recomendación.

## 11. Integración progresiva según el plan oficial (`10_plan_implementacion.md`)

La incorporación del motor sigue exactamente las etapas definidas en `docs/10_plan_implementacion.md`:

- **Etapa 7 (Primera versión del estilista):** restricciones obligatorias, validez estructural mediante `rol_outfit` y generación inicial con reglas controladas usando prendas propias del armario.
- **Etapa 8A (Visión artificial):** análisis de imágenes mediante proveedor externo, devolución de atributos estimados y confirmación/corrección manual por la usuaria.
- **Etapa 8B (Motor difuso y explicaciones):** subdividida operativamente en **8B.1** (diseño conceptual, especificación matemática Mamdani, política de datos ausentes y escenarios de calibración), **8B.2** (experimentación y calibración en `python/experiments/` sobre una fuente única de parámetros JSON) y **8B.3** (implementación en Node.js de `M5/fuzzy`, `M5/explanations`, evaluación de outfits completos, persistencia en `M6`, frontend y pruebas).
- **Etapa 9 (Retroalimentación y personalización):** interpretación de valoraciones, motivos por elemento y ediciones versionadas para actualizar gradualmente `preferencias_inferidas`.
- **Etapa 10 (Productos externos):** integración de sugerencias externas claramente diferenciadas con snapshots históricos cuando `includeExternalSuggestions = true`.

Las mejoras posteriores (fuera del MVP) podrán incluir modelos de recomendación más avanzados, optimización de funciones de pertenencia con datos reales y aprendizaje automático dedicado.

## 12. Principio de diseño

El motor de inteligencia de ClawSET debe combinar automatización con control de la usuaria.

La inteligencia artificial puede analizar imágenes, estimar atributos y ayudar a generar recomendaciones, pero las preferencias personales deben poder revisarse y corregirse.

La lógica difusa permitirá representar criterios subjetivos de compatibilidad de una manera más flexible que un conjunto de condiciones rígidas.

El objetivo es construir un estilista que no solo genere outfits, sino que pueda explicar sus recomendaciones y mejorar progresivamente a partir de las preferencias de cada usuaria.