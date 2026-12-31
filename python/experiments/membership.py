"""Funciones de pertenencia difusa (trimf / trapmf) con validación estricta.

Entorno experimental — Etapa 8B.2 (solo biblioteca estándar de Python).
"""

from __future__ import annotations

import math
from typing import Any, Sequence


def validate_finite_number(value: Any, name: str = "value") -> float:
    """Valida que un valor numérico sea real y finito (sin NaN, inf ni booleanos)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} debe ser numérico, se recibió {type(value).__name__}.")
    numeric = float(value)
    if math.isnan(numeric) or math.isinf(numeric):
        raise ValueError(f"{name} no puede ser NaN ni infinito.")
    return numeric


def clamp(value: float, low: float, high: float) -> float:
    """Acota un número finito al intervalo cerrado [low, high]."""
    x = validate_finite_number(value, "value")
    lo = validate_finite_number(low, "low")
    hi = validate_finite_number(high, "high")
    if lo > hi:
        raise ValueError(f"Dominio inválido: low ({lo}) > high ({hi}).")
    if x < lo:
        return lo
    if x > hi:
        return hi
    return x


def validate_trimf_params(params: Sequence[float]) -> tuple[float, float, float]:
    """Valida parámetros [a, b, c] de una función triangular con a <= b <= c."""
    if len(params) != 3:
        raise ValueError(f"trimf requiere exactamente 3 parámetros [a, b, c], se recibieron {len(params)}.")
    a, b, c = (validate_finite_number(p, f"trimf[{idx}]") for idx, p in enumerate(params))
    if not (a <= b <= c):
        raise ValueError(f"Parámetros trimf inválidos (deben cumplir a <= b <= c): {[a, b, c]}.")
    return a, b, c


def validate_trapmf_params(params: Sequence[float]) -> tuple[float, float, float, float]:
    """Valida parámetros [a, b, c, d] de una función trapezoidal con a <= b <= c <= d."""
    if len(params) != 4:
        raise ValueError(f"trapmf requiere exactamente 4 parámetros [a, b, c, d], se recibieron {len(params)}.")
    a, b, c, d = (validate_finite_number(p, f"trapmf[{idx}]") for idx, p in enumerate(params))
    if not (a <= b <= c <= d):
        raise ValueError(f"Parámetros trapmf inválidos (deben cumplir a <= b <= c <= d): {[a, b, c, d]}.")
    return a, b, c, d


def trimf(
    x: float,
    a: float,
    b: float,
    c: float,
    *,
    domain: tuple[float, float] | None = None,
) -> float:
    """Evalúa una función de pertenencia triangular trimf(x; a, b, c) en [0.0, 1.0]."""
    a, b, c = validate_trimf_params((a, b, c))
    val = validate_finite_number(x, "x")
    if domain is not None:
        val = clamp(val, domain[0], domain[1])

    if val == b:
        return 1.0
    if val <= a or val >= c:
        return 0.0
    if val < b:
        return 1.0 if b == a else (val - a) / (b - a)
    return 1.0 if c == b else (c - val) / (c - b)


def trapmf(
    x: float,
    a: float,
    b: float,
    c: float,
    d: float,
    *,
    domain: tuple[float, float] | None = None,
) -> float:
    """Evalúa una función de pertenencia trapezoidal trapmf(x; a, b, c, d) en [0.0, 1.0]."""
    a, b, c, d = validate_trapmf_params((a, b, c, d))
    val = validate_finite_number(x, "x")
    if domain is not None:
        val = clamp(val, domain[0], domain[1])

    if b <= val <= c:
        return 1.0
    if val <= a or val >= d:
        return 0.0
    if val < b:
        return 1.0 if b == a else (val - a) / (b - a)
    return 1.0 if d == c else (d - val) / (d - c)


def evaluate_mf(
    x: float,
    mf_spec: dict[str, Any],
    *,
    domain: tuple[float, float] | None = None,
) -> float:
    """Evalúa un descriptor JSON de función de pertenencia {'type', 'params'}."""
    mf_type = mf_spec.get("type")
    params = mf_spec.get("params")
    if mf_type == "trimf":
        a, b, c = validate_trimf_params(params)
        return trimf(x, a, b, c, domain=domain)
    if mf_type == "trapmf":
        a, b, c, d = validate_trapmf_params(params)
        return trapmf(x, a, b, c, d, domain=domain)
    raise ValueError(f"Tipo de función de pertenencia no soportado: {mf_type!r}.")


def render_ascii_membership_curves(
    var_spec: dict[str, Any],
    *,
    samples: int = 21,
) -> str:
    """Genera una tabla/gráfico ASCII reproducible de las curvas de pertenencia."""
    domain = (float(var_spec["domain"][0]), float(var_spec["domain"][1]))
    sets = var_spec["sets"]
    set_names = list(sets.keys())
    step = (domain[1] - domain[0]) / max(samples - 1, 1)

    header = f"{'x':>6} | " + " | ".join(f"{name:>9}" for name in set_names) + " | curva dominante"
    lines = [header, "-" * len(header)]

    symbols = ["L", "M", "H", "V", "*"]
    for i in range(samples):
        x = domain[0] + i * step
        grades = {name: evaluate_mf(x, sets[name], domain=domain) for name in set_names}
        row_vals = " | ".join(f"{grades[name]:9.3f}" for name in set_names)
        bars = []
        for idx, name in enumerate(set_names):
            sym = symbols[idx % len(symbols)]
            bar_len = int(round(grades[name] * 10))
            if bar_len > 0:
                bars.append(f"{name[0].upper()}:{sym * bar_len}")
        lines.append(f"{x:6.2f} | {row_vals} | {' '.join(bars)}")

    return "\n".join(lines)
