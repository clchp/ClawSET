/**
 * Componente SVG 2D seguro y modular para representar:
 * - Maniquí genérico neutro (`type = 'generic'`)
 * - Avatar paramétrico personalizado (`type = 'custom'`)
 * - Acentos cromáticos referenciales 2D de un outfit guardado (nunca probador virtual 3D)
 *
 * Reglas de seguridad:
 * - Cero `innerHTML`: todos los nodos SVG se construyen con `document.createElementNS`.
 * - Paletas y geometrías estrictamente cerradas (ningún color ni atributo libre del usuario).
 */

import {
  AVATAR_ACCESSORIES,
  AVATAR_APPROXIMATE_HEIGHTS,
  AVATAR_BODY_PROPORTIONS,
  AVATAR_FACE_SHAPES,
  AVATAR_HAIR_COLORS,
  AVATAR_HAIR_STYLES,
  AVATAR_MAX_ACCESSORIES,
  AVATAR_SKIN_TONES,
  COLOR_HEX,
} from '../config.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SKIN_MAP = Object.freeze(
  AVATAR_SKIN_TONES.reduce((acc, item) => {
    acc[item.value] = item;
    return acc;
  }, {})
);

const HAIR_COLOR_MAP = Object.freeze(
  AVATAR_HAIR_COLORS.reduce((acc, item) => {
    acc[item.value] = item;
    return acc;
  }, {})
);

const VALID_HAIR_STYLES = new Set(AVATAR_HAIR_STYLES.map((item) => item.value));
const VALID_FACE_SHAPES = new Set(AVATAR_FACE_SHAPES.map((item) => item.value));
const VALID_BODY_PROPORTIONS = new Set(AVATAR_BODY_PROPORTIONS.map((item) => item.value));
const VALID_HEIGHTS = new Set(AVATAR_APPROXIMATE_HEIGHTS.map((item) => item.value));
const VALID_ACCESSORIES = new Set(AVATAR_ACCESSORIES.map((item) => item.value));

const VISUAL_DEFAULTS = Object.freeze({
  skinTone: 'light',
  hairStyle: 'medium_straight',
  hairColor: 'dark_brown',
  faceShape: 'oval',
  bodyProportions: 'balanced',
  approximateHeight: 'average',
  accessories: Object.freeze([]),
});

const PROPORTION_GEOMETRY = Object.freeze({
  petite: Object.freeze({ shoulderHalf: 33, waistHalf: 21, hipHalf: 31, armOffset: 37, legOffset: 13 }),
  straight: Object.freeze({ shoulderHalf: 37, waistHalf: 30, hipHalf: 33, armOffset: 41, legOffset: 14 }),
  balanced: Object.freeze({ shoulderHalf: 38, waistHalf: 24, hipHalf: 37, armOffset: 42, legOffset: 15 }),
  curvy: Object.freeze({ shoulderHalf: 38, waistHalf: 22, hipHalf: 44, armOffset: 43, legOffset: 16 }),
  athletic: Object.freeze({ shoulderHalf: 44, waistHalf: 28, hipHalf: 35, armOffset: 48, legOffset: 15 }),
});

const HEIGHT_SCALE = Object.freeze({
  short: 0.93,
  average: 1.0,
  tall: 1.055,
});

const FACE_GEOMETRY = Object.freeze({
  oval: Object.freeze({ rx: 24, ry: 30, jawRound: 18 }),
  round: Object.freeze({ rx: 27, ry: 27, jawRound: 24 }),
  heart: Object.freeze({ rx: 25, ry: 29, jawRound: 12 }),
  square: Object.freeze({ rx: 25, ry: 28, jawRound: 8 }),
  oblong: Object.freeze({ rx: 22, ry: 33, jawRound: 16 }),
});

const NEUTRAL_BASE_OUTFIT = Object.freeze({
  upperFill: '#EAD9FD',
  upperStroke: '#7B5EA7',
  lowerFill: '#665977',
  lowerStroke: '#4A454F',
  footwearFill: '#4A454F',
});

/**
 * Resuelve únicamente un color del catálogo cerrado de prendas de ClawSET.
 * Nunca acepta hexadecimales arbitrarios ni valores no permitidos.
 */
export function resolveSafeColorHex(colorKey) {
  if (typeof colorKey !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(COLOR_HEX, colorKey) ? COLOR_HEX[colorKey] : null;
}

/**
 * Resuelve la especificación visual normalizada sin mutar la configuración guardada.
 * Los valores faltantes usan predeterminados visuales únicamente para renderizar.
 */
export function resolveAvatarVisualSpec({
  type = 'generic',
  configuration = {},
  outfitAccents = null,
} = {}) {
  const safeType = type === 'custom' ? 'custom' : 'generic';
  const cfg = configuration && typeof configuration === 'object' ? configuration : {};

  const skinTone =
    safeType === 'custom' && SKIN_MAP[cfg.skinTone] ? cfg.skinTone : VISUAL_DEFAULTS.skinTone;
  const hairStyle =
    safeType === 'custom' && VALID_HAIR_STYLES.has(cfg.hairStyle)
      ? cfg.hairStyle
      : VISUAL_DEFAULTS.hairStyle;
  const hairColor =
    safeType === 'custom' && HAIR_COLOR_MAP[cfg.hairColor]
      ? cfg.hairColor
      : VISUAL_DEFAULTS.hairColor;
  const faceShape =
    safeType === 'custom' && VALID_FACE_SHAPES.has(cfg.faceShape)
      ? cfg.faceShape
      : VISUAL_DEFAULTS.faceShape;
  const bodyProportions =
    safeType === 'custom' && VALID_BODY_PROPORTIONS.has(cfg.bodyProportions)
      ? cfg.bodyProportions
      : VISUAL_DEFAULTS.bodyProportions;
  const approximateHeight =
    safeType === 'custom' && VALID_HEIGHTS.has(cfg.approximateHeight)
      ? cfg.approximateHeight
      : VISUAL_DEFAULTS.approximateHeight;

  const accessories = [];
  if (safeType === 'custom' && Array.isArray(cfg.accessories)) {
    for (const item of cfg.accessories) {
      if (
        VALID_ACCESSORIES.has(item) &&
        !accessories.includes(item) &&
        accessories.length < AVATAR_MAX_ACCESSORIES
      ) {
        accessories.push(item);
      }
    }
  }

  const safeAccents = {};
  if (outfitAccents && typeof outfitAccents === 'object') {
    for (const role of ['upper_body', 'lower_body', 'full_body', 'outerwear', 'footwear', 'accessory']) {
      const hex = resolveSafeColorHex(outfitAccents[role]);
      if (hex) {
        safeAccents[role] = hex;
      }
    }
  }

  return {
    type: safeType,
    skin: SKIN_MAP[skinTone],
    skinTone,
    hairStyle,
    hairColor,
    hairPalette: HAIR_COLOR_MAP[hairColor],
    faceShape,
    faceGeom: FACE_GEOMETRY[faceShape],
    bodyProportions,
    bodyGeom: PROPORTION_GEOMETRY[bodyProportions],
    approximateHeight,
    heightScale: HEIGHT_SCALE[approximateHeight],
    accessories,
    outfitAccents: safeAccents,
  };
}

function svgEl(doc, tag, attrs = {}) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(key, String(value));
    }
  }
  return node;
}

function strokeForColor(hex, fallback = '#4A454F') {
  if (!hex) return fallback;
  return hex.toUpperCase() === '#FFFFFF' ? '#B8AEBE' : '#2E2936';
}

function renderBackdrop(doc, root, hasOutfit) {
  const bgGroup = svgEl(doc, 'g', { 'data-layer': 'backdrop' });

  bgGroup.appendChild(
    svgEl(doc, 'rect', {
      x: 16,
      y: 16,
      width: 228,
      height: 408,
      rx: 114,
      fill: hasOutfit ? '#F6EEFC' : '#F8F1F9',
      stroke: '#E4D8EE',
      'stroke-width': 1.5,
    })
  );

  // Pedestal editorial
  bgGroup.appendChild(
    svgEl(doc, 'ellipse', {
      cx: 130,
      cy: 396,
      rx: 66,
      ry: 10,
      fill: '#E8DFED',
    })
  );

  root.appendChild(bgGroup);
}

function renderOutfitLayerOnMannequin(doc, group, accents) {
  const hasFull = Boolean(accents.full_body);
  const hasUpper = Boolean(accents.upper_body);
  const hasLower = Boolean(accents.lower_body);
  const hasOuter = Boolean(accents.outerwear);
  const hasFoot = Boolean(accents.footwear);
  const hasAcc = Boolean(accents.accessory);

  if (hasFull) {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 98 134 Q 130 124 162 134 L 154 204 L 176 312 Q 130 322 84 312 L 106 204 Z',
        fill: accents.full_body,
        stroke: strokeForColor(accents.full_body),
        'stroke-width': 1.5,
        'data-outfit-role': 'full_body',
      })
    );
  } else {
    if (hasUpper) {
      group.appendChild(
        svgEl(doc, 'path', {
          d: 'M 95 134 Q 130 124 165 134 L 156 212 Q 130 218 104 212 Z',
          fill: accents.upper_body,
          stroke: strokeForColor(accents.upper_body),
          'stroke-width': 1.5,
          'data-outfit-role': 'upper_body',
        })
      );
    }
    if (hasLower) {
      group.appendChild(
        svgEl(doc, 'path', {
          d: 'M 103 211 Q 130 217 157 211 L 166 322 L 136 322 L 130 258 L 124 322 L 94 322 Z',
          fill: accents.lower_body,
          stroke: strokeForColor(accents.lower_body),
          'stroke-width': 1.5,
          'data-outfit-role': 'lower_body',
        })
      );
    }
  }

  if (hasOuter) {
    // Solapas abiertas de abrigo / chaqueta editorial
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 90 132 L 116 132 L 112 276 L 86 270 Z',
        fill: accents.outerwear,
        stroke: strokeForColor(accents.outerwear),
        'stroke-width': 1.5,
        opacity: '0.94',
        'data-outfit-role': 'outerwear',
      })
    );
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 170 132 L 144 132 L 148 276 L 174 270 Z',
        fill: accents.outerwear,
        stroke: strokeForColor(accents.outerwear),
        'stroke-width': 1.5,
        opacity: '0.94',
        'data-outfit-role': 'outerwear',
      })
    );
  }

  if (hasFoot) {
    group.appendChild(
      svgEl(doc, 'rect', {
        x: 102,
        y: 374,
        width: 22,
        height: 14,
        rx: 7,
        fill: accents.footwear,
        stroke: strokeForColor(accents.footwear),
        'stroke-width': 1.3,
        'data-outfit-role': 'footwear',
      })
    );
    group.appendChild(
      svgEl(doc, 'rect', {
        x: 136,
        y: 374,
        width: 22,
        height: 14,
        rx: 7,
        fill: accents.footwear,
        stroke: strokeForColor(accents.footwear),
        'stroke-width': 1.3,
        'data-outfit-role': 'footwear',
      })
    );
  }

  if (hasAcc) {
    group.appendChild(
      svgEl(doc, 'rect', {
        x: 176,
        y: 236,
        width: 26,
        height: 28,
        rx: 6,
        fill: accents.accessory,
        stroke: strokeForColor(accents.accessory),
        'stroke-width': 1.4,
        'data-outfit-role': 'accessory',
      })
    );
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 182 236 C 182 225, 196 225, 196 236',
        fill: 'none',
        stroke: strokeForColor(accents.accessory),
        'stroke-width': 1.6,
      })
    );
  }
}

function renderGenericMannequin(doc, root, spec) {
  const g = svgEl(doc, 'g', { 'data-figure-type': 'generic' });

  // Soporte vertical editorial del maniquí
  g.appendChild(
    svgEl(doc, 'line', {
      x1: 130,
      y1: 278,
      x2: 130,
      y2: 392,
      stroke: '#9B8AB2',
      'stroke-width': 4,
      'stroke-linecap': 'round',
    })
  );
  g.appendChild(
    svgEl(doc, 'path', {
      d: 'M 102 394 Q 130 385 158 394',
      fill: 'none',
      stroke: '#8D7AA7',
      'stroke-width': 4,
      'stroke-linecap': 'round',
    })
  );

  // Cabeza y cuello neutros de maniquí
  g.appendChild(
    svgEl(doc, 'rect', {
      x: 121,
      y: 102,
      width: 18,
      height: 24,
      rx: 8,
      fill: '#EAE3F2',
      stroke: '#A999BF',
      'stroke-width': 1.6,
    })
  );
  g.appendChild(
    svgEl(doc, 'ellipse', {
      cx: 130,
      cy: 76,
      rx: 21,
      ry: 27,
      fill: '#F1ECF7',
      stroke: '#A999BF',
      'stroke-width': 1.8,
    })
  );

  // Busto / torso editorial neutro (sin proporciones personalizadas)
  g.appendChild(
    svgEl(doc, 'path', {
      d: 'M 94 134 Q 130 122 166 134 C 166 164, 155 186, 154 206 C 155 224, 166 250, 162 276 Q 130 286 98 276 C 94 250, 105 224, 106 206 C 105 186, 94 164, 94 134 Z',
      fill: '#EFEAF6',
      stroke: '#A999BF',
      'stroke-width': 1.8,
    })
  );

  // Líneas sutiles de costura de atelier
  g.appendChild(
    svgEl(doc, 'line', {
      x1: 130,
      y1: 128,
      x2: 130,
      y2: 280,
      stroke: '#C9BDD9',
      'stroke-width': 1.2,
      'stroke-dasharray': '4 4',
    })
  );
  g.appendChild(
    svgEl(doc, 'path', {
      d: 'M 106 206 Q 130 212 154 206',
      fill: 'none',
      stroke: '#B9AACF',
      'stroke-width': 1.4,
    })
  );

  if (Object.keys(spec.outfitAccents).length > 0) {
    renderOutfitLayerOnMannequin(doc, g, spec.outfitAccents);
  }

  root.appendChild(g);
}

function renderHairBack(doc, group, style, palette) {
  if (style === 'bald' || style === 'short') return;

  const fill = palette.hex;
  const stroke = palette.highlight;

  if (style === 'bob') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 94 74 C 90 104, 96 120, 106 122 L 154 122 C 164 120, 170 104, 166 74 C 162 36, 98 36, 94 74 Z',
        fill,
        stroke,
        'stroke-width': 1,
      })
    );
  } else if (style === 'medium_straight') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 92 74 C 88 112, 92 142, 100 150 L 160 150 C 168 142, 172 112, 168 74 C 164 36, 96 36, 92 74 Z',
        fill,
      })
    );
  } else if (style === 'long_straight') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 90 74 C 86 122, 88 168, 96 188 L 164 188 C 172 168, 174 122, 170 74 C 166 35, 94 35, 90 74 Z',
        fill,
      })
    );
  } else if (style === 'wavy') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 90 74 C 82 96, 94 114, 86 136 C 80 154, 90 172, 98 184 L 162 184 C 170 172, 180 154, 174 136 C 166 114, 178 96, 170 74 C 166 35, 94 35, 90 74 Z',
        fill,
      })
    );
  } else if (style === 'curly') {
    const curls = [
      [94, 72, 15], [166, 72, 15], [90, 94, 16], [170, 94, 16],
      [94, 118, 16], [166, 118, 16], [102, 138, 14], [158, 138, 14],
      [112, 54, 16], [130, 50, 17], [148, 54, 16],
    ];
    for (const [cx, cy, r] of curls) {
      group.appendChild(svgEl(doc, 'circle', { cx, cy, r, fill }));
    }
  } else if (style === 'braids') {
    group.appendChild(
      svgEl(doc, 'ellipse', { cx: 130, cy: 74, rx: 35, ry: 32, fill })
    );
    // Dos trenzas laterales simétricas
    for (const side of [-1, 1]) {
      const bx = 130 + side * 31;
      for (let i = 0; i < 6; i += 1) {
        group.appendChild(
          svgEl(doc, 'ellipse', {
            cx: bx,
            cy: 102 + i * 15,
            rx: 7,
            ry: 9,
            fill,
            stroke,
            'stroke-width': 1,
          })
        );
      }
    }
  } else if (style === 'bun') {
    group.appendChild(svgEl(doc, 'circle', { cx: 130, cy: 36, r: 17, fill, stroke, 'stroke-width': 1.2 }));
    group.appendChild(svgEl(doc, 'ellipse', { cx: 130, cy: 70, rx: 32, ry: 28, fill }));
  } else if (style === 'ponytail') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 148 56 C 178 58, 186 96, 178 148 C 174 162, 162 160, 160 144 C 164 112, 160 88, 146 76 Z',
        fill,
        stroke,
        'stroke-width': 1,
      })
    );
    group.appendChild(svgEl(doc, 'ellipse', { cx: 130, cy: 70, rx: 32, ry: 28, fill }));
  }
}

function renderHairFront(doc, group, style, palette) {
  if (style === 'bald') return;
  const fill = palette.hex;

  if (style === 'short') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: 'M 101 75 C 100 39, 160 39, 159 75 C 150 61, 110 61, 101 75 Z',
        fill,
      })
    );
    return;
  }

  // Flequillo suave / línea superior que cubre limpiamente la coronilla en las 5 formas faciales
  group.appendChild(
    svgEl(doc, 'path', {
      d: 'M 100 75 C 100 38, 160 38, 160 75 C 149 60, 134 58, 130 63 C 122 58, 109 60, 100 75 Z',
      fill,
    })
  );
}

function renderHeadAndFace(doc, group, spec) {
  const { rx, ry, jawRound } = spec.faceGeom;
  const cx = 130;
  const cy = 80;

  // Orejas sutiles
  group.appendChild(svgEl(doc, 'ellipse', { cx: cx - rx + 1, cy: cy + 3, rx: 4.5, ry: 7, fill: spec.skin.shade }));
  group.appendChild(svgEl(doc, 'ellipse', { cx: cx + rx - 1, cy: cy + 3, rx: 4.5, ry: 7, fill: spec.skin.shade }));

  // Contorno facial según forma elegida
  if (spec.faceShape === 'heart') {
    group.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx} ${cy - ry} C ${cx + rx + 4} ${cy - ry}, ${cx + rx + 2} ${cy + 4}, ${cx} ${cy + ry} C ${cx - rx - 2} ${cy + 4}, ${cx - rx - 4} ${cy - ry}, ${cx} ${cy - ry} Z`,
        fill: spec.skin.hex,
        stroke: spec.skin.shade,
        'stroke-width': 1.2,
      })
    );
  } else if (spec.faceShape === 'square') {
    group.appendChild(
      svgEl(doc, 'rect', {
        x: cx - rx,
        y: cy - ry + 2,
        width: rx * 2,
        height: ry * 2 - 2,
        rx: jawRound,
        ry: jawRound + 4,
        fill: spec.skin.hex,
        stroke: spec.skin.shade,
        'stroke-width': 1.2,
      })
    );
  } else {
    group.appendChild(
      svgEl(doc, 'ellipse', {
        cx,
        cy,
        rx,
        ry,
        fill: spec.skin.hex,
        stroke: spec.skin.shade,
        'stroke-width': 1.2,
      })
    );
  }

  // Rasgos editoriales minimalistas
  const ink = '#3A2E39';
  group.appendChild(svgEl(doc, 'path', { d: 'M 115 74 Q 120 71 125 74', fill: 'none', stroke: ink, 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
  group.appendChild(svgEl(doc, 'path', { d: 'M 135 74 Q 140 71 145 74', fill: 'none', stroke: ink, 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
  group.appendChild(svgEl(doc, 'circle', { cx: 120, cy: 81, r: 2.3, fill: ink }));
  group.appendChild(svgEl(doc, 'circle', { cx: 140, cy: 81, r: 2.3, fill: ink }));
  group.appendChild(svgEl(doc, 'path', { d: 'M 124 95 Q 130 100 136 95', fill: 'none', stroke: '#9E6268', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
}

function renderAccessories(doc, group, spec) {
  const { rx } = spec.faceGeom;
  for (const acc of spec.accessories) {
    if (acc === 'headband') {
      group.appendChild(
        svgEl(doc, 'path', {
          d: 'M 103 66 Q 130 43 157 66',
          fill: 'none',
          stroke: '#7B5EA7',
          'stroke-width': 5.5,
          'stroke-linecap': 'round',
          'data-accessory': 'headband',
        })
      );
    } else if (acc === 'glasses') {
      const g = svgEl(doc, 'g', { 'data-accessory': 'glasses' });
      g.appendChild(svgEl(doc, 'rect', { x: 109, y: 74, width: 18, height: 12, rx: 4, fill: 'rgba(255,255,255,0.28)', stroke: '#3B2F4A', 'stroke-width': 1.8 }));
      g.appendChild(svgEl(doc, 'rect', { x: 133, y: 74, width: 18, height: 12, rx: 4, fill: 'rgba(255,255,255,0.28)', stroke: '#3B2F4A', 'stroke-width': 1.8 }));
      g.appendChild(svgEl(doc, 'line', { x1: 127, y1: 80, x2: 133, y2: 80, stroke: '#3B2F4A', 'stroke-width': 1.8 }));
      group.appendChild(g);
    } else if (acc === 'sunglasses') {
      const g = svgEl(doc, 'g', { 'data-accessory': 'sunglasses' });
      g.appendChild(svgEl(doc, 'rect', { x: 108, y: 74, width: 19, height: 13, rx: 4, fill: '#2B2335', stroke: '#1D1B20', 'stroke-width': 1.6 }));
      g.appendChild(svgEl(doc, 'rect', { x: 133, y: 74, width: 19, height: 13, rx: 4, fill: '#2B2335', stroke: '#1D1B20', 'stroke-width': 1.6 }));
      g.appendChild(svgEl(doc, 'line', { x1: 127, y1: 79, x2: 133, y2: 79, stroke: '#1D1B20', 'stroke-width': 2 }));
      group.appendChild(g);
    } else if (acc === 'earrings') {
      const g = svgEl(doc, 'g', { 'data-accessory': 'earrings' });
      g.appendChild(svgEl(doc, 'circle', { cx: 130 - rx - 1, cy: 92, r: 3.4, fill: '#D9B664', stroke: '#8E6B24', 'stroke-width': 1 }));
      g.appendChild(svgEl(doc, 'circle', { cx: 130 + rx + 1, cy: 92, r: 3.4, fill: '#D9B664', stroke: '#8E6B24', 'stroke-width': 1 }));
      group.appendChild(g);
    } else if (acc === 'necklace') {
      const g = svgEl(doc, 'g', { 'data-accessory': 'necklace' });
      g.appendChild(svgEl(doc, 'path', { d: 'M 116 128 Q 130 144 144 128', fill: 'none', stroke: '#C8A24A', 'stroke-width': 2 }));
      g.appendChild(svgEl(doc, 'circle', { cx: 130, cy: 138, r: 3.5, fill: '#E5C675', stroke: '#8E6B24', 'stroke-width': 1 }));
      group.appendChild(g);
    }
  }
}

function renderCustomAvatar(doc, root, spec) {
  const { shoulderHalf, waistHalf, hipHalf, armOffset, legOffset } = spec.bodyGeom;
  const cx = 130;
  const scale = spec.heightScale;
  // Escala vertical anclada en la base (y = 394) para mantener la figura centrada sobre el pedestal
  const translateY = (1 - scale) * 394;

  const figure = svgEl(doc, 'g', {
    'data-figure-type': 'custom',
    'data-skin-tone': spec.skinTone,
    'data-hair-style': spec.hairStyle,
    'data-hair-color': spec.hairColor,
    'data-face-shape': spec.faceShape,
    'data-body-proportions': spec.bodyProportions,
    'data-approximate-height': spec.approximateHeight,
    transform: `translate(0 ${translateY.toFixed(2)}) scale(1 ${scale.toFixed(3)})`,
  });

  // 1. Capa posterior de cabello
  renderHairBack(doc, figure, spec.hairStyle, spec.hairPalette);

  // 2. Piernas y brazos base
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx - legOffset - 8,
      y: 266,
      width: 16,
      height: 112,
      rx: 8,
      fill: spec.skin.hex,
    })
  );
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx + legOffset - 8,
      y: 266,
      width: 16,
      height: 112,
      rx: 8,
      fill: spec.skin.hex,
    })
  );
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx - armOffset - 6,
      y: 136,
      width: 13,
      height: 108,
      rx: 6.5,
      fill: spec.skin.hex,
    })
  );
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx + armOffset - 7,
      y: 136,
      width: 13,
      height: 108,
      rx: 6.5,
      fill: spec.skin.hex,
    })
  );

  // 3. Cuello
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx - 8.5,
      y: 104,
      width: 17,
      height: 28,
      rx: 7,
      fill: spec.skin.shade,
    })
  );

  // 4. Capas de vestuario 2D (neutras por defecto o teñidas con los colores del outfit seleccionado)
  const accents = spec.outfitAccents;
  const hasFull = Boolean(accents.full_body);
  const upperFill = accents.upper_body || NEUTRAL_BASE_OUTFIT.upperFill;
  const lowerFill = accents.lower_body || NEUTRAL_BASE_OUTFIT.lowerFill;
  const footwearFill = accents.footwear || NEUTRAL_BASE_OUTFIT.footwearFill;

  if (hasFull) {
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx - shoulderHalf} 134 Q ${cx} 124 ${cx + shoulderHalf} 134 L ${cx + waistHalf} 206 L ${cx + hipHalf + 8} 326 Q ${cx} 336 ${cx - hipHalf - 8} 326 L ${cx - waistHalf} 206 Z`,
        fill: accents.full_body,
        stroke: strokeForColor(accents.full_body),
        'stroke-width': 1.5,
        'data-outfit-role': 'full_body',
      })
    );
  } else {
    // Parte superior
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx - shoulderHalf} 134 Q ${cx} 124 ${cx + shoulderHalf} 134 L ${cx + waistHalf + 2} 214 Q ${cx} 220 ${cx - waistHalf - 2} 214 Z`,
        fill: upperFill,
        stroke: strokeForColor(accents.upper_body, NEUTRAL_BASE_OUTFIT.upperStroke),
        'stroke-width': 1.4,
        'data-outfit-role': accents.upper_body ? 'upper_body' : undefined,
      })
    );

    // Parte inferior
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx - waistHalf - 1} 213 Q ${cx} 219 ${cx + waistHalf + 1} 213 C ${cx + hipHalf + 2} 236, ${cx + hipHalf} 262, ${cx + legOffset + 12} 352 L ${cx + legOffset - 8} 352 L ${cx} 266 L ${cx - legOffset + 8} 352 L ${cx - legOffset - 12} 352 C ${cx - hipHalf} 262, ${cx - hipHalf - 2} 236, ${cx - waistHalf - 1} 213 Z`,
        fill: lowerFill,
        stroke: strokeForColor(accents.lower_body, NEUTRAL_BASE_OUTFIT.lowerStroke),
        'stroke-width': 1.4,
        'data-outfit-role': accents.lower_body ? 'lower_body' : undefined,
      })
    );
  }

  // Abrigo / Chaqueta opcional
  if (accents.outerwear) {
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx - shoulderHalf - 4} 132 L ${cx - 12} 132 L ${cx - 16} 280 L ${cx - hipHalf - 6} 274 Z`,
        fill: accents.outerwear,
        stroke: strokeForColor(accents.outerwear),
        'stroke-width': 1.4,
        opacity: '0.94',
        'data-outfit-role': 'outerwear',
      })
    );
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx + shoulderHalf + 4} 132 L ${cx + 12} 132 L ${cx + 16} 280 L ${cx + hipHalf + 6} 274 Z`,
        fill: accents.outerwear,
        stroke: strokeForColor(accents.outerwear),
        'stroke-width': 1.4,
        opacity: '0.94',
        'data-outfit-role': 'outerwear',
      })
    );
  }

  // Calzado
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx - legOffset - 11,
      y: 374,
      width: 22,
      height: 14,
      rx: 7,
      fill: footwearFill,
      stroke: strokeForColor(accents.footwear, '#2E2936'),
      'stroke-width': 1.3,
      'data-outfit-role': accents.footwear ? 'footwear' : undefined,
    })
  );
  figure.appendChild(
    svgEl(doc, 'rect', {
      x: cx + legOffset - 11,
      y: 374,
      width: 22,
      height: 14,
      rx: 7,
      fill: footwearFill,
      stroke: strokeForColor(accents.footwear, '#2E2936'),
      'stroke-width': 1.3,
      'data-outfit-role': accents.footwear ? 'footwear' : undefined,
    })
  );

  // Accesorio del outfit seleccionado (bolso / detalle lateral 2D)
  if (accents.accessory) {
    figure.appendChild(
      svgEl(doc, 'rect', {
        x: cx + armOffset + 10,
        y: 238,
        width: 24,
        height: 26,
        rx: 6,
        fill: accents.accessory,
        stroke: strokeForColor(accents.accessory),
        'stroke-width': 1.4,
        'data-outfit-role': 'accessory',
      })
    );
    figure.appendChild(
      svgEl(doc, 'path', {
        d: `M ${cx + armOffset + 15} 238 C ${cx + armOffset + 15} 227, ${cx + armOffset + 29} 227, ${cx + armOffset + 29} 238`,
        fill: 'none',
        stroke: strokeForColor(accents.accessory),
        'stroke-width': 1.6,
      })
    );
  }

  // 5. Rostro, cabello frontal y accesorios personales del avatar
  renderHeadAndFace(doc, figure, spec);
  renderHairFront(doc, figure, spec.hairStyle, spec.hairPalette);
  renderAccessories(doc, figure, spec);

  root.appendChild(figure);
}

/**
 * Construye y devuelve un nodo `<svg>` completo creado de forma segura con `createElementNS`.
 *
 * @param {object} options
 * @param {'generic'|'custom'} [options.type='generic']
 * @param {object} [options.configuration={}]
 * @param {object|null} [options.outfitAccents=null] Mapa `{ role: colorKey }` del outfit seleccionado
 * @param {string} [options.ariaLabel]
 * @param {Document} [options.doc=document]
 * @returns {SVGSVGElement}
 */
export function createAvatarFigureSvg({
  type = 'generic',
  configuration = {},
  outfitAccents = null,
  ariaLabel = null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (!doc || typeof doc.createElementNS !== 'function') {
    throw new Error('Se requiere un objeto Document con soporte createElementNS para renderizar el avatar.');
  }

  const spec = resolveAvatarVisualSpec({ type, configuration, outfitAccents });
  const hasOutfit = Object.keys(spec.outfitAccents).length > 0;
  const label =
    ariaLabel ||
    (spec.type === 'custom'
      ? hasOutfit
        ? 'Avatar personalizado con previsualización referencial 2D de outfit'
        : 'Avatar personalizado en 2D'
      : hasOutfit
        ? 'Maniquí genérico neutro con previsualización referencial 2D de outfit'
        : 'Maniquí genérico neutro en 2D');

  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 260 440',
    role: 'img',
    'aria-label': label,
    class: 'avatar-figure-svg',
  });

  renderBackdrop(doc, svg, hasOutfit);

  if (spec.type === 'custom') {
    renderCustomAvatar(doc, svg, spec);
  } else {
    renderGenericMannequin(doc, svg, spec);
  }

  return svg;
}
