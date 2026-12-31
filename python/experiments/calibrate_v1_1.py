"""Experimento comparativo para la calibración v1.1 (Etapa 8B.2.1).

Compara sistemáticamente:
1. Particiones de entrada:
   - P0: v1.0 actual (0/0/0.25/0.45, 0.25/0.50/0.75, 0.55/0.75/1/1)
   - P1: Ruspini estándar (0/0/0.25/0.50, 0.25/0.50/0.75, 0.50/0.75/1/1)
   - P2: Ruspini gradual (0/0/0.15/0.50, 0.15/0.50/0.90, 0.50/0.90/1/1)
2. Extractores con mezcla promedio/peor prenda estructural:
   - E0: promedio ponderado puro (beta = 0.00)
   - E1: 0.75 * promedio + 0.25 * min_estructural (beta = 0.25)
   - E2: 0.65 * promedio + 0.35 * min_estructural (beta = 0.35)
   - E3: media potencial p = -2 sobre piezas estructurales (suave sin mínimo duro)
3. Reglas v1.0 vs. v1.1 (R11 -> very_high, R12 preferencias bajas moderada,
   guarda extendida no_severe_conflict y salvaguardas calibradas sin doble conteo).

Uso: python python/experiments/calibrate_v1_1.py
"""

from __future__ import annotations

import copy
import json
import math
from pathlib import Path
from typing import Any

from fuzzy_engine import evaluate_from_crisp_inputs, load_fuzzy_config
from membership import clamp, evaluate_mf

EXPERIMENTS_DIR = Path(__file__).resolve().parent
SCENARIOS_PATH = EXPERIMENTS_DIR / "scenarios_v1.json"


PARTITIONS: dict[str, dict[str, dict[str, Any]]] = {
    "P0_v1.0_actual": {
        "low": {"type": "trapmf", "params": [0.0, 0.0, 0.25, 0.45]},
        "medium": {"type": "trimf", "params": [0.25, 0.5, 0.75]},
        "high": {"type": "trapmf", "params": [0.55, 0.75, 1.0, 1.0]},
    },
    "P1_ruspini_std": {
        "low": {"type": "trapmf", "params": [0.0, 0.0, 0.25, 0.5]},
        "medium": {"type": "trimf", "params": [0.25, 0.5, 0.75]},
        "high": {"type": "trapmf", "params": [0.5, 0.75, 1.0, 1.0]},
    },
    "P2_ruspini_gradual": {
        "low": {"type": "trapmf", "params": [0.0, 0.0, 0.15, 0.5]},
        "medium": {"type": "trimf", "params": [0.15, 0.5, 0.9]},
        "high": {"type": "trapmf", "params": [0.5, 0.9, 1.0, 1.0]},
    },
}


def analyze_partitions() -> None:
    print("=" * 90)
    print("A. COMPARACIÓN FORMAL DE PARTICIONES DE ENTRADA (P0 vs. P1 vs. P2)")
    print("=" * 90)
    for name, sets in PARTITIONS.items():
        sums = []
        maxes = []
        for i in range(1001):
            x = i / 1000.0
            vals = [evaluate_mf(x, mf, domain=(0.0, 1.0)) for mf in sets.values()]
            sums.append(sum(vals))
            maxes.append(max(vals))
        g_78 = {k: round(evaluate_mf(0.78, mf, domain=(0.0, 1.0)), 3) for k, mf in sets.items()}
        g_95 = {k: round(evaluate_mf(0.95, mf, domain=(0.0, 1.0)), 3) for k, mf in sets.items()}
        is_ruspini = all(abs(s - 1.0) < 1e-9 for s in sums)
        print(
            f"{name:<20} | Ruspini={str(is_ruspini):<5} | sum=[{min(sums):.4f}, {max(sums):.4f}] | "
            f"min(max_mu)={min(maxes):.4f}"
        )
        print(f"   x=0.78 -> {g_78} | x=0.95 -> {g_95}")


def blend_scores(
    weighted_items: list[tuple[float, float, bool]],
    mode: str,
) -> float:
    """Combina ítems (valor, peso, es_estructural) según el modo E0/E1/E2/E3."""
    if not weighted_items:
        return 0.0
    total_w = sum(w for _, w, _ in weighted_items)
    w_avg = sum(v * w for v, w, _ in weighted_items) / total_w

    structural_vals = [v for v, _, is_struct in weighted_items if is_struct]
    if not structural_vals:
        structural_vals = [v for v, _, _ in weighted_items]

    if mode == "E0_avg":
        return w_avg
    if mode == "E1_beta25":
        return 0.75 * w_avg + 0.25 * min(structural_vals)
    if mode == "E2_beta35":
        return 0.65 * w_avg + 0.35 * min(structural_vals)
    if mode == "E3_pmean_m2":
        # Media potencial p=-2 sobre estructurales (suave, enfatiza peores sin corte duro)
        eps = 0.05
        struct_items = [(max(v, eps), w) for v, w, is_s in weighted_items if is_s]
        if not struct_items:
            struct_items = [(max(v, eps), w) for v, w, _ in weighted_items]
        sw = sum(w for _, w in struct_items)
        pmean = (sum(w * (v ** -2) for v, w in struct_items) / sw) ** (-0.5)
        # Combinar suavemente con el promedio global (incluyendo accesorios con su peso bajo)
        return 0.50 * w_avg + 0.50 * pmean
    raise ValueError(mode)


def extract_with_mode(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    profile: dict[str, Any] | None,
    config: dict[str, Any],
    mode: str,
) -> dict[str, float | None]:
    """Extractor experimental parametrizado para comparar E0/E1/E2/E3 en C, S, O, W, P."""
    from feature_extractors import (
        _normalize_text,
        _resolve_weather_band,
        _role_weight,
        extract_preferences_dimension,
    )

    fe = config["featureExtraction"]
    rw = fe["roleVisualWeights"]
    core_struct = {"upper_body", "lower_body", "full_body", "footwear", "outerwear"}

    # --- C: Color ---
    c_cfg = fe["color"]
    valid_c = [g for g in garments if isinstance(g.get("mainColor"), str) and g["mainColor"].strip()]
    if len(valid_c) < 2:
        c_val = None
    else:
        neutrals = set(c_cfg["neutralColors"])
        wheel = c_cfg["chromaticWheelOrder"]
        w_idx = {c: i for i, c in enumerate(wheel)}
        w_len = len(wheel)
        l_map = {}
        for c in c_cfg["lightnessGroups"]["dark"]:
            l_map[c] = 0
        for c in c_cfg["lightnessGroups"]["mid"]:
            l_map[c] = 1
        for c in c_cfg["lightnessGroups"]["light"]:
            l_map[c] = 2

        main_colors = [g["mainColor"].strip().lower() for g in valid_c]
        all_sec = [
            c.strip().lower()
            for g in valid_c
            for c in (g.get("secondaryColors") or [])
            if isinstance(c, str) and c.strip()
        ]
        distinct_main = set(main_colors)
        chrom_main = [c for c in distinct_main if c not in neutrals]
        neutral_weight = sum(_role_weight(g, rw) for g in valid_c if g["mainColor"].strip().lower() in neutrals)
        total_visual_w = sum(_role_weight(g, rw) for g in valid_c)
        neutral_ratio = neutral_weight / total_visual_w if total_visual_w > 0 else 0.0
        # Ancla neutra real: neutros presentes con >= 35% del peso visual (evita que 1 pieza gris ancle 2 choques fuertes)
        has_strong_anchor = neutral_ratio >= 0.45
        has_any_anchor = neutral_ratio > 0.0

        n_chrom = len(chrom_main)
        if n_chrom == 0:
            pal = 0.94
        elif n_chrom == 1:
            pal = 0.92 if has_any_anchor else 0.86
        elif n_chrom == 2:
            pal = 0.82 if has_strong_anchor else (0.64 if has_any_anchor else 0.56)
        elif n_chrom == 3:
            pal = 0.44 if has_strong_anchor else (0.30 if has_any_anchor else 0.22)
        else:
            pal = 0.24 if has_any_anchor else 0.12

        pcfg = c_cfg["pairScores"]
        pair_items = []
        for i in range(len(valid_c)):
            for j in range(i + 1, len(valid_c)):
                g1, g2 = valid_c[i], valid_c[j]
                c1, c2 = g1["mainColor"].strip().lower(), g2["mainColor"].strip().lower()
                w = (_role_weight(g1, rw) + _role_weight(g2, rw)) / 2.0
                is_s = g1.get("outfitRole") in core_struct and g2.get("outfitRole") in core_struct
                if c1 == c2:
                    rel = pcfg["sameColor"]
                elif c1 in neutrals and c2 in neutrals:
                    rel = pcfg["neutralToNeutral"]
                elif c1 in neutrals or c2 in neutrals:
                    rel = pcfg["neutralToChromatic"]
                elif c1 in w_idx and c2 in w_idx:
                    d = min(abs(w_idx[c1] - w_idx[c2]), w_len - abs(w_idx[c1] - w_idx[c2]))
                    if d == 1:
                        rel = pcfg["analogousStep1"]
                    elif d == 2:
                        rel = pcfg["step2WithNeutralAnchor"] if has_strong_anchor else pcfg["step2WithoutAnchor"]
                    else:
                        rel = (
                            pcfg["complementaryStep3WithNeutralAnchor"]
                            if has_strong_anchor
                            else pcfg["complementaryStep3WithoutAnchor"]
                        )
                else:
                    rel = 0.60
                pair_items.append((rel, w, is_s))

        pair_score = blend_scores(pair_items, mode)

        levels = [l_map.get(c, 1) for c in main_colors]
        spread = max(levels) - min(levels)
        if len(distinct_main) == 1:
            contrast = 0.85
        elif spread == 2:
            contrast = 0.90 if has_any_anchor else 0.68
        elif spread == 1:
            contrast = 0.82
        else:
            contrast = 0.65 if n_chrom <= 1 else 0.45

        counts: dict[str, int] = {}
        for c in main_colors:
            counts[c] = counts.get(c, 0) + 1
        repeated = [c for c, cnt in counts.items() if cnt >= 2]
        sec_links = sum(1 for c in all_sec if c in distinct_main)
        unlinked_chrom_sec = len({c for c in all_sec if c not in distinct_main and c not in neutrals})
        accent = clamp(0.72 + (0.16 if repeated else 0.0) + (0.10 if sec_links > 0 else 0.0) - 0.16 * unlinked_chrom_sec, 0.10, 1.0)

        sw = c_cfg["subWeights"]
        c_val = round(clamp(sw["paletteStructure"] * pal + sw["pairRelations"] * pair_score + sw["lightnessContrast"] * contrast + sw["accentCohesion"] * accent, 0.0, 1.0), 4)

    # --- S: Style ---
    s_cfg = fe["style"]
    aff = s_cfg["affinityMatrix"]
    desired = request.get("desiredStyle")
    desired = desired.strip().lower() if isinstance(desired, str) and desired.strip() else None
    tagged = [g for g in garments if isinstance(g.get("associatedStyles"), list) and len(g["associatedStyles"]) > 0]
    can_int = len(tagged) >= 2
    can_des = desired is not None and desired in aff and len(tagged) >= 1
    if not can_int and not can_des:
        s_val = None
    else:
        int_score = None
        if can_int:
            p_items = []
            for i in range(len(tagged)):
                for j in range(i + 1, len(tagged)):
                    g1, g2 = tagged[i], tagged[j]
                    s1 = [s for s in g1["associatedStyles"] if s in aff]
                    s2 = [s for s in g2["associatedStyles"] if s in aff]
                    if not s1 or not s2:
                        continue
                    best_p = max(aff[a][b] for a in s1 for b in s2)
                    w = (_role_weight(g1, rw) + _role_weight(g2, rw)) / 2.0
                    is_s = g1.get("outfitRole") in core_struct and g2.get("outfitRole") in core_struct
                    p_items.append((best_p, w, is_s))
            if p_items:
                int_score = blend_scores(p_items, mode)

        des_score = None
        if can_des:
            d_items = []
            for g in tagged:
                vs = [s for s in g["associatedStyles"] if s in aff]
                if not vs:
                    continue
                best = max(aff[s][desired] for s in vs)
                d_items.append((best, _role_weight(g, rw), g.get("outfitRole") in core_struct))
            if d_items:
                des_score = blend_scores(d_items, mode)

        solid_kw = set(s_cfg["solidPatternKeywords"])
        pats = [_normalize_text(g.get("pattern")) for g in garments if isinstance(g.get("pattern"), str) and g["pattern"].strip()]
        mats = [_normalize_text(g.get("material")) for g in garments if isinstance(g.get("material"), str) and g["material"].strip()]
        tex_score = None
        if len(pats) >= 2 or len(mats) >= 2:
            ts = 0.88
            bold = set(p for p in pats if p not in solid_kw)
            if len(bold) == 2:
                ts -= 0.30
            elif len(bold) >= 3:
                ts -= 0.65
            if any(any(k in m for k in s_cfg["sportyMaterials"]) for m in mats) and any(
                any(k in m for k in s_cfg["formalMaterials"]) for m in mats
            ):
                ts -= 0.50
            tex_score = clamp(ts, 0.10, 1.0)

        sw_s = s_cfg["subWeights"]["withDesiredStyle"] if des_score is not None else s_cfg["subWeights"]["withoutDesiredStyle"]
        parts = []
        if int_score is not None:
            parts.append((sw_s["internal"], int_score))
        if des_score is not None:
            parts.append((sw_s["desired"], des_score))
        if tex_score is not None:
            parts.append((sw_s["texturePattern"], tex_score))
        s_val = round(clamp(sum(w * v for w, v in parts) / sum(w for w, _ in parts), 0.0, 1.0), 4) if parts else None

    # --- O: Occasion ---
    o_cfg = fe["occasion"]
    mat_o = o_cfg["styleOccasionMatrix"]
    occ = request.get("occasion", "").strip().lower() if isinstance(request.get("occasion"), str) else ""
    core_roles = {"upper_body", "lower_body", "full_body", "footwear"}
    tagged_core = [g for g in garments if g.get("outfitRole") in core_roles and any(s in mat_o for s in (g.get("associatedStyles") or []))]
    all_t = [g for g in garments if any(s in mat_o for s in (g.get("associatedStyles") or []))]
    if not occ or (len(tagged_core) == 0 and occ in set(o_cfg["broadOccasions"])):
        o_val = None
    else:
        o_items = []
        for g in all_t:
            sc = [mat_o[s][occ] for s in g["associatedStyles"] if s in mat_o and occ in mat_o[s]]
            if not sc:
                continue
            gv = 0.7 * max(sc) + 0.3 * (sum(sc) / len(sc))
            o_items.append((gv, _role_weight(g, rw), g.get("outfitRole") in core_struct))
        o_style = blend_scores(o_items, mode) if o_items else None
        roles_p = {g.get("outfitRole") for g in garments}
        cats_p = {g.get("categoryCode") for g in garments if g.get("categoryCode")}
        weather = request.get("weather") or {}
        temp = weather.get("temperature")
        is_hot = weather.get("condition") == "hot" or (isinstance(temp, (int, float)) and temp >= 26)
        cat_sig = None
        if occ == "sports" and "full_body" in roles_p:
            cat_sig = 0.25
        elif occ == "formal_events" and "outerwear" in roles_p and not is_hot:
            cat_sig = 0.90
        elif occ == "work_study" and "outerwear" in roles_p and not is_hot:
            cat_sig = 0.88
        if o_style is None and cat_sig is None:
            o_val = None
        elif o_style is not None and cat_sig is not None:
            aw = o_cfg["categoryAdjustmentWeight"]
            o_val = round(clamp((1 - aw) * o_style + aw * cat_sig, 0.0, 1.0), 4)
        else:
            o_val = round(clamp(o_style if o_style is not None else cat_sig, 0.0, 1.0), 4)  # type: ignore[arg-type]

    # --- W: Weather ---
    w_cfg = fe["weather"]
    weather = request.get("weather")
    band = _resolve_weather_band(weather, w_cfg) if isinstance(weather, dict) else None
    if band is None:
        w_val = None
    else:
        s_aff = w_cfg["seasonAffinitiesByBand"][band]
        w_items = []
        for g in garments:
            affs = [s_aff[s] for s in (g.get("seasons") or []) if s in s_aff]
            if not affs:
                continue
            w_items.append((max(affs), _role_weight(g, rw), g.get("outfitRole") in core_struct))
        seas_s = blend_scores(w_items, mode) if w_items else None

        has_ow = any(g.get("outfitRole") == "outerwear" for g in garments)
        has_ss = any(g.get("categoryCode") == "skirts_shorts" for g in garments)
        cond = (weather.get("condition") or "").strip().lower() if isinstance(weather.get("condition"), str) else ""
        if band == "cold":
            lay_s = (0.95 if has_ow else 0.30) - (0.25 if has_ss else 0.0)
            lay_s = max(0.10, lay_s)
        elif band == "hot":
            lay_s = 0.20 if has_ow else 0.95
        elif band == "cool_rain_wind":
            lay_s = (0.95 if has_ow else 0.40) if cond in {"rainy", "windy"} else (0.90 if has_ow else 0.68)
        else:
            lay_s = 0.85 if not has_ow else 0.78

        kw = w_cfg["materialInsulationKeywords"]
        m_items = []
        for g in garments:
            m = _normalize_text(g.get("material"))
            if not m:
                continue
            iw = any(k in m for k in kw["warm"])
            il = any(k in m for k in kw["light"])
            im = any(k in m for k in kw["medium"])
            if not (iw or il or im):
                continue
            if band == "cold":
                mv = 0.95 if iw else (0.65 if im else 0.20)
            elif band == "hot":
                mv = 0.95 if il else (0.68 if im else 0.15)
            elif band == "cool_rain_wind":
                mv = 0.92 if (iw or im) else 0.45
            else:
                mv = 0.90 if (im or il) else 0.35
            m_items.append((mv, _role_weight(g, rw), g.get("outfitRole") in core_struct))
        mat_s = blend_scores(m_items, mode) if m_items else None

        if band == "mild" and seas_s is None and mat_s is None:
            w_val = None
        else:
            sw_w = w_cfg["subWeights"]
            parts_w = [(sw_w["layers"], lay_s)]
            if seas_s is not None:
                parts_w.append((sw_w["seasons"], seas_s))
            if mat_s is not None:
                parts_w.append((sw_w["materialInsulation"], mat_s))
            w_val = round(clamp(sum(w * v for w, v in parts_w) / sum(w for w, _ in parts_w), 0.0, 1.0), 4)

    # --- P: Preferences ---
    p_info = extract_preferences_dimension(garments, request, profile, config)
    p_val = p_info["value"] if p_info["evaluable"] else None

    return {"color": c_val, "style": s_val, "occasion": o_val, "weather": w_val, "preferences": p_val}


def make_v1_1_candidate_config(base_config: dict[str, Any], partition_key: str) -> dict[str, Any]:
    cfg = copy.deepcopy(base_config)
    for dim in cfg["dimensions"]:
        for set_name, mf in PARTITIONS[partition_key].items():
            cfg["linguisticVariables"]["inputs"][dim]["sets"][set_name]["type"] = mf["type"]
            cfg["linguisticVariables"]["inputs"][dim]["sets"][set_name]["params"] = list(mf["params"])

    # Reglas v1.1 propuestas (guarda unificada + R11 -> very_high + R12 prefs bajas moderada + salvaguardas sin doble conteo excesivo)
    guard_node = {
        "type": "and",
        "operands": [
            {"type": "guard_no_weather_conflict"},
            {"type": "not", "operand": {"type": "term", "dimension": "occasion", "set": "low"}},
            {"type": "not", "operand": {"type": "term", "dimension": "style", "set": "low"}},
        ],
    }
    # Nota: el evaluador de prueba soporta guard_no_severe_conflict en el motor definitivo;
    # aquí lo simulamos directamente sobre las dimensiones evaluables.
    cfg["rules"]["layerB"] = [
        {
            "id": "R1",
            "kind": "synergy",
            "requiredDimensions": ["color", "style"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "color", "set": "high"},
                    {"type": "term", "dimension": "style", "set": "high"},
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "very_high",
            "weight": 0.30,
        },
        {
            "id": "R2",
            "kind": "safeguard",
            "requiredDimensions": ["weather"],
            "antecedent": {"type": "term", "dimension": "weather", "set": "low"},
            "consequent": "very_low",
            "weight": 0.85,
        },
        {
            "id": "R3",
            "kind": "synergy",
            "requiredDimensions": ["occasion", "style"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "occasion", "set": "high"},
                    {"type": "term", "dimension": "style", "set": "high"},
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "very_high",
            "weight": 0.30,
        },
        {
            "id": "R4a",
            "kind": "interaction",
            "requiredDimensions": ["preferences", "color", "style", "occasion"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "preferences", "set": "high"},
                    {"type": "term", "dimension": "color", "set": "medium"},
                    {
                        "type": "or",
                        "operands": [
                            {"type": "term", "dimension": "style", "set": "high"},
                            {"type": "term", "dimension": "occasion", "set": "high"},
                        ],
                    },
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "high",
            "weight": 0.25,
        },
        {
            "id": "R4b",
            "kind": "interaction",
            "requiredDimensions": ["preferences", "color", "style", "occasion"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "preferences", "set": "high"},
                    {"type": "term", "dimension": "color", "set": "medium"},
                    {"type": "term", "dimension": "style", "set": "medium"},
                    {"type": "term", "dimension": "occasion", "set": "medium"},
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "medium",
            "weight": 0.20,
        },
        {
            "id": "R5",
            "kind": "safeguard",
            "requiredDimensions": ["style", "occasion"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "style", "set": "low"},
                    {"type": "term", "dimension": "occasion", "set": "low"},
                ],
            },
            "consequent": "very_low",
            "weight": 0.55,
        },
        {
            "id": "R6",
            "kind": "synergy",
            "requiredDimensions": ["color", "occasion", "weather"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "color", "set": "high"},
                    {"type": "term", "dimension": "occasion", "set": "high"},
                    {"type": "term", "dimension": "weather", "set": "high"},
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "very_high",
            "weight": 0.25,
        },
        {
            "id": "R7",
            "kind": "safeguard",
            "requiredDimensions": ["color", "style"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "color", "set": "low"},
                    {"type": "term", "dimension": "style", "set": "low"},
                ],
            },
            "consequent": "very_low",
            "weight": 0.50,
        },
        {
            "id": "R8",
            "kind": "safeguard",
            "requiredDimensions": ["occasion", "weather"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "occasion", "set": "low"},
                    {"type": "term", "dimension": "weather", "set": "low"},
                ],
            },
            "consequent": "very_low",
            "weight": 0.40,
        },
        {
            "id": "R9",
            "kind": "safeguard",
            "requiredDimensions": ["occasion"],
            "antecedent": {"type": "term", "dimension": "occasion", "set": "low"},
            "consequent": "very_low",
            "weight": 0.60,
        },
        {
            "id": "R10",
            "kind": "attenuation",
            "requiredDimensions": ["style"],
            "antecedent": {"type": "term", "dimension": "style", "set": "low"},
            "consequent": "low",
            "weight": 0.55,
        },
        {
            "id": "R11",
            "kind": "synergy",
            "requiredDimensions": ["color", "preferences"],
            "antecedent": {
                "type": "and",
                "operands": [
                    {"type": "term", "dimension": "color", "set": "high"},
                    {"type": "term", "dimension": "preferences", "set": "high"},
                    {"type": "guard_no_severe_conflict"},
                ],
            },
            "consequent": "very_high",
            "weight": 0.20,
        },
        {
            "id": "R12",
            "kind": "attenuation",
            "requiredDimensions": ["preferences"],
            "antecedent": {"type": "term", "dimension": "preferences", "set": "low"},
            "consequent": "low",
            "weight": 0.30,
        },
    ]
    _ = guard_node
    return cfg


def eval_with_guard(inputs: dict[str, float | None], cfg: dict[str, Any]) -> dict[str, Any]:
    """Evalúa temporalmente guard_no_severe_conflict antes de actualizar fuzzy_engine.py."""
    import fuzzy_engine as fe_mod

    orig_eval = fe_mod._eval_antecedent

    def patched_eval(node: dict[str, Any], memberships: dict[str, dict[str, float]], evaluated_set: set[str]) -> float:
        if node["type"] == "guard_no_severe_conflict":
            guards = [1.0 - memberships[d]["low"] for d in ("weather", "occasion", "style") if d in evaluated_set]
            return min(guards) if guards else 1.0
        return orig_eval(node, memberships, evaluated_set)

    fe_mod._eval_antecedent = patched_eval
    try:
        return evaluate_from_crisp_inputs(inputs, cfg, aggregation_method="algebraic_sum")
    finally:
        fe_mod._eval_antecedent = orig_eval


def main() -> None:
    analyze_partitions()
    base_cfg = load_fuzzy_config()
    with SCENARIOS_PATH.open("r", encoding="utf-8") as fh:
        scenarios = json.load(fh)

    focus_ids = [
        "ESC-01", "ESC-02", "ESC-03", "ESC-05", "ESC-08", "ESC-09", "ESC-10",
        "ESC-13", "ESC-14", "ESC-15", "ESC-17A", "ESC-17B", "ESC-18A", "ESC-18B",
        "ESC-18C", "ESC-18D", "ESC-19A", "ESC-19B", "ESC-20A", "ESC-20B", "ESC-21", "ESC-22",
    ]
    sc_by_id = {s["id"]: s for s in scenarios["scenarios"]}

    print("\n" + "=" * 90)
    print("B. COMPARACIÓN DE EXTRACTORES (E0 avg vs. E1 beta=0.25 vs. E2 beta=0.35 vs. E3 p-mean=-2)")
    print("   Usando P2_ruspini_gradual + Reglas v1.1 candidatas + algebraic_sum")
    print("=" * 90)
    cfg_p2 = make_v1_1_candidate_config(base_cfg, "P2_ruspini_gradual")
    modes = ["E0_avg", "E1_beta25", "E2_beta35", "E3_pmean_m2"]
    print(f"{'ID':<8} | {'E0_avg':>8} | {'E1_b25':>8} | {'E2_b35':>8} | {'E3_pm2':>8} | Expectativa")
    print("-" * 88)
    scores_by_mode: dict[str, dict[str, float]] = {m: {} for m in modes}
    for sid in focus_ids:
        sc = sc_by_id[sid]
        row = []
        for m in modes:
            inp = extract_with_mode(sc["garments"], sc["request"], sc["profile"], cfg_p2, m)
            res = eval_with_guard(inp, cfg_p2)
            s = res["compatibilityScore"]
            scores_by_mode[m][sid] = s
            row.append(f"{s:8.2f}")
        print(f"{sid:<8} | {' | '.join(row)} | {sc['qualitativeExpectation']}")

    print("\nPares clave por modo extractor (P2 + Reglas v1.1):")
    for m in modes:
        sm = scores_by_mode[m]
        print(
            f"  {m:<12}: ESC-13-14={sm['ESC-13']-sm['ESC-14']:+6.2f} | "
            f"ESC-20A-20B={sm['ESC-20A']-sm['ESC-20B']:+6.2f} | "
            f"ESC-17A-17B={sm['ESC-17A']-sm['ESC-17B']:+6.2f} | "
            f"ESC-19A-19B={sm['ESC-19A']-sm['ESC-19B']:+6.2f} | "
            f"ESC-05={sm['ESC-05']:5.2f} | ESC-08={sm['ESC-08']:5.2f} | ESC-22={sm['ESC-22']:5.2f}"
        )

    print("\n" + "=" * 90)
    print("C. COMPARACIÓN DE PARTICIONES (P0 vs. P1 vs. P2) CON EXTRACTOR E1 (beta=0.25) + REGLAS v1.1")
    print("=" * 90)
    print(f"{'ID':<8} | {'P0_v1.0':>8} | {'P1_rusp':>8} | {'P2_grad':>8}")
    print("-" * 44)
    for sid in ["ESC-01", "ESC-02", "ESC-05", "ESC-08", "ESC-10", "ESC-13", "ESC-14", "ESC-20A", "ESC-20B", "ESC-22"]:
        sc = sc_by_id[sid]
        vals = []
        for pk in PARTITIONS:
            cfg_p = make_v1_1_candidate_config(base_cfg, pk)
            inp = extract_with_mode(sc["garments"], sc["request"], sc["profile"], cfg_p, "E1_beta25")
            vals.append(f"{eval_with_guard(inp, cfg_p)['compatibilityScore']:8.2f}")
        print(f"{sid:<8} | {' | '.join(vals)}")


if __name__ == "__main__":
    main()
