import importlib.util
import io
import unittest
from unittest.mock import patch

from module_loader import load_optimization_handler

# optimize() solves the selection problem with scipy.optimize.milp.
requires_scipy = unittest.skipUnless(
    importlib.util.find_spec("scipy") is not None,
    "Install aws-jobs/requirements.txt for optimization solver tests",
)


class OptimizationHandlerTests(unittest.TestCase):
    def test_ntps_full_run_time_with_recorded_fold_count(self):
        module = load_optimization_handler()
        self.assertAlmostEqual(
            module._compute_ntps(
                {"duration": 116.06182432174683, "sampleCount": 840050, "completedFoldCount": 2}
            ),
            0.00006908030731608048,
        )
        self.assertIsNone(
            module._compute_ntps(
                {"duration": 116.06182432174683, "sampleCount": 840050, "completedFoldCount": 0}
            )
        )
        self.assertEqual(module._compute_ntps({"duration": 10, "sampleCount": 100}), 0.1)

    def test_load_payload_normalizes_required_fields(self):
        module = load_optimization_handler()

        with patch.object(module.sys, "stdin", io.StringIO("")), patch.dict(
            module.os.environ,
            {
                "OPTIMIZATION_PAYLOAD_JSON": (
                    '{"backend_url":" http://backend/graphql ",'
                    '"experimentId":" exp-1 ",'
                    '"backend_token":" svc-token ",'
                    '"hyper_optimization_minutes_per_pipeline":"0"}'
                )
            },
            clear=False,
        ):
            payload = module._load_payload()

        self.assertEqual(
            payload,
            {
                "backend_url": "http://backend/graphql",
                "experimentId": "exp-1",
                "backend_token": "svc-token",
                "hyper_optimization_minutes_per_pipeline": 30,
            },
        )

    def test_load_payload_rejects_missing_required_params(self):
        module = load_optimization_handler()

        with patch.object(
            module.sys,
            "stdin",
            io.StringIO('{"experimentId":"exp-1","backend_url":"   "}'),
        ):
            with self.assertRaises(ValueError) as error:
                module._load_payload()

        self.assertEqual(str(error.exception), "MISSING_PARAMS")

    def test_flatten_numeric_collects_nested_numeric_values(self):
        module = load_optimization_handler()

        result = module._flatten_numeric(
            {
                "values": [
                    1,
                    "2.5",
                    "bad",
                    None,
                    {
                        "scores": [
                            3,
                            float("inf"),
                            {"nested": [4, "nan", -1]},
                        ]
                    },
                ]
            }
        )

        self.assertEqual(result, [1.0, 2.5, 3.0, 4.0, -1.0])

    def test_min_max_normalize_returns_zeroes_for_flat_values(self):
        module = load_optimization_handler()

        self.assertEqual(module._min_max_normalize([5.0, 5.0, 5.0]), [0.0, 0.0, 0.0])

    @requires_scipy
    def test_optimize_prefers_pipeline_with_lower_ntps(self):
        module = load_optimization_handler()
        payload = {
            "backend_url": "http://backend/graphql",
            "experimentId": "exp-1",
            "backend_token": "svc-token",
            "hyper_optimization_minutes_per_pipeline": 7,
        }
        pipeline_updates = []
        experiment_updates = []

        graphql_responses = [
            {
                "experiment": {
                    "graph": {
                        "settings": {
                            "metrics": {
                                "accuracy": 0,
                                "f1": 0,
                                "rocAuc": 0,
                                "ntps": 1,
                            }
                        }
                    }
                }
            },
            {
                "pipelines": [
                    {
                        "_id": "pipe-slow",
                        "status": "completed",
                        "computingResult": {
                            "accuracyScores": [0.8],
                            "f1Scores": [0.8],
                            "rocAucScores": [0.8],
                            "sampleCount": 10,
                            "duration": 0.25,
                            "cvDuration": None,
                            "completedFoldCount": None,
                        },
                    },
                    {
                        "_id": "pipe-fast",
                        "status": "completed",
                        "computingResult": {
                            "accuracyScores": [0.8],
                            "f1Scores": [0.8],
                            "rocAucScores": [0.8],
                            "sampleCount": 1000,
                            "duration": 150,
                            "cvDuration": 120,
                            "completedFoldCount": 5,
                        },
                    },
                ]
            },
        ]

        with patch.object(module, "graphqlRequest", side_effect=graphql_responses), patch.object(
            module, "_emit"
        ), patch.object(
            module, "_min_max_normalize", wraps=module._min_max_normalize
        ) as normalize, patch.object(
            module,
            "_update_pipeline_optimization",
            side_effect=lambda *args, **kwargs: pipeline_updates.append((args, kwargs)),
        ), patch.object(
            module,
            "_update_experiment_optimization",
            side_effect=lambda *args, **kwargs: experiment_updates.append((args, kwargs)),
        ):
            module.optimize(payload)

        self.assertEqual(normalize.call_args_list[-1].args[0], [0.025, 0.024])
        self.assertEqual(len(pipeline_updates), 2)
        self.assertEqual(pipeline_updates[0][0][1], "pipe-slow")
        self.assertEqual(pipeline_updates[0][0][2], 1.0)
        self.assertEqual(pipeline_updates[1][0][1], "pipe-fast")
        self.assertEqual(pipeline_updates[1][0][2], 0.0)
        self.assertEqual(
            experiment_updates,
            [
                (
                    ("http://backend/graphql", "exp-1", "pipe-fast", 0.0),
                    {"token": "svc-token"},
                )
            ],
        )

    @requires_scipy
    def test_optimize_ignores_older_runs_of_a_path_after_a_rerun(self):
        # The old run may be in the same queue as the re-run or in the other one.
        for old_queue in ("cloud", "local"):
            with self.subTest(old_queue=old_queue):
                self._check_latest_run_wins(old_queue)

    def _check_latest_run_wins(self, old_queue):
        module = load_optimization_handler()
        payload = {
            "backend_url": "http://backend/graphql",
            "experimentId": "exp-1",
            "backend_token": "svc-token",
            "hyper_optimization_minutes_per_pipeline": 7,
        }
        pipeline_updates = []
        experiment_updates = []

        def run(run_id, path, created_at, duration, queue="cloud"):
            return {
                "_id": run_id,
                "status": "completed",
                "queue": queue,
                "createdAt": created_at,
                "pathNodeIds": path,
                "computingResult": {
                    "accuracyScores": [0.8],
                    "f1Scores": [0.8],
                    "rocAucScores": [0.8],
                    "sampleCount": 10,
                    "duration": duration,
                },
            }

        graphql_responses = [
            {
                "experiment": {
                    "graph": {
                        "settings": {
                            "metrics": {"accuracy": 0, "f1": 0, "rocAuc": 0, "ntps": 1}
                        }
                    }
                }
            },
            {
                "pipelines": [
                    # The old run of path A is the fastest of all and would win if it still counted.
                    run("a-old", ["a"], "2026-01-01T10:00:00Z", 10, old_queue),
                    run("a-new", ["a"], "2026-01-02T10:00:00Z", 40),
                    run("b", ["b"], "2026-01-01T10:00:00Z", 50),
                ]
            },
        ]

        with patch.object(module, "graphqlRequest", side_effect=graphql_responses), patch.object(
            module, "_emit"
        ), patch.object(
            module,
            "_update_pipeline_optimization",
            side_effect=lambda *args, **kwargs: pipeline_updates.append((args, kwargs)),
        ), patch.object(
            module,
            "_update_experiment_optimization",
            side_effect=lambda *args, **kwargs: experiment_updates.append((args, kwargs)),
        ):
            module.optimize(payload)

        self.assertEqual([update[0][1] for update in pipeline_updates], ["a-new", "b"])
        self.assertEqual(experiment_updates[0][0][2], "a-new")

    @requires_scipy
    def test_optimize_updates_pipeline_scores_and_best_pipeline(self):
        module = load_optimization_handler()
        payload = {
            "backend_url": "http://backend/graphql",
            "experimentId": "exp-1",
            "backend_token": "svc-token",
            "hyper_optimization_minutes_per_pipeline": 7,
        }
        emits = []
        pipeline_updates = []
        experiment_updates = []

        graphql_responses = [
            {
                "experiment": {
                    "graph": {
                        "settings": {
                            "metrics": {
                                "accuracy": 1,
                                "f1": 0,
                                "rocAuc": 0,
                                "ntps": 0,
                            }
                        }
                    }
                }
            },
            {
                "pipelines": [
                    {
                        "_id": "pipe-best",
                        "status": "completed",
                        "pathNodeIds": ["a"],
                        "computingResult": {
                            "accuracyScores": [0.9],
                            "f1Scores": [0.5],
                            "rocAucScores": [0.6],
                            "sampleCount": 4,
                            "duration": 12,
                        },
                    },
                    {
                        "_id": "pipe-worse",
                        "status": "completed",
                        "pathNodeIds": ["b"],
                        "computingResult": {
                            "accuracyScores": [0.5],
                            "f1Scores": [0.9],
                            "rocAucScores": [0.8],
                            "sampleCount": 4,
                            "duration": 8,
                        },
                    },
                    {
                        "_id": "pipe-running",
                        "status": "running",
                        "computingResult": {},
                    },
                ]
            },
        ]

        with patch.object(
            module,
            "graphqlRequest",
            side_effect=graphql_responses,
        ), patch.object(
            module,
            "_emit",
            side_effect=lambda *args, **kwargs: emits.append((args, kwargs)),
        ), patch.object(
            module,
            "_update_pipeline_optimization",
            side_effect=lambda *args, **kwargs: pipeline_updates.append((args, kwargs)),
        ), patch.object(
            module,
            "_update_experiment_optimization",
            side_effect=lambda *args, **kwargs: experiment_updates.append((args, kwargs)),
        ):
            module.optimize(payload)

        self.assertEqual(len(pipeline_updates), 2)
        self.assertEqual(pipeline_updates[0][0][1], "pipe-best")
        self.assertEqual(pipeline_updates[0][0][2], 0.0)
        self.assertEqual(pipeline_updates[1][0][1], "pipe-worse")
        self.assertEqual(pipeline_updates[1][0][2], 1.0)
        self.assertEqual(
            experiment_updates,
            [
                (
                    (
                        "http://backend/graphql",
                        "exp-1",
                        "pipe-best",
                        0.0,
                    ),
                    {"token": "svc-token"},
                )
            ],
        )
        last_emit = emits[-1]
        self.assertEqual(last_emit[1]["status"], "completed")
        self.assertEqual(last_emit[1]["progress"], 100)

    def test_optimize_raises_when_completed_pipelines_have_no_valid_results(self):
        module = load_optimization_handler()
        payload = {
            "backend_url": "http://backend/graphql",
            "experimentId": "exp-1",
            "backend_token": "svc-token",
            "hyper_optimization_minutes_per_pipeline": 5,
        }
        graphql_responses = [
            {
                "experiment": {
                    "graph": {
                        "settings": {
                            "metrics": {
                                "accuracy": 1,
                                "f1": 1,
                                "rocAuc": 1,
                                "ntps": 1,
                            }
                        }
                    }
                }
            },
            {
                "pipelines": [
                    {
                        "_id": "pipe-empty",
                        "status": "completed",
                        "computingResult": {
                            "accuracyScores": [],
                            "f1Scores": [0.8],
                            "rocAucScores": [0.7],
                            "sampleCount": 5,
                            "duration": 3,
                        },
                    },
                    {
                        "_id": "pipe-zero-samples",
                        "status": "completed",
                        "computingResult": {
                            "accuracyScores": [0.9],
                            "f1Scores": [0.8],
                            "rocAucScores": [0.7],
                            "sampleCount": 0,
                            "duration": 3,
                        },
                    },
                ]
            },
        ]

        with patch.object(module, "graphqlRequest", side_effect=graphql_responses), patch.object(
            module, "_emit"
        ):
            with self.assertRaises(ValueError) as error:
                module.optimize(payload)

        self.assertIn(
            "Немає завершених конвеєрів з валідними результатами для оптимізації.",
            str(error.exception),
        )

    def test_main_emits_failed_status_and_exits(self):
        module = load_optimization_handler()
        payload = {
            "backend_url": "http://backend/graphql",
            "experimentId": "exp-1",
            "backend_token": "svc-token",
            "hyper_optimization_minutes_per_pipeline": 5,
        }
        emits = []

        with patch.object(module, "_load_payload", return_value=payload), patch.object(
            module, "optimize", side_effect=ValueError("broken optimization")
        ), patch.object(
            module,
            "_emit",
            side_effect=lambda *args, **kwargs: emits.append((args, kwargs)),
        ):
            with self.assertRaises(SystemExit) as error:
                module.main()

        self.assertEqual(error.exception.code, 1)
        self.assertEqual(len(emits), 1)
        self.assertEqual(emits[0][0][0], "http://backend/graphql")
        self.assertEqual(emits[0][0][1], "exp-1")
        self.assertEqual(emits[0][1]["status"], "failed")
        self.assertIn("broken optimization", emits[0][1]["message"])


if __name__ == "__main__":
    unittest.main()
