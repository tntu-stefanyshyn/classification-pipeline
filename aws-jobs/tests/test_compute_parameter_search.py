import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

try:
    import optuna
    import numpy as np
    import pandas as pd
except ImportError as exc:
    raise unittest.SkipTest("Install aws-jobs/requirements.txt for parameter search tests") from exc


class ParameterSearchTests(unittest.TestCase):
    def search_module(self):
        from aws_jobs import hyperparameter_search
        return hyperparameter_search

    def test_search_returns_best_successful_parameters_and_skips_failed_trials(self):
        search = self.search_module()

        def evaluate(trial):
            c = trial.suggest_categorical("C", [0, 1, 10, 100])
            if c == 0:
                raise ValueError("invalid regularization")
            return {1: 0.5, 10: 0.9, 100: 0.7}[c]

        result = search.timed_search(evaluate, 10, seed=7, n_trials=20)
        self.assertEqual(result["parameters"], {"C": 10})
        self.assertEqual(result["bestScore"], 0.9)
        self.assertGreater(result["completedTrials"], 0)
        self.assertGreater(result["failedTrials"], 0)
        self.assertEqual(result["completedTrials"] + result["failedTrials"], 20)
        self.assertEqual(result["terminationReason"], "trial_limit")
        self.assertEqual(result["method"], "optuna.TPESampler")

    def test_timeout_preserves_checkpoint_and_terminates_the_slow_fit(self):
        search = self.search_module()
        with tempfile.TemporaryDirectory() as directory:
            escaped = Path(directory) / "escaped"
            fit_pid = Path(directory) / "fit.pid"

            def evaluate(trial):
                c = trial.suggest_float("C", 0.1, 10, log=True)
                if trial.number > 0:
                    fit_pid.write_text(str(os.getpid()))
                    time.sleep(5)
                    escaped.write_text("fit outlived timeout")
                return c

            start = time.monotonic()
            result = search.timed_search(evaluate, 2, seed=7,
                                         timeout_fallback={"path": []})
            self.assertLess(time.monotonic() - start, 4)
            self.assertAlmostEqual(result["parameters"]["C"], result["bestScore"])
            self.assertEqual(result["completedTrials"], 1)
            self.assertEqual(result["terminationReason"], "timeout")
            self.assertNotIn("fallbackReason", result)
            self.assertFalse(escaped.exists())
            import psutil
            self.assertTrue(fit_pid.exists())
            self.assertFalse(psutil.pid_exists(int(fit_pid.read_text())))

    def test_no_completed_trial_fails_explicitly_for_timeout_or_invalid_scores(self):
        search = self.search_module()

        def slow(_parameters):
            time.sleep(5)
            return 1.0

        for evaluate, budget in ((slow, 0.2), (lambda _: float("nan"), 10)):
            with self.subTest(budget=budget), self.assertRaisesRegex(
                ValueError, "HYPERPARAMETER_SEARCH_NO_SUCCESS"
            ):
                search.timed_search(evaluate, budget, n_trials=1)

    def test_invalid_budgets_are_rejected(self):
        search = self.search_module()
        for budget in (0, -1, float("nan"), float("inf")):
            with self.subTest(budget=budget), self.assertRaisesRegex(ValueError, "budget"):
                search.timed_search(lambda _: 1, budget)

    def test_timeout_without_a_completed_trial_returns_the_configured_fallback(self):
        search = self.search_module()
        fallback = {"path": [{"stage": "CLASSIFICATION", "technology": "SVM"}]}
        with tempfile.TemporaryDirectory() as directory:
            fit_pid = Path(directory) / "fit.pid"

            def slow(trial):
                fit_pid.write_text(str(os.getpid()))
                time.sleep(10)
                return 1.0

            started = time.monotonic()
            result = search.timed_search(slow, 2, seed=7, timeout_fallback=fallback)
            self.assertLess(time.monotonic() - started, 4)
            self.assertTrue(fit_pid.exists())
            import psutil
            self.assertFalse(psutil.pid_exists(int(fit_pid.read_text())))
        self.assertEqual(result["configuration"], fallback)
        self.assertEqual(result["fallbackReason"], "no_completed_trial")
        self.assertEqual(result["terminationReason"], "timeout")
        self.assertEqual(result["completedTrials"], 0)
        self.assertIsNone(result["bestScore"])
        self.assertIsNone(result["parameters"])
        self.assertEqual(result["seed"], 7)
        self.assertEqual(result["budgetSeconds"], 2)

    def test_fallback_does_not_hide_invalid_scores_when_the_trial_limit_is_reached(self):
        search = self.search_module()
        with self.assertRaisesRegex(ValueError, "HYPERPARAMETER_SEARCH_NO_SUCCESS"):
            search.timed_search(lambda _: float("nan"), 10, n_trials=1,
                                timeout_fallback={"path": []})

    def test_tpe_search_jointly_tunes_preprocessing_ica_pca_and_classifier(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs import parameter_space

        rng = np.random.default_rng(7)
        X = pd.DataFrame(rng.normal(size=(32, 4)))
        y = pd.Series(["a", "b"] * 16)
        path = [
            {"stage": "PREPROCESSING", "technology": "Normalize"},
            {"stage": "FEATURE_EXTRACTION", "technology": "ICA"},
            {"stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA"},
            {"stage": "CLASSIFICATION", "technology": "SVM"},
        ]
        study = optuna.create_study(sampler=optuna.samplers.TPESampler(seed=7))
        configurations = []
        for _ in range(5):
            trial = study.ask()
            selected = parameter_space.suggest_path(trial, path, 4, 20)
            settings = [worker._settings_to_dict(node["settings"]) for node in selected]
            self.assertIn("log", settings[0])
            self.assertIn("fun", settings[1])
            self.assertIn("n_components", settings[2])
            self.assertIn("c", settings[3])
            model = worker._build_pipeline("svm", settings[-1], selected[:-1])
            model.fit(X, y)
            self.assertEqual(len(model.predict(X.iloc[:2])), 2)
            configurations.append(settings)
            study.tell(trial, 0.5)
        self.assertNotEqual(configurations[0], configurations[1])

    def test_eeg_space_includes_csp_and_asr_with_valid_component_and_window_bounds(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs import parameter_space

        path = [
            {"stage": "PREPROCESSING", "technology": "CSP"},
            {"stage": "DATA_ENHANCEMENT", "technology": "ASR"},
            {"stage": "FEATURE_EXTRACTION", "technology": "ICA"},
            {"stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA"},
            {"stage": "CLASSIFICATION", "technology": "CNN"},
        ]
        trial = optuna.create_study().ask()
        selected = parameter_space.suggest_path(
            trial, path, 2048, 12,
            eeg_context={"channels": ["C3", "C4"], "sampling_rate_hz": 128,
                         "samples_per_epoch": 1024},
        )
        settings = [worker._settings_to_dict(node["settings"]) for node in selected]
        self.assertLessEqual(int(settings[0]["n_components"]), 2)
        if settings[0]["reg"] not in {"auto", "none", "oas", "ledoit_wolf"}:
            self.assertGreaterEqual(float(settings[0]["reg"]), 0)
            self.assertLessEqual(float(settings[0]["reg"]), 1)
        self.assertGreater(float(settings[1]["cutoff"]), 0)
        self.assertLessEqual(float(settings[1]["window_ms"]), 800)
        self.assertIn("learning_rate", settings[-1])
        # Before ASR, log applies to the CSP component power computed after ASR.
        self.assertIn(settings[0]["log"], {"true", "false"})

        csp_only = parameter_space.suggest_path(
            optuna.create_study().ask(), [path[0], path[-1]], 2048, 12,
            eeg_context={"channels": ["C3", "C4"], "sampling_rate_hz": 128,
                         "samples_per_epoch": 1024},
        )
        self.assertIn(worker._settings_to_dict(csp_only[0]["settings"])["log"], {"true", "false"})

    def test_nested_selection_refits_selected_path_without_outer_prediction_rows(self):
        from aws_jobs import compute_handler as worker
        search = self.search_module()
        rng = np.random.default_rng(5)
        X = pd.DataFrame(rng.normal(size=(40, 3)))
        X.iloc[32:] += 10000
        y = pd.Series(["a", "b"] * 20)
        nodes = [{"stage": "PREPROCESSING", "technology": "Normalize"}, {
            "stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA",
            "settings": [{"key": "n_components", "value": "2"}],
        }]
        fitted_rows, models = [], []
        from sklearn.preprocessing import StandardScaler
        fit, build = StandardScaler.fit, worker._build_pipeline

        def audited_fit(scaler, frame, *args, **kwargs):
            fitted_rows.append(set(frame.index))
            return fit(scaler, frame, *args, **kwargs)

        def build_model(*args):
            model = build(*args)
            models.append(model)
            return model

        def in_process(objective, budget, seed=0, **kwargs):
            with tempfile.TemporaryDirectory() as directory:
                return search._search(objective, Path(directory) / "checkpoint.json", budget,
                                      seed=seed, n_trials=3)

        with patch.object(search, "timed_search", side_effect=in_process), \
             patch.object(StandardScaler, "fit", audited_fit), \
             patch.object(worker, "_build_pipeline", side_effect=build_model):
            result = worker._compute_fold(
                1, np.arange(32), np.arange(32, 40), X, y, "svm",
                {"kernel": "linear"}, ["a", "b"], nodes, None, 7,
                search_options={"budget_seconds": 10, "metrics": {}},
            )
        self.assertEqual(len(fitted_rows), 10)  # 3 trials x 3 inner folds, plus refit.
        self.assertTrue(all(rows <= set(range(32)) for rows in fitted_rows))
        self.assertEqual(fitted_rows[-1], set(range(32)))
        self.assertTrue(all(len(rows) < 32 for rows in fitted_rows[:-1]))
        np.testing.assert_allclose(models[-1].steps[0][1].mean_, X.iloc[:32].mean())
        self.assertEqual(result["search"]["classifierParameters"], models[-1].steps[-1][1].get_params())
        self.assertEqual(result["prediction_count"], 8)

    def test_eeg_inner_splits_map_to_training_epochs_and_refit_the_selected_settings(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs.eeg import apply_csp
        search = self.search_module()
        rng = np.random.default_rng(7)
        signal = rng.normal(size=(16, 2, 64))
        labels = np.array(["a", "b"] * 8)
        signal[np.arange(16), np.arange(16) % 2] *= 3
        # Audit the real CSP fit/transform through a callback just like the EEG
        # loader. Its epoch indices must be mapped before any learned transform.
        calls = []

        def features(train, validation, y_train, candidate_path=None):
            calls.append((set(train), set(validation), list(y_train)))
            settings = worker._settings_to_dict(candidate_path[0].get("settings") or [])
            a, b, info = apply_csp(signal[train], y_train, signal[validation], settings)
            return a, b, {"steps": [info]}

        def in_process(objective, budget, seed=0, **kwargs):
            with tempfile.TemporaryDirectory() as directory:
                return search._search(objective, Path(directory) / "checkpoint.json", budget,
                                      seed=seed, n_trials=2)

        path = [{"stage": "PREPROCESSING", "technology": "CSP", "settings": [
            {"key": "n_components", "value": "2"},
        ]}, {"stage": "CLASSIFICATION", "technology": "SVM", "settings": [
            {"key": "kernel", "value": "linear"},
        ]}]
        y = pd.Series(labels)
        outer = np.array([1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14])
        holdout = np.array([0, 2, 13, 15])
        with patch.object(search, "timed_search", side_effect=in_process):
            result = worker._compute_fold(
                1, outer, holdout, y, y, "svm", {"kernel": "linear"}, ["a", "b"], [],
                features, 7, search_options={"budget_seconds": 10, "path": path,
                    "eeg_context": {"channels": ["C3", "C4"], "samples_per_epoch": 64}},
            )
        self.assertEqual(len(calls), 7)
        for train, validation, seen_labels in calls[:-1]:
            self.assertFalse(train & validation)
            self.assertEqual(train | validation, set(outer))
            self.assertEqual(sorted(seen_labels), sorted(y.iloc[list(train)]))
        self.assertEqual(calls[-1][:2], (set(outer), set(holdout)))
        selected = worker._settings_to_dict(result["search"]["configuration"]["path"][0]["settings"])
        self.assertEqual(result["metadata"]["steps"][0]["parameters"]["n_components"], int(selected["n_components"]))

    def test_real_dask_search_saves_fold_aligned_parameters_in_completed_report(self):
        import os
        from aws_jobs import compute_handler as worker
        rng = np.random.default_rng(7)
        frame = pd.DataFrame(rng.normal(size=(40, 3)), columns=["a", "b", "c"])
        frame.insert(0, "class", ["a", "b"] * 20)
        nodes = [{"stage": "PREPROCESSING", "technology": "Normalize"}, {
            "stage": "CLASSIFICATION", "technology": "SVM", "settings": [
                {"key": "kernel", "value": "linear"},
            ],
        }]
        with patch.object(worker, "_fetch_path_from_backend", return_value=(nodes, "file", {
            "folds": 2, "predictDataPercent": 20, "hyperOptimizationMinutesPerPipeline": 0.1,
        })), patch.object(worker, "_load_dataframe", return_value=frame), \
             patch.object(worker, "_emit"), patch.dict(os.environ, {
                 "COMPUTE_BACKEND_URL": "http://backend/graphql", "DASK_NUM_WORKERS": "2",
                 "DASK_SCHEDULER_ADDRESS": "",
             }):
            report = worker.run_compute({"pipelineId": "pipeline", "executionId": "1"})
        saved = json.loads(report["hyperparameterSearch"])
        self.assertEqual(saved["budgetSeconds"], 6)
        self.assertEqual(len(saved["folds"]), 2)
        for fold in saved["folds"]:
            self.assertEqual(fold["method"], "optuna.TPESampler")
            self.assertEqual(fold["budgetSeconds"], 3)
            self.assertGreater(fold["completedTrials"], 0)
            self.assertIn("C", fold["classifierParameters"])
            self.assertEqual(fold["configuration"]["path"][-1]["technology"], "SVM")
        self.assertEqual(report["predictionSampleCounts"], [8, 8])
        self.assertEqual(report["completedFoldCount"], 2)

    def test_real_dask_run_continues_with_configured_parameters_when_search_times_out(self):
        from aws_jobs import compute_handler as worker
        frame = pd.DataFrame(np.random.default_rng(7).normal(size=(40, 3)))
        frame.insert(0, "class", ["a", "b"] * 20)
        nodes = [{"stage": "PREPROCESSING", "technology": "Normalize"}, {
            "stage": "CLASSIFICATION", "technology": "SVM", "settings": [
                {"key": "kernel", "value": "linear"}, {"key": "c", "value": "7"},
            ],
        }]
        with patch.object(worker, "_fetch_path_from_backend", return_value=(nodes, "file", {
            "folds": 2, "predictDataPercent": 20,
            "hyperOptimizationMinutesPerPipeline": 0.0001,
        })), patch.object(worker, "_load_dataframe", return_value=frame), \
             patch.object(worker, "_emit"), patch.dict(os.environ, {
                 "COMPUTE_BACKEND_URL": "http://backend/graphql", "DASK_NUM_WORKERS": "2",
                 "DASK_SCHEDULER_ADDRESS": "",
             }):
            report = worker.run_compute({"pipelineId": "pipeline", "executionId": "1"})
        self.assertEqual(report["completedFoldCount"], 2)
        self.assertEqual(report["predictionSampleCounts"], [8, 8])
        self.assertEqual(len(report["accuracyScores"]), 2)
        saved = json.loads(report["hyperparameterSearch"])
        for fold in saved["folds"]:
            self.assertEqual(fold["terminationReason"], "timeout")
            self.assertEqual(fold["fallbackReason"], "no_completed_trial")
            self.assertEqual(fold["completedTrials"], 0)
            self.assertIsNone(fold["bestScore"])
            self.assertIsNone(fold["parameters"])
            self.assertEqual(fold["classifierParameters"]["C"], 7)
            self.assertEqual(fold["classifierParameters"]["kernel"], "linear")
            self.assertEqual(fold["configuration"]["path"][0], nodes[0])
            self.assertEqual(fold["configuration"]["innerFolds"], 3)

    def test_single_asr_reference_stays_in_every_inner_training_partition(self):
        from aws_jobs import compute_handler as worker
        search = self.search_module()
        rng = np.random.default_rng(17)
        signal = rng.normal(size=(16, 2, 1024)) * 1e-6
        frame = pd.DataFrame({
            "class": np.repeat(["a", "b"] * 8, 1024),
            "epoch_id": np.repeat(np.arange(16).astype(str), 1024),
            "sample": np.tile(np.arange(1024), 16), "sampling_rate_hz": 128,
            "asr_clean": np.repeat([1, 0, 0, 1] + [0] * 12, 1024),
            "C3": signal[:, 0].ravel(), "C4": signal[:, 1].ravel(),
        })
        path = [{"stage": "DATA_ENHANCEMENT", "technology": "ASR"}, {
            "stage": "CLASSIFICATION", "technology": "SVM", "settings": [
                {"key": "kernel", "value": "linear"},
            ],
        }]
        outer = np.arange(1, 13)  # epoch 0 is a tempting clean prediction epoch.
        holdout = np.array([0, 13, 14, 15])
        calibrations = []

        def asr(epochs, calibration, channels, sampling_rate, settings):
            # ASR itself is expensive and has separate real-library tests. Audit
            # its calibration boundary through the actual EEG loader here.
            np.testing.assert_array_equal(calibration, signal[3])
            calibrations.append(calibration)
            return epochs, {"parameters": {"cutoff": float(settings.get("cutoff", "20"))}}

        def in_process(objective, budget, seed=0, **kwargs):
            with tempfile.TemporaryDirectory() as directory:
                result = search._search(objective, Path(directory) / "checkpoint.json", budget,
                                        seed=seed, n_trials=2)
            self.assertEqual(result["completedTrials"], 2)
            return result

        with patch("aws_jobs.eeg.apply_asr", side_effect=asr), \
             patch.object(search, "timed_search", side_effect=in_process):
            y, features, context = worker._prepare_eeg_run(frame, path)
            result = worker._compute_fold(
                1, outer, holdout, y, y, "svm", {"kernel": "linear"}, ["a", "b"], [],
                features, 7, search_options={"budget_seconds": 10, "path": path, "eeg_context": context},
            )
        self.assertEqual(len(calibrations), 7)
        self.assertEqual(result["prediction_count"], 4)
        self.assertEqual(result["search"]["configuration"]["calibrationEpochIndex"], 3)

    def test_csp_then_asr_search_uses_the_evaluation_order_and_training_component_space(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs import eeg
        search = self.search_module()
        rng = np.random.default_rng(23)
        signal = rng.normal(size=(16, 3, 1024)) * 1e-6
        labels = np.array(["a", "b"] * 8)
        signal[labels == "b", 0] *= 3
        frame = pd.DataFrame({
            "class": np.repeat(labels, 1024),
            "epoch_id": np.repeat(np.arange(16).astype(str), 1024),
            "sample": np.tile(np.arange(1024), 16), "sampling_rate_hz": 128,
            "asr_clean": np.repeat([1, 0, 0, 1] + [0] * 12, 1024),
            **{name: signal[:, index].ravel() for index, name in enumerate(["C3", "C4", "Cz"])},
        })
        path = [
            {"stage": "PREPROCESSING", "technology": "CSP", "settings": [
                {"key": "n_components", "value": "2"}, {"key": "log", "value": "true"},
            ]},
            {"stage": "DATA_ENHANCEMENT", "technology": "ASR"},
            {"stage": "CLASSIFICATION", "technology": "SVM", "settings": [
                {"key": "kernel", "value": "linear"},
            ]},
        ]
        outer = np.arange(1, 13)  # epoch 0 is marked clean but held out.
        holdout = np.array([0, 13, 14, 15])
        rows = {signal[index].tobytes(): index for index in range(16)}
        real_csp, calls = eeg.apply_csp, []

        def csp(train, y_train, validation, settings, transform_into="average_power"):
            result = real_csp(train, y_train, validation, settings, transform_into)
            calls.append(("csp", [rows[epoch.tobytes()] for epoch in train], transform_into,
                          result[0]))
            return result

        def asr(signal_, calibration, channels, sampling_rate, settings):
            _, train_rows, transform_into, transformed = calls[-1]
            self.assertEqual(transform_into, "csp_space")
            self.assertEqual(signal_.ndim, 3)
            self.assertEqual(channels, [f"CSP{i}" for i in range(1, signal_.shape[1] + 1)])
            self.assertEqual(calibration.shape, signal_.shape[1:])
            # The calibration signal is the reference training epoch after the
            # CSP filters fitted on that same (inner or outer) training part.
            np.testing.assert_array_equal(calibration, transformed[train_rows.index(3)])
            calls.append(("asr",))
            return signal_, {"channels": channels, "parameters": {}}

        def in_process(objective, budget, seed=0, **kwargs):
            with tempfile.TemporaryDirectory() as directory:
                return search._search(objective, Path(directory) / "checkpoint.json", budget,
                                      seed=seed, n_trials=2)

        with patch("aws_jobs.eeg.apply_csp", side_effect=csp), \
             patch("aws_jobs.eeg.apply_asr", side_effect=asr), \
             patch.object(search, "timed_search", side_effect=in_process):
            y, features, context = worker._prepare_eeg_run(frame, path)
            result = worker._compute_fold(
                1, outer, holdout, y, y, "svm", {"kernel": "linear"}, ["a", "b"], [],
                features, 7, search_options={"budget_seconds": 10, "path": path,
                                             "eeg_context": context},
            )
        # 2 trials x 3 inner folds, plus the outer refit; always CSP then ASR.
        self.assertEqual([call[0] for call in calls], ["csp", "asr"] * 7)
        for call in calls[::2]:
            self.assertTrue(set(call[1]) <= set(outer))
            self.assertIn(3, call[1])
        self.assertEqual(set(calls[-2][1]), set(outer))
        self.assertEqual(result["metadata"]["order"], ["csp", "asr", "csp_power"])
        self.assertEqual(result["metadata"]["steps"][2]["output_shape"],
                         [result["metadata"]["steps"][0]["parameters"]["n_components"]])
        self.assertEqual(result["metadata"]["steps"][0]["parameters"]["transform_into"], "csp_space")
        selected = result["search"]["configuration"]["path"]
        self.assertEqual([node["technology"] for node in selected], ["CSP", "ASR", "SVM"])
        self.assertEqual(result["prediction_count"], 4)

    def test_wide_inputs_never_sample_dimensionally_invalid_unwhitened_ica(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs.parameter_space import suggest_path
        rng = np.random.default_rng(7)
        X, y = pd.DataFrame(rng.normal(size=(6, 20))), pd.Series(["a", "b"] * 3)
        path = [
            {"stage": "FEATURE_EXTRACTION", "technology": "ICA"},
            {"stage": "CLASSIFICATION", "technology": "SVM"},
        ]
        study = optuna.create_study(sampler=optuna.samplers.TPESampler(seed=7))
        for _ in range(15):
            trial = study.ask()
            selected = suggest_path(trial, path, 20, 6)
            settings = [worker._settings_to_dict(node["settings"]) for node in selected]
            model = worker._build_pipeline("svm", settings[-1], selected[:-1])
            model.fit(X, y)
            self.assertEqual(len(model.predict(X.iloc[:1])), 1)
            study.tell(trial, 0.5)

    def test_numeric_csp_regularization_is_sampled_and_used_by_the_real_transformer(self):
        from aws_jobs import compute_handler as worker
        from aws_jobs.eeg import apply_csp
        from aws_jobs.parameter_space import suggest_path
        trial = optuna.trial.FixedTrial({
            "0:csp.n_components": 2, "0:csp.reg": "numeric", "0:csp.reg.value": 0.25,
            "0:csp.log": True, "0:csp.cov_est": "concat", "0:csp.norm_trace": False,
        })
        selected = suggest_path(trial, [{"stage": "PREPROCESSING", "technology": "CSP"}],
                                2, 10, eeg_context={"channels": ["C3", "C4"]})
        settings = worker._settings_to_dict(selected[0]["settings"])
        signal = np.random.default_rng(7).normal(size=(12, 2, 64))
        train, validation, metadata = apply_csp(signal[:10], ["a", "b"] * 5, signal[10:], settings)
        self.assertEqual(metadata["parameters"]["reg"], 0.25)
        self.assertTrue(np.isfinite(train).all())
        self.assertEqual(validation.shape, (2, 2))


if __name__ == "__main__":
    unittest.main()
