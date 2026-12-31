"""Script de experimentación, calibración y auditoría matemática — Etapa 8B.2.

Ejecuta:
1. Visualización ASCII de las funciones de pertenencia de entrada y salida.
2. Reproducción y auditoría matemática de los 3 ejemplos numéricos de 8B.1
   (83.06, 40.34, 82.50) comparando integral continua vs. centroide discreto y
   los distintos métodos de agregación.
3. Comparación sistemática de los tres métodos de agregación obligatorios:
   max, bounded_sum y algebraic_sum.
4. Comparación de ambos esquemas de pesos (20/25/20/20/15 vs. 20/25/20/25/10).
5. Análisis de sensibilidad de entradas y pesos de salvaguarda.
6. Evaluación completa y trazable de los 22 escenarios de referencia (scenarios_v1.json).

Uso: python python/experiments/run_experiments.py
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fuzzy_engine import (
    SUPPORTED_AGGREGATORS,
    evaluate_from_crisp_inputs,
    evaluate_outfit,
    load_fuzzy_config,
)
from membership import render_ascii_membership_curves

EXPERIMENTS_DIR = Path(__file__).resolve().parent
SCENARIOS_PATH = EXPERIMENTS_DIR / "scenarios_v1.json"


def load_scenarios() -> dict[str, Any]:
    with SCENARIOS_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def run_examples_8b1_audit(config: dict[str, Any]) -> None:
    print("=" * 88)
    print("1. REFERENCIAS HISTÓRICAS v1.0 (8B.1) EVALUADAS CON LA CONFIGURACIÓN ACTUAL v1.1")
    print("   (Los valores 83.06 / 40.34 / 82.50 corresponden a v1.0 continua y NO se fuerzan)")
    print("=" * 88)

    examples = [
        (
            "Ejemplo 1 (Alta coherencia, 5 dim.)",
            83.06,
            {"color": 0.85, "style": 0.88, "occasion": 0.90, "weather": 0.82, "preferences": 0.80},
        ),
        (
            "Ejemplo 2 (Conflicto climático severo)",
            40.34,
            {"color": 0.85, "style": 0.85, "occasion": 0.80, "weather": 0.15, "preferences": 0.80},
        ),
        (
            "Ejemplo 3 (Sin clima ni cuestionario)",
            82.50,
            {"color": 0.85, "style": 0.88, "occasion": 0.90, "weather": None, "preferences": None},
        ),
    ]

    methods = ("unbounded_sum", *SUPPORTED_AGGREGATORS)
    header = (
        f"{'Ejemplo':<40} | {'8B.1 ref':>8} | {'unb_sum':>8} | "
        f"{'max':>8} | {'bnd_sum':>8} | {'alg_sum':>8} | {'max_mu(unb)':>11}"
    )
    print(header)
    print("-" * len(header))

    for label, ref_val, inputs in examples:
        res_by_method = {
            m: evaluate_from_crisp_inputs(inputs, config, aggregation_method=m, weight_scheme="recommended_v1")
            for m in methods
        }
        print(
            f"{label:<40} | {ref_val:8.2f} | "
            f"{res_by_method['unbounded_sum']['compatibilityScore']:8.2f} | "
            f"{res_by_method['max']['compatibilityScore']:8.2f} | "
            f"{res_by_method['bounded_sum']['compatibilityScore']:8.2f} | "
            f"{res_by_method['algebraic_sum']['compatibilityScore']:8.2f} | "
            f"{res_by_method['unbounded_sum']['aggregatedOutput']['maxMembership']:11.4f}"
        )


def run_aggregator_comparison(config: dict[str, Any], scenarios_data: dict[str, Any]) -> None:
    print("\n" + "=" * 88)
    print("2. COMPARACIÓN DE MÉTODOS DE AGREGACIÓN (max vs. bounded_sum vs. algebraic_sum)")
    print("=" * 88)

    # Casos diagnósticos controlados (inputs crisp) para medir saturación, salvaguarda,
    # ocultamiento y sensibilidad local.
    probes = [
        ("Todo Alto (0.85..0.90)", {"color": 0.85, "style": 0.88, "occasion": 0.90, "weather": 0.82, "preferences": 0.80}),
        ("4 Altos + Clima Bajo (0.15)", {"color": 0.85, "style": 0.85, "occasion": 0.80, "weather": 0.15, "preferences": 0.80}),
        ("3 Altos + Estilo&Ocasión Bajos", {"color": 0.85, "style": 0.15, "occasion": 0.15, "weather": 0.85, "preferences": 0.85}),
        ("Todo Medio (0.50)", {"color": 0.50, "style": 0.50, "occasion": 0.50, "weather": 0.50, "preferences": 0.50}),
        ("Todo Bajo (0.15)", {"color": 0.15, "style": 0.15, "occasion": 0.15, "weather": 0.15, "preferences": 0.15}),
        ("Gradiente Color=0.60 (resto 0.80)", {"color": 0.60, "style": 0.80, "occasion": 0.80, "weather": 0.80, "preferences": 0.80}),
        ("Gradiente Color=0.65 (resto 0.80)", {"color": 0.65, "style": 0.80, "occasion": 0.80, "weather": 0.80, "preferences": 0.80}),
        ("Gradiente Color=0.70 (resto 0.80)", {"color": 0.70, "style": 0.80, "occasion": 0.80, "weather": 0.80, "preferences": 0.80}),
        ("Sin W ni P (C=S=O=0.85)", {"color": 0.85, "style": 0.85, "occasion": 0.85, "weather": None, "preferences": None}),
        ("Solo C=0.85 (resto omitido)", {"color": 0.85, "style": None, "occasion": None, "weather": None, "preferences": None}),
    ]

    header = f"{'Caso diagnóstico':<36} | {'max':>8} | {'bnd_sum':>8} | {'alg_sum':>8} | {'sat_bnd':>7} | {'max_mu_alg':>10}"
    print(header)
    print("-" * len(header))

    for name, inputs in probes:
        r_max = evaluate_from_crisp_inputs(inputs, config, aggregation_method="max")
        r_bnd = evaluate_from_crisp_inputs(inputs, config, aggregation_method="bounded_sum")
        r_alg = evaluate_from_crisp_inputs(inputs, config, aggregation_method="algebraic_sum")
        sat_pts = sum(1 for v in r_bnd["aggregatedOutput"]["gridValues"] if v >= 0.999999)
        print(
            f"{name:<36} | {r_max['compatibilityScore']:8.2f} | "
            f"{r_bnd['compatibilityScore']:8.2f} | "
            f"{r_alg['compatibilityScore']:8.2f} | {sat_pts:7d} | "
            f"{r_alg['aggregatedOutput']['maxMembership']:10.4f}"
        )

    # Verificar cumplimiento de pares esperados en cada agregador
    total_pairs = len(scenarios_data["pairwiseExpectations"])
    print(f"\nCumplimiento de relaciones de orden en escenarios ({total_pairs} pares):")
    for method in SUPPORTED_AGGREGATORS:
        scores = {}
        for sc in scenarios_data["scenarios"]:
            res = evaluate_outfit(sc["garments"], sc["request"], sc["profile"], config, aggregation_method=method)
            scores[sc["id"]] = res["compatibilityScore"]
        passed = 0
        diffs = []
        for pair in scenarios_data["pairwiseExpectations"]:
            hi = scores[pair["higher"]]
            lo = scores[pair["lower"]]
            ok = hi is not None and lo is not None and hi > lo
            if ok:
                passed += 1
            diffs.append(round((hi or 0.0) - (lo or 0.0), 2))
        print(
            f"  - {method:<14}: {passed}/{len(scenarios_data['pairwiseExpectations'])} pares cumplidos | "
            f"brechas (hi-lo): {diffs}"
        )


def run_weight_scheme_comparison(config: dict[str, Any], scenarios_data: dict[str, Any]) -> None:
    print("\n" + "=" * 88)
    print("3. COMPARACIÓN DE ESQUEMAS DE PESOS (20/25/20/20/15 vs. 20/25/20/25/10)")
    print("=" * 88)

    header = f"{'ID':<8} | {'Dim. eval':<16} | {'Rec(20/25/20/20/15)':>19} | {'Alt(20/25/20/25/10)':>19} | {'Delta':>7} | {'Expectativa cualitativa'}"
    print(header)
    print("-" * len(header))

    scores_rec: dict[str, float | None] = {}
    scores_alt: dict[str, float | None] = {}

    for sc in scenarios_data["scenarios"]:
        r_rec = evaluate_outfit(sc["garments"], sc["request"], sc["profile"], config, weight_scheme="recommended_v1")
        r_alt = evaluate_outfit(sc["garments"], sc["request"], sc["profile"], config, weight_scheme="preliminary_8b1")
        s_rec = r_rec["compatibilityScore"]
        s_alt = r_alt["compatibilityScore"]
        scores_rec[sc["id"]] = s_rec
        scores_alt[sc["id"]] = s_alt
        delta = (s_rec - s_alt) if (s_rec is not None and s_alt is not None) else 0.0
        dims_str = ",".join(d[0].upper() for d in r_rec["evaluatedDimensions"])
        print(
            f"{sc['id']:<8} | {dims_str:<16} | {s_rec:19.2f} | {s_alt:19.2f} | {delta:+7.2f} | {sc['qualitativeExpectation']}"
        )

    diff_pref_rec = (scores_rec["ESC-13"] or 0.0) - (scores_rec["ESC-14"] or 0.0)
    diff_pref_alt = (scores_alt["ESC-13"] or 0.0) - (scores_alt["ESC-14"] or 0.0)
    print(
        f"\nDiferenciación entre Usuaria A y Usuaria B (ESC-13 - ESC-14): "
        f"Recomendado = {diff_pref_rec:+.2f} pts | Alternativo = {diff_pref_alt:+.2f} pts"
    )
    print(
        f"Penalización climática (ESC-09 - ESC-10): "
        f"Recomendado = {(scores_rec['ESC-09'] or 0) - (scores_rec['ESC-10'] or 0):+.2f} pts | "
        f"Alternativo = {(scores_alt['ESC-09'] or 0) - (scores_alt['ESC-10'] or 0):+.2f} pts"
    )


def run_sensitivity_analysis(config: dict[str, Any]) -> None:
    print("\n" + "=" * 88)
    print("4. ANÁLISIS DE SENSIBILIDAD (±0.10 EN CADA DIMENSIÓN Y PESO DE SALVAGUARDA R2)")
    print("=" * 88)

    base = {"color": 0.65, "style": 0.65, "occasion": 0.65, "weather": 0.65, "preferences": 0.65}
    base_score = evaluate_from_crisp_inputs(base, config)["compatibilityScore"]
    print(f"Punto base (todas las dimensiones = 0.65): {base_score:.2f}")

    for dim in config["dimensions"]:
        low_in = {**base, dim: 0.55}
        high_in = {**base, dim: 0.75}
        s_lo = evaluate_from_crisp_inputs(low_in, config)["compatibilityScore"]
        s_hi = evaluate_from_crisp_inputs(high_in, config)["compatibilityScore"]
        print(f"  - Perturbación {dim:<12}: 0.55 -> {s_lo:6.2f} | 0.75 -> {s_hi:6.2f} | delta = {s_hi - s_lo:+6.2f}")

    print("\nSensibilidad de peso de salvaguarda R2 (en Ejemplo 2: 4 altos + clima 0.15):")
    ex2 = {"color": 0.85, "style": 0.85, "occasion": 0.80, "weather": 0.15, "preferences": 0.80}
    for w_r2 in (0.50, 0.70, 0.90, 1.00):
        res = evaluate_from_crisp_inputs(ex2, config, rule_weight_overrides={"R2": w_r2})
        print(f"  - R2 weight = {w_r2:.2f} -> score = {res['compatibilityScore']:.2f} ({res['dominantOutputLevel']})")


def build_detailed_scenario_report(
    scenario: dict[str, Any],
    config: dict[str, Any],
    *,
    aggregation_method: str | None = None,
    weight_scheme: str | None = None,
) -> dict[str, Any]:
    """Construye el informe trazable completo (Sección 6 de Etapa 8B.2) para un escenario."""
    result = evaluate_outfit(
        scenario["garments"],
        scenario["request"],
        scenario["profile"],
        config,
        aggregation_method=aggregation_method,
        weight_scheme=weight_scheme,
    )
    dims_match = set(result["evaluatedDimensions"]) == set(scenario["expectedEvaluableDimensions"])
    score = result["compatibilityScore"]
    band = scenario.get("expectedBand")

    discrepancy_notes: list[str] = []
    if not dims_match:
        discrepancy_notes.append(
            f"Dimensiones evaluadas ({result['evaluatedDimensions']}) difieren de las esperadas ({scenario['expectedEvaluableDimensions']})."
        )
    if band == "low" and score is not None and score >= 45.0:
        discrepancy_notes.append(
            f"Puntuación ({score:.2f}) por encima de la banda cualitativa 'Baja' (< 45); revisar dilución de extractores o reglas de salvaguarda."
        )
    elif band == "low_or_mid_low" and score is not None and score >= 60.0:
        discrepancy_notes.append(
            f"Puntuación ({score:.2f}) por encima de la banda cualitativa 'Baja / Media-Baja' (< 60); revisar sinergias positivas activas durante conflicto."
        )
    elif band == "high" and score is not None and score < 70.0:
        discrepancy_notes.append(
            f"Puntuación ({score:.2f}) por debajo de la banda cualitativa 'Alta' (>= 70)."
        )

    return {
        "scenarioId": scenario["id"],
        "category": scenario["category"],
        "qualitativeExpectation": scenario["qualitativeExpectation"],
        "expectationSource": scenario["source"],
        "expectationConfidence": scenario["confidence"],
        "inputs": result["inputs"],
        "evaluatedDimensions": result["evaluatedDimensions"],
        "omittedDimensions": result["omittedDimensions"],
        "originalWeights": result["originalWeights"],
        "normalizedWeights": result["normalizedWeights"],
        "memberships": result["memberships"],
        "activatedRules": result["activatedRules"],
        "aggregatedOutputSummary": {
            "method": result["aggregationMethod"],
            "maxMembership": result["aggregatedOutput"]["maxMembership"],
            "exceedsUnitInterval": result["aggregatedOutput"]["exceedsUnitInterval"],
            "sumMembership": result["aggregatedOutput"]["sumMembership"],
            "nonZeroPoints": result["aggregatedOutput"]["nonZeroPoints"],
        },
        "centroid": result["centroid"],
        "compatibilityScore": score,
        "dominantOutputLevel": result["dominantOutputLevel"],
        "discrepancyNotes": discrepancy_notes,
    }


def run_full_scenario_traceability(config: dict[str, Any], scenarios_data: dict[str, Any]) -> None:
    print("\n" + "=" * 88)
    print("5. REPORTE TRAZABLE DE LOS 22 ESCENARIOS (MÉTODO PREDETERMINADO)")
    print("=" * 88)

    for sc in scenarios_data["scenarios"]:
        rep = build_detailed_scenario_report(sc, config)
        inputs_fmt = ", ".join(
            f"{k}={v:.2f}" if v is not None else f"{k}=OMIT"
            for k, v in rep["inputs"].items()
        )
        rules_b = [f"{r['id']}({r['firingStrength']:.2f})" for r in rep["activatedRules"] if r["layer"] == "B"]
        dims_match = set(rep["evaluatedDimensions"]) == set(sc["expectedEvaluableDimensions"])
        flag = " [DIVERGENCIA]" if rep["discrepancyNotes"] else ""
        print(
            f"{sc['id']:<8} | score={rep['compatibilityScore']:6.2f} ({rep['dominantOutputLevel']:<8}) | "
            f"dims_ok={str(dims_match):<5} | {inputs_fmt} | CapaB={rules_b}{flag}"
        )
        for note in rep["discrepancyNotes"]:
            print(f"           -> {note}")


def main() -> None:
    config = load_fuzzy_config()
    scenarios_data = load_scenarios()

    print("CLAWSET — ENTORNO EXPERIMENTAL MOTOR DIFUSO (ETAPA 8B.2)")
    print(f"Configuración cargada: {config['configId']} (schema {config['schemaVersion']})")
    print(f"Método predeterminado: {config['aggregation']['defaultMethod']}")
    print("\nCurvas de pertenencia de entrada (x in [0, 1]):")
    print(render_ascii_membership_curves(config["linguisticVariables"]["inputs"]["color"], samples=11))
    print("\nCurvas de pertenencia de salida (y in [0, 100]):")
    print(render_ascii_membership_curves(config["linguisticVariables"]["output"], samples=11))

    run_examples_8b1_audit(config)
    run_aggregator_comparison(config, scenarios_data)
    run_weight_scheme_comparison(config, scenarios_data)
    run_sensitivity_analysis(config)
    run_full_scenario_traceability(config, scenarios_data)


if __name__ == "__main__":
    main()
