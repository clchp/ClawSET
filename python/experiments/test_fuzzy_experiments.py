"""Suite de pruebas unitarias para el entorno experimental difuso v1.1 — Etapa 8B.2.1.

Ejecutar con: python -m unittest discover -s python/experiments -p "test_*.py" -v
"""

from __future__ import annotations

import json
import math
import sys
import unittest
from pathlib import Path

EXPERIMENTS_DIR = Path(__file__).resolve().parent
if str(EXPERIMENTS_DIR) not in sys.path:
    sys.path.insert(0, str(EXPERIMENTS_DIR))

from fuzzy_engine import (  # noqa: E402
    SUPPORTED_AGGREGATORS,
    evaluate_from_crisp_inputs,
    evaluate_outfit,
    load_fuzzy_config,
    normalize_weights,
)
from membership import clamp, evaluate_mf, trapmf, trimf  # noqa: E402


class TestMembershipFunctionsV11(unittest.TestCase):
    def test_trimf_key_points_and_clamping(self) -> None:
        self.assertAlmostEqual(trimf(0.15, 0.15, 0.5, 0.9), 0.0)
        self.assertAlmostEqual(trimf(0.50, 0.15, 0.5, 0.9), 1.0)
        self.assertAlmostEqual(trimf(0.90, 0.15, 0.5, 0.9), 0.0)
        self.assertAlmostEqual(trimf(0.70, 0.15, 0.5, 0.9), 0.5)
        self.assertAlmostEqual(trimf(-10.0, 0.15, 0.5, 0.9, domain=(0.0, 1.0)), 0.0)

    def test_trapmf_shoulders_and_clamping(self) -> None:
        self.assertAlmostEqual(trapmf(0.0, 0.0, 0.0, 0.15, 0.5), 1.0)
        self.assertAlmostEqual(trapmf(0.15, 0.0, 0.0, 0.15, 0.5), 1.0)
        self.assertAlmostEqual(trapmf(0.325, 0.0, 0.0, 0.15, 0.5), 0.5)
        self.assertAlmostEqual(trapmf(0.50, 0.0, 0.0, 0.15, 0.5), 0.0)
        self.assertAlmostEqual(trapmf(0.70, 0.5, 0.9, 1.0, 1.0), 0.5)
        self.assertAlmostEqual(trapmf(1.5, 0.5, 0.9, 1.0, 1.0, domain=(0.0, 1.0)), 1.0)

    def test_rejects_nan_inf_and_invalid_params(self) -> None:
        with self.assertRaises(ValueError):
            trimf(math.nan, 0.15, 0.5, 0.9)
        with self.assertRaises(ValueError):
            trapmf(math.inf, 0.0, 0.0, 0.15, 0.5)
        with self.assertRaises(ValueError):
            trimf(0.5, 0.7, 0.5, 0.3)
        with self.assertRaises(ValueError):
            trapmf(0.5, 0.0, 0.5, 0.4, 1.0)
        with self.assertRaises(ValueError):
            clamp(True, 0.0, 1.0)  # type: ignore[arg-type]

    def test_v11_input_partition_is_exact_ruspini_with_gradual_high_transition(self) -> None:
        config = load_fuzzy_config()
        self.assertEqual(config["schemaVersion"], "1.1.0")
        for dim in config["dimensions"]:
            var_spec = config["linguisticVariables"]["inputs"][dim]
            for i in range(1001):
                x = i / 1000.0
                grades = [evaluate_mf(x, mf, domain=(0.0, 1.0)) for mf in var_spec["sets"].values()]
                self.assertAlmostEqual(sum(grades), 1.0, places=9, msg=f"No cumple Ruspini en {dim} x={x}")
                self.assertGreaterEqual(max(grades), 0.5 - 1e-9, msg=f"Cruce < 0.5 en {dim} x={x}")

        # Diferenciación en la zona alta: 0.78 y 0.95 producen pertenencias distintas
        color_sets = config["linguisticVariables"]["inputs"]["color"]["sets"]
        h_78 = evaluate_mf(0.78, color_sets["high"], domain=(0.0, 1.0))
        h_95 = evaluate_mf(0.95, color_sets["high"], domain=(0.0, 1.0))
        self.assertLess(h_78, h_95)
        self.assertAlmostEqual(h_78, 0.70, places=6)
        self.assertAlmostEqual(h_95, 1.00, places=6)


class TestFuzzyEngineV11(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.config = load_fuzzy_config()
        with (EXPERIMENTS_DIR / "scenarios_v1.json").open("r", encoding="utf-8") as fh:
            cls.scenarios_data = json.load(fh)

    def test_weight_normalization_when_dimensions_omitted(self) -> None:
        raw = self.config["weightSchemes"]["schemes"]["recommended_v1"]["weights"]
        norm = normalize_weights(raw, ["color", "style", "occasion"])
        self.assertAlmostEqual(sum(norm.values()), 1.0, places=9)
        self.assertAlmostEqual(norm["color"], 0.20 / 0.65, places=6)
        self.assertAlmostEqual(norm["style"], 0.25 / 0.65, places=6)
        self.assertAlmostEqual(norm["occasion"], 0.20 / 0.65, places=6)

    def test_no_evaluable_dimensions_returns_honest_null_without_nan(self) -> None:
        res = evaluate_from_crisp_inputs(
            {"color": None, "style": None, "occasion": None, "weather": None, "preferences": None},
            self.config,
        )
        self.assertIsNone(res["compatibilityScore"])
        self.assertIsNone(res["centroid"])
        self.assertEqual(res["evaluatedDimensions"], [])
        self.assertEqual(len(res["omittedDimensions"]), 5)
        self.assertEqual(res["activatedRules"], [])

    def test_all_supported_aggregators_stay_within_unit_interval_and_are_deterministic(self) -> None:
        sample = {"color": 0.90, "style": 0.92, "occasion": 0.94, "weather": 0.91, "preferences": 0.92}
        for method in SUPPORTED_AGGREGATORS:
            r1 = evaluate_from_crisp_inputs(sample, self.config, aggregation_method=method)
            r2 = evaluate_from_crisp_inputs(sample, self.config, aggregation_method=method)
            self.assertEqual(r1, r2)
            self.assertFalse(r1["aggregatedOutput"]["exceedsUnitInterval"])
            self.assertLessEqual(r1["aggregatedOutput"]["maxMembership"], 1.0)
            self.assertGreaterEqual(r1["compatibilityScore"], 0.0)
            self.assertLessEqual(r1["compatibilityScore"], 100.0)

    def test_r11_has_no_paradox_when_preferences_are_high(self) -> None:
        # Con preferencias altas, la puntuación nunca debe bajar respecto a omitir preferencias
        without_p = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.95, "occasion": 0.94, "weather": 0.91, "preferences": None},
            self.config,
        )
        with_high_p = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.95, "occasion": 0.94, "weather": 0.91, "preferences": 0.95},
            self.config,
        )
        self.assertGreaterEqual(with_high_p["compatibilityScore"], without_p["compatibilityScore"])

    def test_low_preferences_reduce_score_moderately_without_destroying_intrinsic_quality(self) -> None:
        high_p = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.95, "occasion": 0.92, "weather": 0.91, "preferences": 0.95},
            self.config,
        )
        low_p = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.95, "occasion": 0.92, "weather": 0.91, "preferences": 0.12},
            self.config,
        )
        self.assertGreater(high_p["compatibilityScore"] - low_p["compatibilityScore"], 10.0)
        # No destruye un outfit intrínsecamente excelente hasta zona Muy Baja (< 55)
        self.assertGreaterEqual(low_p["compatibilityScore"], 60.0)

    def test_unified_guard_blocks_synergies_on_weather_occasion_or_style_conflict_and_ignores_omitted(self) -> None:
        # Conflicto climático severo bloquea R1, R3, R6, R11
        bad_w = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.92, "occasion": 0.92, "weather": 0.12, "preferences": 0.92},
            self.config,
        )
        bad_w_ids = {r["id"] for r in bad_w["activatedRules"]}
        self.assertIn("R2", bad_w_ids)
        for syn in ("R1", "R3", "R6", "R11"):
            self.assertNotIn(syn, bad_w_ids)
        self.assertLess(bad_w["compatibilityScore"], 45.0)

        # Conflicto de ocasión severo bloquea R1 y R11
        bad_o = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.92, "occasion": 0.12, "weather": 0.92, "preferences": 0.92},
            self.config,
        )
        bad_o_ids = {r["id"] for r in bad_o["activatedRules"]}
        self.assertIn("R9", bad_o_ids)
        self.assertNotIn("R1", bad_o_ids)
        self.assertNotIn("R11", bad_o_ids)
        self.assertLess(bad_o["compatibilityScore"], 50.0)

        # Conflicto de estilo severo bloquea R6 y R11
        bad_s = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.12, "occasion": 0.92, "weather": 0.92, "preferences": 0.92},
            self.config,
        )
        bad_s_ids = {r["id"] for r in bad_s["activatedRules"]}
        self.assertIn("R10", bad_s_ids)
        self.assertNotIn("R6", bad_s_ids)
        self.assertNotIn("R11", bad_s_ids)
        self.assertLess(bad_s["compatibilityScore"], 60.0)

        # Dimensiones omitidas (weather=None, preferences=None) NO bloquean R1 ni R3
        omitted = evaluate_from_crisp_inputs(
            {"color": 0.92, "style": 0.92, "occasion": 0.92, "weather": None, "preferences": None},
            self.config,
        )
        omitted_ids = {r["id"] for r in omitted["activatedRules"]}
        self.assertIn("R1", omitted_ids)
        self.assertIn("R3", omitted_ids)
        self.assertGreater(omitted["compatibilityScore"], 80.0)

    def test_all_scenarios_evaluable_dimensions_and_all_pairwise_expectations_pass(self) -> None:
        scores: dict[str, float] = {}
        for sc in self.scenarios_data["scenarios"]:
            res = evaluate_outfit(sc["garments"], sc["request"], sc["profile"], self.config)
            self.assertEqual(
                set(res["evaluatedDimensions"]),
                set(sc["expectedEvaluableDimensions"]),
                f"Dimensiones evaluables inesperadas en {sc['id']}: {res['evaluatedDimensions']}",
            )
            self.assertIsNotNone(res["compatibilityScore"])
            self.assertFalse(res["aggregatedOutput"]["exceedsUnitInterval"])
            self.assertGreaterEqual(res["compatibilityScore"], 0.0)
            self.assertLessEqual(res["compatibilityScore"], 100.0)
            scores[sc["id"]] = res["compatibilityScore"]

        # En v1.1 deben cumplirse TODOS los 13 pares cualitativos (incluyendo ESC-20A > ESC-20B,
        # ESC-01 > ESC-02, ESC-23A > ESC-23B y ESC-10 > ESC-24)
        for pair in self.scenarios_data["pairwiseExpectations"]:
            hi_id, lo_id = pair["higher"], pair["lower"]
            self.assertGreater(
                scores[hi_id],
                scores[lo_id],
                f"Falló {hi_id} ({scores[hi_id]}) > {lo_id} ({scores[lo_id]}): {pair['reason']}",
            )

        # Verificaciones críticas de bandas en v1.1
        self.assertLess(scores["ESC-05"], 60.0)
        self.assertLess(scores["ESC-08"], 48.0)
        self.assertLess(scores["ESC-10"], 45.0)
        self.assertLess(scores["ESC-11"], 45.0)
        self.assertLess(scores["ESC-22"], 45.0)
        self.assertGreater(scores["ESC-25"], 80.0)


if __name__ == "__main__":
    unittest.main()
