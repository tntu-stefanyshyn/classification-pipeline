"""Selection of the optimal pipeline configuration as a binary linear program.

The integral scores F_1, ..., F_m of the admissible configurations are computed
elsewhere (``optimization_handler.compute_integral_scores``). This module only
forms and solves the selection problem of formulas (2.42)-(2.43):

    minimize    sum_{i=1..m} F_i * x_i                      (2.42)
    subject to  sum_{i=1..m} x_i = 1,  x_i in {0, 1}         (2.43)

The problem is solved by ``scipy.optimize.milp`` (the HiGHS branch-and-cut
solver). The selected configuration is read from the optimal binary vector x.

Reproducibility with equal scores: problem (2.42)-(2.43) can have several
optimal vectors x. A second, lexicographic stage keeps the optimal value of
(2.42) as a constraint and minimizes sum_i (i - 1) * x_i, so among the optimal
configurations the one listed first is always selected. The main criterion is
not changed: the second stage is accepted only if its value of (2.42) is not
greater than that of the first stage.
"""

import math
from dataclasses import dataclass
from numbers import Real
from typing import Any, Callable, Optional, Sequence, Tuple

try:
    import numpy as np
    from scipy.optimize import Bounds, LinearConstraint, milp as _scipy_milp
except ImportError as _import_error:  # pragma: no cover - depends on environment
    np = None  # type: ignore[assignment]
    Bounds = LinearConstraint = None  # type: ignore[assignment]
    _scipy_milp = None
    _SCIPY_IMPORT_ERROR: Optional[ImportError] = _import_error
else:
    _SCIPY_IMPORT_ERROR = None


SOLVER_NAME = "scipy.optimize.milp (HiGHS)"
# Allowed deviation of a solver value from 0 or 1 before it counts as non-binary.
INTEGRALITY_TOLERANCE = 1e-6
# Allowed difference between the solver objective and the dual bound / the
# objective recomputed from the binary vector.
OBJECTIVE_TOLERANCE = 1e-6
# mip_rel_gap = 0: the solver stops only at a proven optimum, not within a gap.
SOLVER_OPTIONS = {"presolve": True, "mip_rel_gap": 0.0, "time_limit": 60.0}

_MILP_STATUS = {
    0: "оптимальний розв'язок знайдено",
    1: "досягнуто ліміту ітерацій або часу",
    2: "задача недопустима",
    3: "задача необмежена",
    4: "інша помилка розв'язувача",
}


class SelectionInputError(ValueError):
    """The integral scores cannot form a valid selection problem."""


class SelectionSolverError(RuntimeError):
    """The solver did not return a confirmed optimal binary solution."""


@dataclass(frozen=True)
class BinarySelectionProblem:
    """Problem (2.42)-(2.43) in the matrix form min c^T x, A_eq x = b_eq, x in {0,1}^m."""

    scores: Tuple[float, ...]  # F_i
    objective: Tuple[float, ...]  # c = (F_1, ..., F_m)
    equality_matrix: Tuple[Tuple[float, ...], ...]  # A_eq = [1, ..., 1]
    equality_rhs: Tuple[float, ...]  # b_eq = [1]
    lower_bounds: Tuple[float, ...]  # x_i >= 0
    upper_bounds: Tuple[float, ...]  # x_i <= 1
    integrality: Tuple[int, ...]  # 1: x_i is integer, with the bounds -> binary

    @property
    def size(self) -> int:
        return len(self.scores)


@dataclass(frozen=True)
class SelectionResult:
    selected_index: int  # 0-based index k with x_k = 1
    x: Tuple[int, ...]  # optimal binary vector
    objective_value: float  # sum_i F_i * x_i = F_k, recomputed from x
    solver_objective: float  # objective value reported by the solver (stage 1)
    solver: str
    status: int
    message: str
    tie_break_applied: bool  # stage 2 chose another configuration of equal score


def build_selection_problem(scores: Sequence[Any]) -> BinarySelectionProblem:
    """Validate the integral scores and form problem (2.42)-(2.43)."""
    if isinstance(scores, (str, bytes)) or not isinstance(scores, Sequence):
        raise SelectionInputError("Інтегральні оцінки мають бути послідовністю чисел.")
    if len(scores) == 0:
        raise SelectionInputError(
            "Множина допустимих конфігурацій порожня: задачу вибору не можна сформувати."
        )
    values = []
    for index, score in enumerate(scores):
        if isinstance(score, bool) or not isinstance(score, Real):
            raise SelectionInputError(
                f"Інтегральна оцінка конфігурації {index + 1} не є числом: {score!r}."
            )
        numeric = float(score)
        if not math.isfinite(numeric):
            raise SelectionInputError(
                f"Інтегральна оцінка конфігурації {index + 1} не є скінченною: {score!r}."
            )
        values.append(numeric)

    m = len(values)
    return BinarySelectionProblem(
        scores=tuple(values),
        objective=tuple(values),
        equality_matrix=(tuple(1.0 for _ in range(m)),),
        equality_rhs=(1.0,),
        lower_bounds=tuple(0.0 for _ in range(m)),
        upper_bounds=tuple(1.0 for _ in range(m)),
        integrality=tuple(1 for _ in range(m)),
    )


def solve_selection_problem(
    problem: BinarySelectionProblem,
    milp_solver: Optional[Callable[..., Any]] = None,
) -> SelectionResult:
    """Solve problem (2.42)-(2.43) and return the selected configuration."""
    solver = milp_solver or _scipy_milp
    if solver is None or np is None:
        raise SelectionSolverError(
            f"Розв'язувач {SOLVER_NAME} недоступний: {_SCIPY_IMPORT_ERROR}"
        )

    # Stage 1: problem (2.42)-(2.43).
    stage1 = _run_milp(solver, problem, problem.objective)
    x = _binary_vector(stage1.x, problem)
    selected = x.index(1)
    objective_value = problem.scores[selected]
    _check_objective(stage1, objective_value, "1")

    # Stage 2: the same constraints plus sum_i F_i x_i <= F*; minimize sum_i (i-1) x_i.
    optimum = LinearConstraint(
        np.asarray([problem.objective], dtype=float), lb=-np.inf, ub=objective_value
    )
    order = tuple(float(index) for index in range(problem.size))
    stage2 = _run_milp(solver, problem, order, extra_constraints=[optimum])
    x_tie = _binary_vector(stage2.x, problem)
    tie_selected = x_tie.index(1)
    _check_objective(stage2, float(tie_selected), "2")
    tie_break_applied = False
    if tie_selected != selected and problem.scores[tie_selected] <= objective_value:
        x, selected, tie_break_applied = x_tie, tie_selected, True
        objective_value = problem.scores[selected]

    return SelectionResult(
        selected_index=selected,
        x=x,
        objective_value=objective_value,
        solver_objective=float(stage1.fun),
        solver=SOLVER_NAME,
        status=int(stage1.status),
        message=str(getattr(stage1, "message", "")),
        tie_break_applied=tie_break_applied,
    )


def select_configuration(
    scores: Sequence[Any],
    milp_solver: Optional[Callable[..., Any]] = None,
) -> SelectionResult:
    """Form problem (2.42)-(2.43) from the integral scores and solve it."""
    return solve_selection_problem(build_selection_problem(scores), milp_solver)


def _run_milp(
    solver: Callable[..., Any],
    problem: BinarySelectionProblem,
    objective: Sequence[float],
    extra_constraints: Sequence[Any] = (),
) -> Any:
    constraints = [
        LinearConstraint(
            np.asarray(problem.equality_matrix, dtype=float),
            lb=np.asarray(problem.equality_rhs, dtype=float),
            ub=np.asarray(problem.equality_rhs, dtype=float),
        ),
        *extra_constraints,
    ]
    try:
        result = solver(
            c=np.asarray(objective, dtype=float),
            constraints=constraints,
            integrality=np.asarray(problem.integrality, dtype=int),
            bounds=Bounds(
                np.asarray(problem.lower_bounds, dtype=float),
                np.asarray(problem.upper_bounds, dtype=float),
            ),
            options=dict(SOLVER_OPTIONS),
        )
    except Exception as exc:  # noqa: BLE001 - any solver failure is reported the same way
        raise SelectionSolverError(f"Помилка розв'язувача {SOLVER_NAME}: {exc}") from exc

    status = getattr(result, "status", None)
    if status != 0 or not getattr(result, "success", False) or getattr(result, "x", None) is None:
        reason = _MILP_STATUS.get(status, "невідомий статус")
        raise SelectionSolverError(
            "Розв'язувач не підтвердив оптимальний розв'язок задачі вибору конфігурації "
            f"(status={status}: {reason}; {getattr(result, 'message', '')})."
        )
    return result


def _binary_vector(raw_x: Any, problem: BinarySelectionProblem) -> Tuple[int, ...]:
    """Round the solver vector to {0, 1} and check constraints (2.43)."""
    values = [float(value) for value in raw_x]
    if len(values) != problem.size:
        raise SelectionSolverError(
            f"Розв'язувач повернув вектор довжини {len(values)} замість {problem.size}."
        )
    x = []
    for index, value in enumerate(values):
        rounded = round(value) if math.isfinite(value) else None
        if rounded not in (0, 1) or abs(value - rounded) > INTEGRALITY_TOLERANCE:
            raise SelectionSolverError(
                f"Порушено умову x_{index + 1} ∈ {{0, 1}}: x_{index + 1} = {value}."
            )
        x.append(int(rounded))
    if sum(x) != 1:
        raise SelectionSolverError(f"Порушено умову Σx_i = 1: Σx_i = {sum(x)}.")
    return tuple(x)


def _check_objective(result: Any, objective_value: float, stage: str) -> None:
    """The reported optimum must match x and the solver's dual bound."""
    reported = float(result.fun)
    if abs(reported - objective_value) > OBJECTIVE_TOLERANCE * max(1.0, abs(objective_value)):
        raise SelectionSolverError(
            f"Етап {stage}: значення цільової функції {reported} не відповідає "
            f"вектору x (ΣF_i·x_i = {objective_value})."
        )
    dual_bound = getattr(result, "mip_dual_bound", None)
    if dual_bound is not None and math.isfinite(float(dual_bound)):
        if reported - float(dual_bound) > OBJECTIVE_TOLERANCE * max(1.0, abs(reported)):
            raise SelectionSolverError(
                f"Етап {stage}: оптимальність не підтверджено (значення {reported}, "
                f"двоїста межа {dual_bound})."
            )
