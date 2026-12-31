"""Motor experimental de inferencia difusa Mamdani para ClawSET (Etapa 8B.2).

- Lee directamente backend/src/modules/intelligence/fuzzy/fuzzyConfig.v1.json.
- Implementa inferencia Mamdani con AND=min, OR=max, NOT=1-mu, implicación min,
  agregación configurable (max, bounded_sum, algebraic_sum, y unbounded_sum
  exclusivamente para auditoría de ejemplos 8B.1) y desfuzzificación por centroide discreto.
- Aplica estrictamente la política de datos ausentes: omite dimensiones sin datos
  y redistribuye pesos sin rellenar nunca con 0.5.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from feature_extractors import extract_all_dimensions
from membership import clamp, evaluate_mf, validate_finite_number

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = REPO_ROOT / "backend" / "src" / "modules" / "intelligence" / "fuzzy" / "fuzzyConfig.v1.json"

SUPPORTED_AGGREGATORS = ("max", "bounded_sum", "algebraic_sum")
DIAGNOSTIC_AGGREGATORS = ("unbounded_sum",)


def load_fuzzy_config(config_path: Path | str = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    """Carga y valida la fuente única de parámetros compartidos."""
    path = Path(config_path)
    with path.open("r", encoding="utf-8") as fh:
        config = json.load(fh)

    for key in ("dimensions", "operators", "weightSchemes", "linguisticVariables", "rules"):
        if key not in config:
            raise ValueError(f"Configuración inválida: falta la clave obligatoria '{key}'.")
    return config


def normalize_weights(
    raw_weights: dict[str, float],
    evaluable_dimensions: list[str],
) -> dict[str, float]:
    """Normaliza exactamente a suma 1.0 los pesos de las dimensiones evaluables."""
    if not evaluable_dimensions:
        return {}
    selected: dict[str, float] = {}
    for dim in evaluable_dimensions:
        w = validate_finite_number(raw_weights[dim], f"weight[{dim}]")
        if w < 0:
            raise ValueError(f"Peso negativo no permitido para dimensión '{dim}': {w}.")
        selected[dim] = w

    total = sum(selected.values())
    if total <= 0:
        raise ValueError("La suma de pesos de las dimensiones evaluables debe ser estrictamente positiva.")
    return {dim: selected[dim] / total for dim in evaluable_dimensions}


def _eval_antecedent(
    node: dict[str, Any],
    memberships: dict[str, dict[str, float]],
    evaluated_set: set[str],
    config: dict[str, Any] | None = None,
) -> float:
    node_type = node["type"]
    if node_type == "term":
        return memberships[node["dimension"]][node["set"]]
    if node_type == "and":
        vals = [_eval_antecedent(op, memberships, evaluated_set, config) for op in node["operands"]]
        return min(vals) if vals else 0.0
    if node_type == "or":
        vals = [_eval_antecedent(op, memberships, evaluated_set, config) for op in node["operands"]]
        return max(vals) if vals else 0.0
    if node_type == "not":
        return 1.0 - _eval_antecedent(node["operand"], memberships, evaluated_set, config)
    if node_type == "guard_no_weather_conflict":
        if "weather" not in evaluated_set:
            return 1.0
        return 1.0 - memberships["weather"]["low"]
    if node_type == "guard_no_severe_conflict":
        guard_cfg = (config or {}).get("guards", {}).get("no_severe_conflict", {})
        guard_dims = guard_cfg.get("dimensions", ["weather", "occasion", "style"])
        blocked_set = guard_cfg.get("blockedSet", "low")
        active_guards = [1.0 - memberships[d][blocked_set] for d in guard_dims if d in evaluated_set]
        return min(active_guards) if active_guards else 1.0
    raise ValueError(f"Tipo de nodo de antecedente no soportado: {node_type!r}.")


def _aggregate_point(contributions: list[float], method: str) -> float:
    if not contributions:
        return 0.0
    if method == "max":
        return max(contributions)
    if method == "bounded_sum":
        return min(1.0, sum(contributions))
    if method == "algebraic_sum":
        complement_prod = 1.0
        for c in contributions:
            c_clamped = clamp(c, 0.0, 1.0)
            complement_prod *= 1.0 - c_clamped
        return 1.0 - complement_prod
    if method == "unbounded_sum":
        return sum(contributions)
    raise ValueError(f"Método de agregación no soportado: {method!r}.")


def evaluate_from_crisp_inputs(
    crisp_inputs: dict[str, float | None],
    config: dict[str, Any],
    *,
    aggregation_method: str | None = None,
    weight_scheme: str | None = None,
    custom_weights: dict[str, float] | None = None,
    rule_weight_overrides: dict[str, float] | None = None,
    evidence_by_dim: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Ejecuta el motor difuso Mamdani desde valores crisp en [0, 1] (o None si omitida)."""
    dimensions: list[str] = config["dimensions"]
    method = aggregation_method or config["aggregation"]["defaultMethod"]
    if method not in (*SUPPORTED_AGGREGATORS, *DIAGNOSTIC_AGGREGATORS):
        raise ValueError(f"Método de agregación no reconocido: {method!r}.")

    scheme_name = weight_scheme or config["weightSchemes"]["defaultScheme"]
    if custom_weights is not None:
        original_weights = {d: validate_finite_number(custom_weights[d], f"custom_weights[{d}]") for d in dimensions}
    else:
        original_weights = dict(config["weightSchemes"]["schemes"][scheme_name]["weights"])

    evaluated_dims: list[str] = []
    omitted_dims: list[str] = []
    sanitized_inputs: dict[str, float | None] = {}

    for dim in dimensions:
        val = crisp_inputs.get(dim)
        if val is None:
            omitted_dims.append(dim)
            sanitized_inputs[dim] = None
        else:
            domain = tuple(config["linguisticVariables"]["inputs"][dim]["domain"])
            sanitized_inputs[dim] = clamp(validate_finite_number(val, f"input[{dim}]"), domain[0], domain[1])
            evaluated_dims.append(dim)

    output_cfg = config["linguisticVariables"]["output"]
    grid_cfg = config["operators"]["outputGrid"]
    rounding = int(config["operators"]["roundingDecimals"])

    # Respaldo honesto si no existe ninguna dimensión evaluable
    if not evaluated_dims:
        return {
            "configId": config.get("configId"),
            "aggregationMethod": method,
            "weightScheme": "custom" if custom_weights is not None else scheme_name,
            "inputs": sanitized_inputs,
            "evidence": evidence_by_dim or {},
            "evaluatedDimensions": [],
            "omittedDimensions": omitted_dims,
            "originalWeights": original_weights,
            "normalizedWeights": {},
            "memberships": {},
            "activatedRules": [],
            "aggregatedOutput": {
                "gridSize": 0,
                "maxMembership": 0.0,
                "exceedsUnitInterval": False,
                "sumMembership": 0.0,
                "gridValues": [],
            },
            "centroid": None,
            "compatibilityScore": config["missingDataPolicy"]["fallbackScoreWhenNoEvaluableDimensions"],
            "dominantOutputLevel": None,
        }

    normalized_weights = normalize_weights(original_weights, evaluated_dims)
    evaluated_set = set(evaluated_dims)

    # 1. Fuzzificación de dimensiones evaluables
    memberships: dict[str, dict[str, float]] = {}
    for dim in evaluated_dims:
        var_spec = config["linguisticVariables"]["inputs"][dim]
        domain = (float(var_spec["domain"][0]), float(var_spec["domain"][1]))
        x = sanitized_inputs[dim]
        assert x is not None
        memberships[dim] = {
            set_name: round(evaluate_mf(x, mf_spec, domain=domain), 6)
            for set_name, mf_spec in var_spec["sets"].items()
        }

    # 2. Evaluación de reglas Capa A y Capa B
    activated_rules: list[dict[str, Any]] = []

    # Capa A: 3 reglas por dimensión evaluable
    for dim in evaluated_dims:
        w_dim = normalized_weights[dim]
        for entry in config["rules"]["layerA"]["mapping"]:
            in_set = entry["inputSet"]
            out_set = entry["outputSet"]
            alpha = memberships[dim][in_set]
            if alpha > 0.0:
                activated_rules.append({
                    "id": f"RA-{dim}-{in_set}",
                    "layer": "A",
                    "kind": "dimension_base",
                    "dimension": dim,
                    "inputSet": in_set,
                    "firingStrength": round(alpha, 6),
                    "weight": round(w_dim, 6),
                    "consequent": out_set,
                })

    # Capa B: reglas de interacción, sinergia y salvaguarda
    overrides = rule_weight_overrides or {}
    for rule in config["rules"]["layerB"]:
        req_dims = rule["requiredDimensions"]
        if not all(d in evaluated_set for d in req_dims):
            continue
        alpha = _eval_antecedent(rule["antecedent"], memberships, evaluated_set, config)
        if alpha > 0.0:
            rule_weight = validate_finite_number(overrides.get(rule["id"], rule["weight"]), f"rule_weight[{rule['id']}]")
            activated_rules.append({
                "id": rule["id"],
                "layer": "B",
                "kind": rule["kind"],
                "firingStrength": round(alpha, 6),
                "weight": round(rule_weight, 6),
                "consequent": rule["consequent"],
            })

    # 3. Implicación por recorte (min) + agregación sobre la malla discreta Y = [0..100]
    y_min = int(grid_cfg["min"])
    y_max = int(grid_cfg["max"])
    y_step = int(grid_cfg["step"])
    y_points = list(range(y_min, y_max + 1, y_step))

    output_domain = (float(output_cfg["domain"][0]), float(output_cfg["domain"][1]))
    output_sets = output_cfg["sets"]

    # Precalcular grados de pertenencia de los conjuntos de salida en la malla
    out_mf_cache: dict[str, list[float]] = {
        set_name: [evaluate_mf(float(y), mf_spec, domain=output_domain) for y in y_points]
        for set_name, mf_spec in output_sets.items()
    }

    aggregated_curve: list[float] = []
    for idx in range(len(y_points)):
        contributions: list[float] = []
        for r in activated_rules:
            mu_b = out_mf_cache[r["consequent"]][idx]
            clipped = min(r["firingStrength"], mu_b)
            weighted = r["weight"] * clipped
            if weighted > 0.0:
                contributions.append(weighted)
        aggregated_curve.append(_aggregate_point(contributions, method))

    # 4. Desfuzzificación por centroide discreto
    denom = sum(aggregated_curve)
    if denom <= 0.0 or math.isnan(denom) or math.isinf(denom):
        centroid = None
        score = None
        dominant_level = None
    else:
        numer = sum(y * mu for y, mu in zip(y_points, aggregated_curve))
        centroid = numer / denom
        score = round(clamp(centroid, float(y_min), float(y_max)), rounding)
        # Identificar etiqueta lingüística dominante en la salida
        best_set = max(
            output_sets.keys(),
            key=lambda s: evaluate_mf(score, output_sets[s], domain=output_domain),
        )
        dominant_level = output_sets[best_set]["labelEs"]

    max_mu = max(aggregated_curve) if aggregated_curve else 0.0

    intrinsic_dims = [d for d in config.get("intrinsicDimensions", ["color", "style", "occasion", "weather"]) if d in evaluated_set]
    personal_dims = [d for d in config.get("personalDimensions", ["preferences"]) if d in evaluated_set]

    return {
        "configId": config.get("configId"),
        "schemaVersion": config.get("schemaVersion"),
        "aggregationMethod": method,
        "weightScheme": "custom" if custom_weights is not None else scheme_name,
        "inputs": sanitized_inputs,
        "evidence": evidence_by_dim or {},
        "evaluatedDimensions": evaluated_dims,
        "omittedDimensions": omitted_dims,
        "dimensionSeparation": {
            "intrinsicEvaluated": intrinsic_dims,
            "personalEvaluated": personal_dims,
        },
        "originalWeights": original_weights,
        "normalizedWeights": {k: round(v, 6) for k, v in normalized_weights.items()},
        "memberships": memberships,
        "activatedRules": activated_rules,
        "aggregatedOutput": {
            "gridSize": len(y_points),
            "maxMembership": round(max_mu, 6),
            "exceedsUnitInterval": max_mu > 1.0 + 1e-9,
            "sumMembership": round(denom, 6),
            "nonZeroPoints": sum(1 for v in aggregated_curve if v > 0.0),
            "gridValues": [round(v, 6) for v in aggregated_curve],
        },
        "centroid": round(centroid, 6) if centroid is not None else None,
        "compatibilityScore": score,
        "dominantOutputLevel": dominant_level,
    }


def evaluate_outfit(
    garments: list[dict[str, Any]],
    request: dict[str, Any],
    profile: dict[str, Any] | None,
    config: dict[str, Any],
    *,
    aggregation_method: str | None = None,
    weight_scheme: str | None = None,
    custom_weights: dict[str, float] | None = None,
    rule_weight_overrides: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Ejecuta el pipeline completo: extracción de 5 dimensiones + motor difuso Mamdani."""
    extracted = extract_all_dimensions(garments, request, profile, config)
    crisp_inputs = {
        dim: (info["value"] if info["evaluable"] else None)
        for dim, info in extracted.items()
    }
    evidence = {dim: info["evidence"] for dim, info in extracted.items()}
    return evaluate_from_crisp_inputs(
        crisp_inputs,
        config,
        aggregation_method=aggregation_method,
        weight_scheme=weight_scheme,
        custom_weights=custom_weights,
        rule_weight_overrides=rule_weight_overrides,
        evidence_by_dim=evidence,
    )
