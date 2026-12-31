"""Exporta fixtures dorados de paridad Python -> Node.js para la configuración v1.1.

Lee exclusivamente backend/src/modules/intelligence/fuzzy/fuzzyConfig.v1.json y
python/experiments/scenarios_v1.json, más casos borde adicionales requeridos por
la Etapa 8B.3 (clima ausente, ocasión ausente, ninguna dimensión evaluable,
ambos esquemas de pesos y todos los agregadores soportados).

Uso: python python/experiments/export_parity_fixtures.py
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fuzzy_engine import (
    REPO_ROOT,
    SUPPORTED_AGGREGATORS,
    evaluate_from_crisp_inputs,
    evaluate_outfit,
    load_fuzzy_config,
)

EXPERIMENTS_DIR = Path(__file__).resolve().parent
SCENARIOS_PATH = EXPERIMENTS_DIR / "scenarios_v1.json"
OUTPUT_PATH = REPO_ROOT / "backend" / "tests" / "fixtures" / "fuzzy_parity_v1_1.json"


def _compact_result(res: dict[str, Any]) -> dict[str, Any]:
    return {
        "aggregationMethod": res["aggregationMethod"],
        "weightScheme": res["weightScheme"],
        "inputs": res["inputs"],
        "evaluatedDimensions": res["evaluatedDimensions"],
        "omittedDimensions": res["omittedDimensions"],
        "normalizedWeights": res["normalizedWeights"],
        "memberships": res["memberships"],
        "activatedRuleIds": [r["id"] for r in res["activatedRules"]],
        "activatedRules": res["activatedRules"],
        "maxMembership": res["aggregatedOutput"]["maxMembership"],
        "exceedsUnitInterval": res["aggregatedOutput"]["exceedsUnitInterval"],
        "centroid": res["centroid"],
        "compatibilityScore": res["compatibilityScore"],
        "dominantOutputLevel": res["dominantOutputLevel"],
    }


def main() -> None:
    config = load_fuzzy_config()
    with SCENARIOS_PATH.open("r", encoding="utf-8") as fh:
        scenarios_data = json.load(fh)

    outfit_cases: list[dict[str, Any]] = []

    # 1. Todos los escenarios de scenarios_v1.json (ESC-01..ESC-25)
    for sc in scenarios_data["scenarios"]:
        res_default = evaluate_outfit(sc["garments"], sc["request"], sc["profile"], config)
        res_alt = evaluate_outfit(
            sc["garments"],
            sc["request"],
            sc["profile"],
            config,
            weight_scheme="preliminary_8b1",
        )
        outfit_cases.append({
            "id": sc["id"],
            "category": sc["category"],
            "garments": sc["garments"],
            "request": sc["request"],
            "profile": sc["profile"],
            "expectedDefault": _compact_result(res_default),
            "expectedPreliminaryWeights": _compact_result(res_alt),
        })

    # 2. Casos borde adicionales de outfit (clima ausente con perfil, ocasión ausente, ninguna dimensión evaluable)
    extra_outfit_cases = [
        {
            "id": "EDGE-NO-WEATHER-WITH-PROFILE",
            "category": "Clima ausente con perfil declarado",
            "garments": [
                {"id": "1", "name": "Blusa blanca", "outfitRole": "upper_body", "categoryCode": "tops_blouses", "mainColor": "white", "secondaryColors": [], "seasons": ["all_season"], "associatedStyles": ["minimalist"]},
                {"id": "2", "name": "Pantalón negro", "outfitRole": "lower_body", "categoryCode": "pants_jeans", "mainColor": "black", "secondaryColors": [], "seasons": ["all_season"], "associatedStyles": ["minimalist"]},
                {"id": "3", "name": "Zapatillas blancas", "outfitRole": "footwear", "categoryCode": "footwear", "mainColor": "white", "secondaryColors": [], "seasons": ["all_season"], "associatedStyles": ["minimalist"]},
            ],
            "request": {"occasion": "work_study", "desiredStyle": "minimalist", "weather": {}},
            "profile": {"mainStyle": "minimalist", "secondaryStyles": ["classic"], "declaredPreferences": {"preferredColors": ["black", "white"], "desiredFeelings": ["classic_timeless"], "comfortLevel": "high"}},
        },
        {
            "id": "EDGE-NO-OCCASION",
            "category": "Ocasión ausente en solicitud",
            "garments": [
                {"id": "1", "name": "Blusa beige", "outfitRole": "upper_body", "categoryCode": "tops_blouses", "mainColor": "beige", "secondaryColors": [], "seasons": ["spring"], "associatedStyles": ["classic"]},
                {"id": "2", "name": "Pantalón marrón", "outfitRole": "lower_body", "categoryCode": "pants_jeans", "mainColor": "brown", "secondaryColors": [], "seasons": ["spring"], "associatedStyles": ["classic"]},
                {"id": "3", "name": "Mocasines beige", "outfitRole": "footwear", "categoryCode": "footwear", "mainColor": "beige", "secondaryColors": [], "seasons": ["all_season"], "associatedStyles": ["classic"]},
            ],
            "request": {"occasion": None, "desiredStyle": "classic", "weather": {"temperature": 21, "condition": "mild"}},
            "profile": {"mainStyle": "classic", "secondaryStyles": [], "declaredPreferences": {}},
        },
        {
            "id": "EDGE-NO-EVALUABLE-DIMENSIONS",
            "category": "Ninguna dimensión evaluable (respaldo honesto null)",
            "garments": [
                {"id": "1", "name": "Prenda sin color ni etiquetas", "outfitRole": "full_body", "categoryCode": "dresses_jumpsuits", "mainColor": "", "secondaryColors": [], "seasons": [], "associatedStyles": []},
            ],
            "request": {"occasion": "daily", "weather": {}},
            "profile": None,
        },
    ]

    for extra in extra_outfit_cases:
        res_default = evaluate_outfit(extra["garments"], extra["request"], extra["profile"], config)
        res_alt = evaluate_outfit(
            extra["garments"],
            extra["request"],
            extra["profile"],
            config,
            weight_scheme="preliminary_8b1",
        )
        outfit_cases.append({
            **extra,
            "expectedDefault": _compact_result(res_default),
            "expectedPreliminaryWeights": _compact_result(res_alt),
        })

    # 3. Casos directos de entradas crisp (incluyendo todos los agregadores y bordes numéricos)
    crisp_probes = [
        ("CRISP-ALL-HIGH", {"color": 0.92, "style": 0.94, "occasion": 0.93, "weather": 0.91, "preferences": 0.95}),
        ("CRISP-WEATHER-CONFLICT", {"color": 0.85, "style": 0.85, "occasion": 0.80, "weather": 0.15, "preferences": 0.80}),
        ("CRISP-OCCASION-CONFLICT", {"color": 0.92, "style": 0.92, "occasion": 0.12, "weather": 0.92, "preferences": 0.92}),
        ("CRISP-STYLE-CONFLICT", {"color": 0.92, "style": 0.12, "occasion": 0.92, "weather": 0.92, "preferences": 0.92}),
        ("CRISP-LOW-PREFS", {"color": 0.92, "style": 0.95, "occasion": 0.92, "weather": 0.91, "preferences": 0.12}),
        ("CRISP-ALL-MEDIUM", {"color": 0.50, "style": 0.50, "occasion": 0.50, "weather": 0.50, "preferences": 0.50}),
        ("CRISP-ALL-LOW", {"color": 0.12, "style": 0.12, "occasion": 0.12, "weather": 0.12, "preferences": 0.12}),
        ("CRISP-NO-WEATHER-NO-PREFS", {"color": 0.85, "style": 0.88, "occasion": 0.90, "weather": None, "preferences": None}),
        ("CRISP-ONLY-COLOR", {"color": 0.85, "style": None, "occasion": None, "weather": None, "preferences": None}),
        ("CRISP-NONE-EVALUABLE", {"color": None, "style": None, "occasion": None, "weather": None, "preferences": None}),
        ("CRISP-R4A-INTERACTION", {"color": 0.50, "style": 0.92, "occasion": 0.50, "weather": 0.80, "preferences": 0.92}),
        ("CRISP-R4B-INTERACTION", {"color": 0.50, "style": 0.50, "occasion": 0.50, "weather": 0.80, "preferences": 0.92}),
    ]

    crisp_cases: list[dict[str, Any]] = []
    for case_id, crisp_inputs in crisp_probes:
        by_aggregator = {
            method: _compact_result(
                evaluate_from_crisp_inputs(crisp_inputs, config, aggregation_method=method)
            )
            for method in SUPPORTED_AGGREGATORS
        }
        crisp_cases.append({
            "id": case_id,
            "crispInputs": crisp_inputs,
            "expectedByAggregator": by_aggregator,
        })

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generatedFromConfigId": config["configId"],
        "generatedFromSchemaVersion": config["schemaVersion"],
        "referenceRuntime": "python-v1.1",
        "maxAllowedScoreDelta": 0.01,
        "outfitCases": outfit_cases,
        "crispCases": crisp_cases,
        "pairwiseExpectations": scenarios_data["pairwiseExpectations"],
    }
    with OUTPUT_PATH.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)

    print(f"Exportados {len(outfit_cases)} casos de outfit y {len(crisp_cases)} casos crisp en {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
