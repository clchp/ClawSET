"""Extractores deterministas de características para las 5 dimensiones de ClawSET (v1.1).

Lee todas las matrices, pesos visuales, roles estructurales y parámetros de mezcla
(worstStructuralBlend) directamente desde fuzzyConfig.v1.json sin duplicar valores.
Implementa la política estricta de datos ausentes: ninguna dimensión sin información
suficiente recibe 0.5 por defecto y ninguna prenda sin atributos es penalizada.
"""

from __future__ import annotations

import unicodedata
from typing import Any

from membership import clamp


def _normalize_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    text = value.strip().lower()
    decomposed = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def _role_weight(garment: dict[str, Any], role_weights: dict[str, float]) -> float:
    return float(role_weights.get(garment.get("outfitRole", ""), 1.0))


def _blend_weighted_and_worst_structural(
    items: list[tuple[float, float, bool]],
    worst_blend: float,
) -> float:
    """Combina promedio ponderado global con la peor puntuación entre piezas estructurales.

    - Los accesorios (is_structural=False) participan en el promedio con su peso bajo (0.6)
      pero NO dominan ni disparan la penalización de peor pieza estructural.
    - Cuando worst_blend == 0.0 devuelve el promedio ponderado puro.
    """
    if not items:
        return 0.0
    total_w = sum(w for _, w, _ in items)
    weighted_avg = sum(v * w for v, w, _ in items) / total_w
    beta = clamp(worst_blend, 0.0, 1.0)
    if beta == 0.0:
        return weighted_avg

    structural_vals = [v for v, _, is_struct in items if is_struct]
    if not structural_vals:
        return weighted_avg
    return (1.0 - beta) * weighted_avg + beta * min(structural_vals)


def extract_color_dimension(
    garments: list[dict[str, Any]],
    config: dict[str, Any],
) -> dict[str, Any]:
    """Dimensión 1: Compatibilidad cromática (C) sobre el outfit completo."""
    fe = config["featureExtraction"]
    role_weights = fe["roleVisualWeights"]
    structural_roles = set(fe.get("structuralRoles", ["upper_body", "lower_body", "full_body", "footwear", "outerwear"]))
    worst_blend = float(fe.get("worstStructuralBlend", 0.25))
    cfg = fe["color"]

    valid_garments = [g for g in garments if isinstance(g.get("mainColor"), str) and g["mainColor"].strip()]
    if len(valid_garments) < 2:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Se requieren al menos dos prendas con color principal para evaluar armonía cromática."},
        }

    neutrals = set(cfg["neutralColors"])
    strong_anchor_ratio = float(cfg.get("strongNeutralAnchorRatio", 0.45))
    wheel = cfg["chromaticWheelOrder"]
    wheel_index = {c: idx for idx, c in enumerate(wheel)}
    wheel_len = len(wheel)

    lightness_map: dict[str, int] = {}
    for color in cfg["lightnessGroups"]["dark"]:
        lightness_map[color] = 0
    for color in cfg["lightnessGroups"]["mid"]:
        lightness_map[color] = 1
    for color in cfg["lightnessGroups"]["light"]:
        lightness_map[color] = 2

    main_colors = [g["mainColor"].strip().lower() for g in valid_garments]
    all_secondary = [
        c.strip().lower()
        for g in valid_garments
        for c in (g.get("secondaryColors") or [])
        if isinstance(c, str) and c.strip()
    ]

    distinct_main = set(main_colors)
    chromatic_main = [c for c in distinct_main if c not in neutrals]

    total_visual_w = sum(_role_weight(g, role_weights) for g in valid_garments)
    neutral_visual_w = sum(
        _role_weight(g, role_weights)
        for g in valid_garments
        if g["mainColor"].strip().lower() in neutrals
    )
    neutral_ratio = neutral_visual_w / total_visual_w if total_visual_w > 0 else 0.0
    has_strong_anchor = neutral_ratio >= strong_anchor_ratio
    has_any_anchor = neutral_ratio > 0.0

    # 1. Estructura y carga de paleta
    n_chrom = len(chromatic_main)
    if n_chrom == 0:
        palette_score = 0.94
    elif n_chrom == 1:
        palette_score = 0.92 if has_any_anchor else 0.86
    elif n_chrom == 2:
        palette_score = 0.82 if has_strong_anchor else (0.64 if has_any_anchor else 0.56)
    elif n_chrom == 3:
        palette_score = 0.44 if has_strong_anchor else (0.30 if has_any_anchor else 0.22)
    else:
        palette_score = 0.24 if has_any_anchor else 0.12

    # 2. Relación cromática entre pares ponderados por área visual + mezcla peor par estructural
    pair_cfg = cfg["pairScores"]
    pair_items: list[tuple[float, float, bool]] = []
    for i in range(len(valid_garments)):
        for j in range(i + 1, len(valid_garments)):
            g1, g2 = valid_garments[i], valid_garments[j]
            c1 = g1["mainColor"].strip().lower()
            c2 = g2["mainColor"].strip().lower()
            w = (_role_weight(g1, role_weights) + _role_weight(g2, role_weights)) / 2.0
            is_struct = g1.get("outfitRole") in structural_roles and g2.get("outfitRole") in structural_roles

            if c1 == c2:
                rel = pair_cfg["sameColor"]
            elif c1 in neutrals and c2 in neutrals:
                rel = pair_cfg["neutralToNeutral"]
            elif c1 in neutrals or c2 in neutrals:
                rel = pair_cfg["neutralToChromatic"]
            elif c1 in wheel_index and c2 in wheel_index:
                raw_dist = abs(wheel_index[c1] - wheel_index[c2])
                dist = min(raw_dist, wheel_len - raw_dist)
                if dist == 1:
                    rel = pair_cfg["analogousStep1"]
                elif dist == 2:
                    rel = pair_cfg["step2WithNeutralAnchor"] if has_strong_anchor else pair_cfg["step2WithoutAnchor"]
                else:
                    rel = (
                        pair_cfg["complementaryStep3WithNeutralAnchor"]
                        if has_strong_anchor
                        else pair_cfg["complementaryStep3WithoutAnchor"]
                    )
            else:
                rel = 0.60

            pair_items.append((rel, w, is_struct))

    pair_score = _blend_weighted_and_worst_structural(pair_items, worst_blend) if pair_items else 0.70

    # 3. Contraste de luminosidad aproximado (Ou & Luo 2006 como criterio orientativo)
    levels = [lightness_map.get(c, 1) for c in main_colors]
    spread = max(levels) - min(levels)
    if len(distinct_main) == 1:
        contrast_score = 0.85
    elif spread == 2:
        contrast_score = 0.90 if has_any_anchor else 0.68
    elif spread == 1:
        contrast_score = 0.82
    else:
        contrast_score = 0.65 if n_chrom <= 1 else 0.45

    # 4. Cohesión de distribución y acentos
    color_counts: dict[str, int] = {}
    for c in main_colors:
        color_counts[c] = color_counts.get(c, 0) + 1
    repeated_colors = [c for c, cnt in color_counts.items() if cnt >= 2]
    secondary_links = sum(1 for c in all_secondary if c in distinct_main)
    unlinked_chromatic_sec = len({c for c in all_secondary if c not in distinct_main and c not in neutrals})

    accent_score = 0.72
    if repeated_colors:
        accent_score += 0.16
    if secondary_links > 0:
        accent_score += 0.10
    accent_score -= 0.16 * unlinked_chromatic_sec
    accent_score = clamp(accent_score, 0.10, 1.0)

    sw = cfg["subWeights"]
    raw_value = (
        sw["paletteStructure"] * palette_score
        + sw["pairRelations"] * pair_score
        + sw["lightnessContrast"] * contrast_score
        + sw["accentCohesion"] * accent_score
    )

    return {
        "evaluable": True,
        "value": round(clamp(raw_value, 0.0, 1.0), 4),
        "evidence": {
            "mainColors": main_colors,
            "chromaticCount": n_chrom,
            "neutralRatio": round(neutral_ratio, 4),
            "hasStrongNeutralAnchor": has_strong_anchor,
            "repeatedColors": sorted(repeated_colors),
            "subScores": {
                "paletteStructure": round(palette_score, 4),
                "pairRelations": round(pair_score, 4),
                "lightnessContrast": round(contrast_score, 4),
                "accentCohesion": round(accent_score, 4),
            },
        },
    }


def extract_style_dimension(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    """Dimensión 2: Compatibilidad estilística (S) sobre el outfit completo."""
    fe = config["featureExtraction"]
    role_weights = fe["roleVisualWeights"]
    structural_roles = set(fe.get("structuralRoles", ["upper_body", "lower_body", "full_body", "footwear", "outerwear"]))
    worst_blend = float(fe.get("worstStructuralBlend", 0.25))
    cfg = fe["style"]
    affinity = cfg["affinityMatrix"]

    desired_style = request.get("desiredStyle")
    if isinstance(desired_style, str):
        desired_style = desired_style.strip().lower() or None
    else:
        desired_style = None

    tagged = [
        g for g in garments
        if isinstance(g.get("associatedStyles"), list) and len(g["associatedStyles"]) > 0
    ]

    can_eval_internal = len(tagged) >= 2
    can_eval_desired = desired_style is not None and desired_style in affinity and len(tagged) >= 1

    if not can_eval_internal and not can_eval_desired:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Sin suficientes prendas con estilos asociados ni estilo deseado comparable."},
        }

    # 1. Coherencia interna entre pares de prendas etiquetadas
    internal_score: float | None = None
    if can_eval_internal:
        pair_items: list[tuple[float, float, bool]] = []
        for i in range(len(tagged)):
            for j in range(i + 1, len(tagged)):
                g1, g2 = tagged[i], tagged[j]
                s1 = [s for s in g1["associatedStyles"] if s in affinity]
                s2 = [s for s in g2["associatedStyles"] if s in affinity]
                if not s1 or not s2:
                    continue
                best_pair = max(affinity[a][b] for a in s1 for b in s2)
                w = (_role_weight(g1, role_weights) + _role_weight(g2, role_weights)) / 2.0
                is_struct = g1.get("outfitRole") in structural_roles and g2.get("outfitRole") in structural_roles
                pair_items.append((best_pair, w, is_struct))
        if pair_items:
            internal_score = _blend_weighted_and_worst_structural(pair_items, worst_blend)

    # 2. Alineación con request.desiredStyle (si se solicitó)
    desired_score: float | None = None
    if can_eval_desired:
        desired_items: list[tuple[float, float, bool]] = []
        for g in tagged:
            valid_styles = [s for s in g["associatedStyles"] if s in affinity]
            if not valid_styles:
                continue
            best = max(affinity[s][desired_style] for s in valid_styles)
            desired_items.append((best, _role_weight(g, role_weights), g.get("outfitRole") in structural_roles))
        if desired_items:
            desired_score = _blend_weighted_and_worst_structural(desired_items, worst_blend)

    # 3. Coherencia blanda de estampados y materiales (solo si >= 2 prendas aportan datos)
    solid_kw = set(cfg["solidPatternKeywords"])
    sporty_mats = cfg["sportyMaterials"]
    formal_mats = cfg["formalMaterials"]

    patterns_present = [
        _normalize_text(g.get("pattern"))
        for g in garments
        if isinstance(g.get("pattern"), str) and g["pattern"].strip()
    ]
    materials_present = [
        _normalize_text(g.get("material"))
        for g in garments
        if isinstance(g.get("material"), str) and g["material"].strip()
    ]

    texture_score: float | None = None
    if len(patterns_present) >= 2 or len(materials_present) >= 2:
        t_score = 0.88
        non_solid_patterns = [p for p in patterns_present if p not in solid_kw]
        distinct_bold_patterns = set(non_solid_patterns)
        if len(distinct_bold_patterns) == 2:
            t_score -= 0.30
        elif len(distinct_bold_patterns) >= 3:
            t_score -= 0.65

        has_sporty_mat = any(any(k in m for k in sporty_mats) for m in materials_present)
        has_formal_mat = any(any(k in m for k in formal_mats) for m in materials_present)
        if has_sporty_mat and has_formal_mat:
            t_score -= 0.50

        texture_score = clamp(t_score, 0.10, 1.0)

    sw_cfg = cfg["subWeights"]["withDesiredStyle"] if desired_score is not None else cfg["subWeights"]["withoutDesiredStyle"]
    active_parts: list[tuple[float, float]] = []
    if internal_score is not None:
        active_parts.append((sw_cfg["internal"], internal_score))
    if desired_score is not None:
        active_parts.append((sw_cfg["desired"], desired_score))
    if texture_score is not None:
        active_parts.append((sw_cfg["texturePattern"], texture_score))

    if not active_parts:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "No se pudieron calcular subcomponentes de estilo válidos."},
        }

    total_w = sum(w for w, _ in active_parts)
    raw_value = sum(w * v for w, v in active_parts) / total_w

    return {
        "evaluable": True,
        "value": round(clamp(raw_value, 0.0, 1.0), 4),
        "evidence": {
            "desiredStyle": desired_style,
            "taggedGarmentsCount": len(tagged),
            "subScores": {
                "internalCoherence": round(internal_score, 4) if internal_score is not None else None,
                "desiredStyleAlignment": round(desired_score, 4) if desired_score is not None else None,
                "texturePattern": round(texture_score, 4) if texture_score is not None else None,
            },
        },
    }


def extract_occasion_dimension(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    """Dimensión 3: Adecuación a la ocasión (O) sobre el outfit completo."""
    fe = config["featureExtraction"]
    role_weights = fe["roleVisualWeights"]
    structural_roles = set(fe.get("structuralRoles", ["upper_body", "lower_body", "full_body", "footwear", "outerwear"]))
    worst_blend = float(fe.get("worstStructuralBlend", 0.25))
    cfg = fe["occasion"]
    matrix = cfg["styleOccasionMatrix"]
    broad_occasions = set(cfg["broadOccasions"])

    occasion = request.get("occasion")
    if not isinstance(occasion, str) or not occasion.strip():
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "La solicitud no incluye una ocasión válida."},
        }
    occasion = occasion.strip().lower()

    core_roles = {"upper_body", "lower_body", "full_body", "footwear"}
    tagged_core = [
        g for g in garments
        if g.get("outfitRole") in core_roles
        and isinstance(g.get("associatedStyles"), list)
        and any(s in matrix for s in g["associatedStyles"])
    ]
    all_tagged = [
        g for g in garments
        if isinstance(g.get("associatedStyles"), list)
        and any(s in matrix for s in g["associatedStyles"])
    ]

    if len(tagged_core) == 0 and occasion in broad_occasions:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Sin estilos declarados en prendas para discriminar una ocasión amplia."},
        }

    # 1. Adecuación de estilos de las prendas a la ocasión (mezcla promedio + peor pieza estructural)
    style_occ_score: float | None = None
    if all_tagged:
        occ_items: list[tuple[float, float, bool]] = []
        for g in all_tagged:
            scores = [matrix[s][occasion] for s in g["associatedStyles"] if s in matrix and occasion in matrix[s]]
            if not scores:
                continue
            g_score = 0.7 * max(scores) + 0.3 * (sum(scores) / len(scores))
            occ_items.append((g_score, _role_weight(g, role_weights), g.get("outfitRole") in structural_roles))
        if occ_items:
            style_occ_score = _blend_weighted_and_worst_structural(occ_items, worst_blend)

    # 2. Señales suaves de categoría / estructura (nunca eliminatorias)
    roles_present = {g.get("outfitRole") for g in garments}
    cats_present = {g.get("categoryCode") for g in garments if g.get("categoryCode")}
    weather = request.get("weather") or {}
    temp = weather.get("temperature")
    is_hot = weather.get("condition") == "hot" or (isinstance(temp, (int, float)) and temp >= 26)

    cat_signal: float | None = None
    if occasion == "sports":
        if "full_body" in roles_present:
            cat_signal = 0.25
        elif "outerwear" in roles_present and not is_hot:
            cat_signal = 0.65
    elif occasion == "formal_events":
        if "outerwear" in roles_present and not is_hot:
            cat_signal = 0.90
        elif "skirts_shorts" in cats_present:
            has_formal_style = any(
                s in {"elegant", "classic", "romantic"}
                for g in all_tagged
                for s in g["associatedStyles"]
            )
            cat_signal = 0.75 if has_formal_style else 0.40
    elif occasion == "work_study":
        if "outerwear" in roles_present and not is_hot:
            cat_signal = 0.88

    if style_occ_score is None and cat_signal is None:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Sin atributos suficientes de estilo o categoría diferenciadora para la ocasión."},
        }

    adj_w = cfg["categoryAdjustmentWeight"]
    if style_occ_score is not None and cat_signal is not None:
        raw_value = (1.0 - adj_w) * style_occ_score + adj_w * cat_signal
    elif style_occ_score is not None:
        raw_value = style_occ_score
    else:
        raw_value = cat_signal  # type: ignore[assignment]

    return {
        "evaluable": True,
        "value": round(clamp(raw_value, 0.0, 1.0), 4),
        "evidence": {
            "occasion": occasion,
            "taggedGarmentsCount": len(all_tagged),
            "subScores": {
                "styleOccasion": round(style_occ_score, 4) if style_occ_score is not None else None,
                "categorySignal": round(cat_signal, 4) if cat_signal is not None else None,
            },
        },
    }


def _resolve_weather_band(weather: dict[str, Any], cfg: dict[str, Any]) -> str | None:
    temp = weather.get("temperature")
    has_temp = isinstance(temp, (int, float)) and not isinstance(temp, bool)
    cond = weather.get("condition")
    has_cond = isinstance(cond, str) and len(cond.strip()) > 0
    if not has_temp and not has_cond:
        return None

    cond_norm = cond.strip().lower() if has_cond else None
    bands = cfg["temperatureBands"]

    if (has_temp and temp <= bands["coldMax"]) or cond_norm == "cold":
        return "cold"
    if (has_temp and temp >= bands["hotMin"]) or cond_norm == "hot":
        return "hot"
    if (has_temp and temp <= bands["coolMax"]) or cond_norm in {"rainy", "windy"}:
        return "cool_rain_wind"
    return "mild"


def extract_weather_dimension(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    config: dict[str, Any],
) -> dict[str, Any]:
    """Dimensión 4: Estimación heurística de adecuación climática (W).

    Nota (Islam et al., 2023): NO calcula confort termofisiológico real.
    Regla estricta: si request.weather está ausente/vacío, se omite completamente.
    """
    fe = config["featureExtraction"]
    role_weights = fe["roleVisualWeights"]
    structural_roles = set(fe.get("structuralRoles", ["upper_body", "lower_body", "full_body", "footwear", "outerwear"]))
    worst_blend = float(fe.get("worstStructuralBlend", 0.25))
    cfg = fe["weather"]

    weather = request.get("weather")
    if not isinstance(weather, dict):
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "No se proporcionó información meteorológica en la solicitud."},
        }

    band = _resolve_weather_band(weather, cfg)
    if band is None:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Sin temperatura ni condición climática declarada."},
        }

    season_aff = cfg["seasonAffinitiesByBand"][band]
    garments_with_seasons = [
        g for g in garments
        if isinstance(g.get("seasons"), list) and any(s in season_aff for s in g["seasons"])
    ]

    # 1. Compatibilidad de temporadas (sin penalizar prendas con seasons vacío)
    seasons_score: float | None = None
    if garments_with_seasons:
        season_items: list[tuple[float, float, bool]] = []
        for g in garments_with_seasons:
            affs = [season_aff[s] for s in g["seasons"] if s in season_aff]
            season_items.append((max(affs), _role_weight(g, role_weights), g.get("outfitRole") in structural_roles))
        if season_items:
            seasons_score = _blend_weighted_and_worst_structural(season_items, worst_blend)

    # 2. Adecuación de capas (outerwear / skirts_shorts)
    has_outerwear = any(g.get("outfitRole") == "outerwear" for g in garments)
    has_shorts_skirt = any(g.get("categoryCode") == "skirts_shorts" for g in garments)
    cond = (weather.get("condition") or "").strip().lower() if isinstance(weather.get("condition"), str) else ""

    if band == "cold":
        layers_score = 0.95 if has_outerwear else 0.30
        if has_shorts_skirt:
            layers_score = max(0.10, layers_score - 0.25)
    elif band == "hot":
        layers_score = 0.20 if has_outerwear else 0.95
    elif band == "cool_rain_wind":
        if cond in {"rainy", "windy"}:
            layers_score = 0.95 if has_outerwear else 0.40
        else:
            layers_score = 0.90 if has_outerwear else 0.68
    else:
        layers_score = 0.85 if not has_outerwear else 0.78

    # 3. Aislamiento léxico estimado por material (opcional, nunca penaliza prendas sin material)
    kw_cfg = cfg["materialInsulationKeywords"]
    mat_items: list[tuple[float, float, bool]] = []
    for g in garments:
        mat = _normalize_text(g.get("material"))
        if not mat:
            continue
        is_warm = any(k in mat for k in kw_cfg["warm"])
        is_light = any(k in mat for k in kw_cfg["light"])
        is_med = any(k in mat for k in kw_cfg["medium"])
        if not (is_warm or is_light or is_med):
            continue

        if band == "cold":
            mv = 0.95 if is_warm else (0.65 if is_med else 0.20)
        elif band == "hot":
            mv = 0.95 if is_light else (0.68 if is_med else 0.15)
        elif band == "cool_rain_wind":
            mv = 0.92 if (is_warm or is_med) else 0.45
        else:
            mv = 0.90 if (is_med or is_light) else 0.35
        mat_items.append((mv, _role_weight(g, role_weights), g.get("outfitRole") in structural_roles))

    material_score: float | None = (
        _blend_weighted_and_worst_structural(mat_items, worst_blend) if mat_items else None
    )

    if band == "mild" and seasons_score is None and material_score is None:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Clima templado sin etiquetas de temporada ni material para discriminar."},
        }

    sw = cfg["subWeights"]
    active_parts: list[tuple[float, float]] = [(sw["layers"], layers_score)]
    if seasons_score is not None:
        active_parts.append((sw["seasons"], seasons_score))
    if material_score is not None:
        active_parts.append((sw["materialInsulation"], material_score))

    total_w = sum(w for w, _ in active_parts)
    raw_value = sum(w * v for w, v in active_parts) / total_w

    return {
        "evaluable": True,
        "value": round(clamp(raw_value, 0.0, 1.0), 4),
        "evidence": {
            "weatherBand": band,
            "hasOuterwear": has_outerwear,
            "garmentsWithSeasons": len(garments_with_seasons),
            "subScores": {
                "seasons": round(seasons_score, 4) if seasons_score is not None else None,
                "layers": round(layers_score, 4),
                "materialInsulation": round(material_score, 4) if material_score is not None else None,
            },
        },
    }


def extract_preferences_dimension(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    profile: dict[str, Any] | None,
    config: dict[str, Any],
) -> dict[str, Any]:
    """Dimensión 5: Afinidad con preferencias personales declaradas (M2 + solicitud).

    Separada conceptualmente de la compatibilidad intrínseca (C, S, O, W).
    No utiliza preferencias inferidas ni historial de valoraciones (Etapa 9).
    """
    fe = config["featureExtraction"]
    role_weights = fe["roleVisualWeights"]
    style_affinity = fe["style"]["affinityMatrix"]
    cfg = fe["preferences"]

    prof = profile if isinstance(profile, dict) else {}
    declared = prof.get("declaredPreferences") if isinstance(prof.get("declaredPreferences"), dict) else {}
    req_prefs = request.get("additionalPreferences") if isinstance(request.get("additionalPreferences"), dict) else {}

    main_style = prof.get("mainStyle") if isinstance(prof.get("mainStyle"), str) and prof.get("mainStyle") in style_affinity else None
    secondary_styles = [s for s in (prof.get("secondaryStyles") or []) if s in style_affinity]
    preferred_colors = set(
        c.strip().lower()
        for c in (*(declared.get("preferredColors") or []), *(req_prefs.get("preferredColors") or []))
        if isinstance(c, str) and c.strip()
    )
    avoided_colors = set(
        c.strip().lower()
        for c in (declared.get("avoidedColors") or [])
        if isinstance(c, str) and c.strip()
    )
    avoided_styles = set(s for s in (declared.get("avoidedStyles") or []) if s in style_affinity)
    desired_feelings = [f for f in (declared.get("desiredFeelings") or []) if f in cfg["desiredFeelingsToStyles"]]
    comfort_level = declared.get("comfortLevel") if declared.get("comfortLevel") in {"high", "medium", "low"} else None

    garment_styles = [
        (g, [s for s in (g.get("associatedStyles") or []) if s in style_affinity])
        for g in garments
    ]
    tagged_garments = [(g, styles) for g, styles in garment_styles if styles]
    garment_main_colors = [
        g["mainColor"].strip().lower()
        for g in garments
        if isinstance(g.get("mainColor"), str) and g["mainColor"].strip()
    ]
    garment_all_colors = set(garment_main_colors) | {
        c.strip().lower()
        for g in garments
        for c in (g.get("secondaryColors") or [])
        if isinstance(c, str) and c.strip()
    }

    components: list[tuple[str, float, float]] = []

    if (main_style or secondary_styles or avoided_styles) and tagged_garments:
        profile_targets = ([main_style] if main_style else []) + secondary_styles
        w_sum = 0.0
        w_tot = 0.0
        for g, styles in tagged_garments:
            w = _role_weight(g, role_weights)
            if profile_targets:
                best = max(style_affinity[s][t] for s in styles for t in profile_targets)
            else:
                best = 0.75
            if any(s in avoided_styles for s in styles):
                best = max(0.05, best - 0.50)
            w_sum += w * best
            w_tot += w
        if w_tot > 0:
            components.append(("profileStyles", 0.40, clamp(w_sum / w_tot, 0.0, 1.0)))

    if (preferred_colors or avoided_colors) and garment_main_colors:
        fav_matches = sum(1 for c in garment_main_colors if c in preferred_colors)
        fav_ratio = fav_matches / len(garment_main_colors)
        avoid_matches = sum(1 for c in garment_main_colors if c in avoided_colors)
        avoid_ratio = avoid_matches / len(garment_main_colors)

        if preferred_colors and avoided_colors:
            color_pref_score = 0.55 + 0.45 * fav_ratio - 0.65 * avoid_ratio
        elif preferred_colors:
            sec_bonus = 0.10 if (garment_all_colors & preferred_colors) and fav_matches == 0 else 0.0
            color_pref_score = 0.48 + 0.52 * fav_ratio + sec_bonus
        else:
            color_pref_score = 0.90 - 0.80 * avoid_ratio

        components.append(("profileColors", 0.35, clamp(color_pref_score, 0.05, 1.0)))

    if desired_feelings and tagged_garments:
        feeling_targets = {
            st for f in desired_feelings for st in cfg["desiredFeelingsToStyles"][f] if st in style_affinity
        }
        if feeling_targets:
            vals = [max(style_affinity[s][t] for s in styles for t in feeling_targets) for _, styles in tagged_garments]
            components.append(("desiredFeelings", 0.15, sum(vals) / len(vals)))

    if comfort_level and tagged_garments:
        high_comfort_set = set(cfg["comfortHighStyles"])
        rigid_set = set(cfg["comfortRigidStyles"])
        if comfort_level == "high":
            comfort_vals = [
                0.92 if any(s in high_comfort_set for s in styles) else (0.40 if all(s in rigid_set for s in styles) else 0.68)
                for _, styles in tagged_garments
            ]
            components.append(("comfortLevel", 0.10, sum(comfort_vals) / len(comfort_vals)))
        elif comfort_level == "medium":
            components.append(("comfortLevel", 0.10, 0.78))
        else:
            components.append(("comfortLevel", 0.10, 0.80))

    if not components:
        return {
            "evaluable": False,
            "value": None,
            "evidence": {"reason": "Sin preferencias personales estructuradas comparables con el outfit."},
        }

    total_w = sum(w for _, w, _ in components)
    raw_value = sum(w * v for _, w, v in components) / total_w

    return {
        "evaluable": True,
        "value": round(clamp(raw_value, 0.0, 1.0), 4),
        "evidence": {
            "activeComponents": {name: round(val, 4) for name, _, val in components},
            "usedMainStyle": main_style,
            "usedPreferredColors": sorted(preferred_colors),
            "usedAvoidedColors": sorted(avoided_colors),
            "usedAvoidedStyles": sorted(avoided_styles),
        },
    }


def extract_all_dimensions(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    profile: dict[str, Any] | None,
    config: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    """Extrae las 5 dimensiones normalizadas junto con su evaluabilidad y evidencia."""
    return {
        "color": extract_color_dimension(garments, config),
        "style": extract_style_dimension(garments, request, config),
        "occasion": extract_occasion_dimension(garments, request, config),
        "weather": extract_weather_dimension(garments, request, config),
        "preferences": extract_preferences_dimension(garments, request, profile, config),
    }
