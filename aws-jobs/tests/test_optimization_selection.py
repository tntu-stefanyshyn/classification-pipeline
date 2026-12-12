import itertools
import math
import random
import unittest
from types import SimpleNamespace
from unittest.mock import patch

try:
    import numpy as np
    from scipy.optimize import milp
except ImportError as exc:  # pragma: no cover - depends on environment
    raise unittest.SkipTest(
        "Install aws-jobs/requirements.txt for optimization solver tests"
    ) from exc

from module_loader import load_configuration_selection, load_optimization_handler


def legacy_linear_search(scores):
    """Selection of the previous implementation: first index with the smallest score."""
    best = None
    for index, score in enumerate(scores):
        if best is None or score < best[1]:
            best = (index, score)
    return best


def solved(x, fun, status=0, success=True, dual_bound=None):
    return SimpleNamespace(
        x=np.asarray(x, dtype=float),
        fun=fun,
        status=status,
        success=success,
        message="stub",
        mip_dual_bound=fun if dual_bound is None else dual_bound,
    )


class SelectionProblemTests(unittest.TestCase):
    def setUp(self):
        self.module = load_configuration_selection()

    def test_single_configuration(self):
        result = self.module.select_configuration([0.37])

        self.assertEqual(result.selected_index, 0)
        self.assertEqual(result.x, (1,))
        self.assertEqual(result.objective_value, 0.37)
        self.assertEqual(result.status, 0)
        self.assertFalse(result.tie_break_applied)

    def test_several_configurations_with_different_scores(self):
        scores = [0.8, 0.15, 0.6, 1.2]

        result = self.module.select_configuration(scores)

        self.assertEqual(result.selected_index, 1)
        self.assertEqual(result.x, (0, 1, 0, 0))
        self.assertEqual(result.objective_value, 0.15)
        self.assertAlmostEqual(result.solver_objective, 0.15)

    def test_equal_minimal_scores_select_first_listed(self):
        scores = [0.9, 0.2, 0.5, 0.2, 0.2]

        results = [self.module.select_configuration(scores) for _ in range(5)]

        for result in results:
            self.assertEqual(result.selected_index, 1)
            self.assertEqual(result.x, (0, 1, 0, 0, 0))
            self.assertEqual(result.objective_value, 0.2)

    def test_equal_scores_of_all_configurations_select_first(self):
        result = self.module.select_configuration([0.0] * 6)

        self.assertEqual(result.selected_index, 0)
        self.assertEqual(result.x, (1, 0, 0, 0, 0, 0))
        self.assertEqual(result.objective_value, 0.0)

    def test_empty_set_of_configurations(self):
        with self.assertRaises(self.module.SelectionInputError) as error:
            self.module.select_configuration([])
        self.assertIn("порожня", str(error.exception))

    def test_invalid_input(self):
        for scores in (
            [0.1, float("nan")],
            [float("inf")],
            [0.1, "0.2"],
            [None],
            [True, 0.5],
            "0.1",
            None,
            {0: 0.1},
        ):
            with self.subTest(scores=scores):
                with self.assertRaises(self.module.SelectionInputError):
                    self.module.select_configuration(scores)

    def test_problem_matrix_form(self):
        problem = self.module.build_selection_problem([3, 1.5, 2])

        self.assertEqual(problem.size, 3)
        self.assertEqual(problem.objective, (3.0, 1.5, 2.0))
        self.assertEqual(problem.equality_matrix, ((1.0, 1.0, 1.0),))
        self.assertEqual(problem.equality_rhs, (1.0,))
        self.assertEqual(problem.lower_bounds, (0.0, 0.0, 0.0))
        self.assertEqual(problem.upper_bounds, (1.0, 1.0, 1.0))
        self.assertEqual(problem.integrality, (1, 1, 1))

    def test_solver_receives_formulas_2_42_and_2_43(self):
        scores = [0.4, 0.1, 0.7]
        calls = []

        def spy(**kwargs):
            calls.append(kwargs)
            return milp(**kwargs)

        result = self.module.select_configuration(scores, milp_solver=spy)

        self.assertEqual(len(calls), 2)
        stage1 = calls[0]
        np.testing.assert_array_equal(stage1["c"], scores)
        np.testing.assert_array_equal(stage1["integrality"], [1, 1, 1])
        np.testing.assert_array_equal(stage1["bounds"].lb, [0, 0, 0])
        np.testing.assert_array_equal(stage1["bounds"].ub, [1, 1, 1])
        (equality,) = stage1["constraints"]
        np.testing.assert_array_equal(equality.A, [[1, 1, 1]])
        np.testing.assert_array_equal(equality.lb, [1])
        np.testing.assert_array_equal(equality.ub, [1])
        self.assertEqual(stage1["options"]["mip_rel_gap"], 0.0)
        # Stage 2 keeps the optimum of (2.42) as a constraint.
        _, optimum = calls[1]["constraints"]
        np.testing.assert_array_equal(optimum.A, [scores])
        self.assertEqual(float(np.asarray(optimum.ub).ravel()[0]), 0.1)
        self.assertEqual(result.selected_index, 1)

    def test_result_matches_mathematical_formulation(self):
        rng = random.Random(42)
        for m in range(1, 9):
            scores = [round(rng.uniform(0, 4), rng.choice([1, 2, 6])) for _ in range(m)]
            with self.subTest(scores=scores):
                result = self.module.select_configuration(scores)
                x = result.x
                # Constraints (2.43).
                self.assertTrue(all(value in (0, 1) for value in x))
                self.assertEqual(sum(x), 1)
                self.assertEqual(x[result.selected_index], 1)
                # Objective (2.42) equals the reported optimum.
                objective = sum(f * xi for f, xi in zip(scores, x))
                self.assertEqual(objective, result.objective_value)
                # Full enumeration of the admissible binary vectors.
                feasible = [
                    vector
                    for vector in itertools.product((0, 1), repeat=m)
                    if sum(vector) == 1
                ]
                enumerated = min(
                    sum(f * xi for f, xi in zip(scores, vector)) for vector in feasible
                )
                self.assertEqual(result.objective_value, enumerated)

    def test_optimal_value_equals_previous_implementation(self):
        rng = random.Random(2026)
        for _ in range(200):
            m = rng.randint(1, 40)
            # Rounding produces many equal scores.
            scores = [round(rng.uniform(0, 3), rng.choice([0, 1, 3, 12])) for _ in range(m)]
            legacy_index, legacy_value = legacy_linear_search(scores)

            result = self.module.select_configuration(scores)

            self.assertEqual(result.objective_value, legacy_value)
            self.assertEqual(result.selected_index, legacy_index)

    def test_solver_exception(self):
        def broken(**_kwargs):
            raise RuntimeError("HiGHS crashed")

        with self.assertRaises(self.module.SelectionSolverError) as error:
            self.module.select_configuration([0.1, 0.2], milp_solver=broken)
        self.assertIn("HiGHS crashed", str(error.exception))

    def test_solver_without_confirmed_optimum(self):
        for status in (1, 2, 3, 4):
            with self.subTest(status=status):
                stub = lambda **_kwargs: solved([1, 0], 0.1, status=status, success=False)
                with self.assertRaises(self.module.SelectionSolverError) as error:
                    self.module.select_configuration([0.1, 0.2], milp_solver=stub)
                self.assertIn(f"status={status}", str(error.exception))

        missing_x = lambda **_kwargs: SimpleNamespace(
            x=None, fun=None, status=0, success=True, message="no x"
        )
        with self.assertRaises(self.module.SelectionSolverError):
            self.module.select_configuration([0.1, 0.2], milp_solver=missing_x)

    def test_solver_solution_violating_constraints(self):
        cases = {
            "non-binary": solved([0.5, 0.5], 0.15),
            "sum != 1": solved([1, 1], 0.3),
            "all zero": solved([0, 0], 0.0),
            "wrong length": solved([1], 0.1),
            "nan": solved([float("nan"), 1], 0.2),
        }
        for name, response in cases.items():
            with self.subTest(case=name):
                with self.assertRaises(self.module.SelectionSolverError):
                    self.module.select_configuration(
                        [0.1, 0.2], milp_solver=lambda **_kwargs: response
                    )

    def test_solver_objective_inconsistent_with_vector(self):
        stub = lambda **_kwargs: solved([0, 1], 0.1)
        with self.assertRaises(self.module.SelectionSolverError):
            self.module.select_configuration([0.1, 0.2], milp_solver=stub)

    def test_unproven_optimality_gap(self):
        stub = lambda **_kwargs: solved([1, 0], 0.1, dual_bound=0.05)
        with self.assertRaises(self.module.SelectionSolverError) as error:
            self.module.select_configuration([0.1, 0.2], milp_solver=stub)
        self.assertIn("двоїста межа", str(error.exception))

    def test_tie_break_never_worsens_main_criterion(self):
        # Stage 2 reports a configuration with a larger score (e.g. accepted within
        # the solver's feasibility tolerance); the stage-1 optimum must be kept.
        responses = iter([solved([0, 1, 0], 0.1), solved([1, 0, 0], 0.0)])
        result = self.module.select_configuration(
            [0.1000001, 0.1, 0.3], milp_solver=lambda **_kwargs: next(responses)
        )

        self.assertEqual(result.selected_index, 1)
        self.assertEqual(result.objective_value, 0.1)
        self.assertFalse(result.tie_break_applied)

    def test_missing_scipy_is_reported_as_solver_error(self):
        with patch.object(self.module, "_scipy_milp", None):
            with self.assertRaises(self.module.SelectionSolverError):
                self.module.select_configuration([0.1])


class OptimizationHandlerSelectionTests(unittest.TestCase):
    PAYLOAD = {
        "backend_url": "http://backend/graphql",
        "experimentId": "exp-1",
        "backend_token": "svc-token",
        "hyper_optimization_minutes_per_pipeline": 5,
    }

    @staticmethod
    def _pipeline(pipeline_id, accuracy, f1, roc, duration):
        return {
            "_id": pipeline_id,
            "status": "completed",
            "pathNodeIds": [pipeline_id],
            "computingResult": {
                "accuracyScores": accuracy,
                "f1Scores": f1,
                "rocAucScores": roc,
                "sampleCount": 10,
                "duration": duration,
            },
        }

    def _run(self, module, weights, pipelines):
        pipeline_updates = []
        experiment_updates = []
        responses = [
            {"experiment": {"graph": {"settings": {"metrics": weights}}}},
            {"pipelines": pipelines},
        ]
        with patch.object(module, "graphqlRequest", side_effect=responses), patch.object(
            module, "_emit"
        ), patch.object(
            module,
            "_update_pipeline_optimization",
            side_effect=lambda *args, **kwargs: pipeline_updates.append(args),
        ), patch.object(
            module,
            "_update_experiment_optimization",
            side_effect=lambda *args, **kwargs: experiment_updates.append(args),
        ):
            module.optimize(dict(self.PAYLOAD))
        return pipeline_updates, experiment_updates

    def test_integral_scores_follow_the_evaluation_model(self):
        module = load_optimization_handler()
        parsed = [
            {"pipelineId": "a", "metrics": {"accuracy": 0.9, "f1": 0.5, "rocAuc": 0.7, "ntps": 0.2}},
            {"pipelineId": "b", "metrics": {"accuracy": 0.5, "f1": 0.9, "rocAuc": 0.6, "ntps": 0.1}},
            {"pipelineId": "c", "metrics": {"accuracy": 0.7, "f1": 0.7, "rocAuc": 0.8, "ntps": 0.4}},
        ]
        weights = {"accuracy": 0.4, "f1": 0.3, "rocAuc": 0.2, "ntps": 0.1}

        scores = module.compute_integral_scores(parsed, weights)

        expected = []
        norm = {
            metric: module._min_max_normalize([p["metrics"][metric] for p in parsed])
            for metric in ("accuracy", "f1", "rocAuc", "ntps")
        }
        for i in range(3):
            expected.append(
                0.4 * (1.0 - norm["accuracy"][i])
                + 0.3 * (1.0 - norm["f1"][i])
                + 0.2 * (1.0 - norm["rocAuc"][i])
                + 0.1 * norm["ntps"][i]
            )
        self.assertEqual(scores, expected)

    def test_optimize_matches_previous_selection(self):
        module = load_optimization_handler()
        rng = random.Random(7)
        for _ in range(25):
            pipelines = [
                self._pipeline(
                    f"p{i}",
                    [round(rng.uniform(0.5, 1), 1) for _ in range(3)],
                    [round(rng.uniform(0.5, 1), 1) for _ in range(3)],
                    [round(rng.uniform(0.5, 1), 1) for _ in range(3)],
                    rng.choice([1, 2, 3]),
                )
                for i in range(rng.randint(1, 8))
            ]
            weights = {k: rng.choice([0, 0.5, 1]) for k in ("accuracy", "f1", "rocAuc", "ntps")}

            pipeline_updates, experiment_updates = self._run(module, weights, pipelines)

            scores = [update[2] for update in pipeline_updates]
            legacy_index, legacy_value = legacy_linear_search(scores)
            self.assertEqual(
                experiment_updates,
                [("http://backend/graphql", "exp-1", f"p{legacy_index}", legacy_value)],
            )

    def test_optimize_with_equal_scores_selects_first_pipeline(self):
        module = load_optimization_handler()
        pipelines = [
            self._pipeline(name, [0.8], [0.8], [0.8], 2) for name in ("first", "second", "third")
        ]

        _, experiment_updates = self._run(
            module, {"accuracy": 1, "f1": 1, "rocAuc": 1, "ntps": 1}, pipelines
        )

        self.assertEqual(experiment_updates[0][2], "first")
        # Flat metrics normalize to 0, so F = 1 + 1 + 1 + 0 for every pipeline.
        self.assertEqual(experiment_updates[0][3], 3.0)

    def test_optimize_does_not_report_best_pipeline_when_solver_fails(self):
        module = load_optimization_handler()
        pipelines = [self._pipeline("a", [0.8], [0.8], [0.8], 2)]

        def failing(_scores):
            raise module_selection.SelectionSolverError("no optimum")

        module_selection = load_configuration_selection()
        with patch.object(module, "select_configuration", side_effect=failing):
            with self.assertRaises(RuntimeError) as error:
                self._run(module, {"accuracy": 1, "f1": 0, "rocAuc": 0, "ntps": 0}, pipelines)
        self.assertIn("no optimum", str(error.exception))

    def test_main_reports_solver_failure(self):
        module = load_optimization_handler()
        emits = []
        with patch.object(module, "_load_payload", return_value=dict(self.PAYLOAD)), patch.object(
            module, "select_configuration", side_effect=RuntimeError("status=1")
        ), patch.object(
            module,
            "graphqlRequest",
            side_effect=[
                {"experiment": {"graph": {"settings": {"metrics": {"accuracy": 1}}}}},
                {"pipelines": [self._pipeline("a", [0.8], [0.8], [0.8], 2)]},
            ],
        ), patch.object(module, "_update_pipeline_optimization"), patch.object(
            module, "_update_experiment_optimization"
        ) as experiment_update, patch.object(
            module, "_emit", side_effect=lambda *args, **kwargs: emits.append(kwargs)
        ):
            with self.assertRaises(SystemExit):
                module.main()

        experiment_update.assert_not_called()
        self.assertEqual(emits[-1]["status"], "failed")
        self.assertIn("status=1", emits[-1]["message"])


if __name__ == "__main__":
    unittest.main()
