import json
import pickle
import unittest
from unittest.mock import patch

try:
    import cloudpickle
    import numpy as np
    import optuna
    import pandas as pd
    import torch
    from sklearn.base import clone
except ImportError as exc:
    raise unittest.SkipTest("Install aws-jobs/requirements.txt for CNN tests") from exc

from aws_jobs import compute_handler as worker
from aws_jobs import parameter_space
from aws_jobs.cnn import TemporalConvClassifier, TemporalConvNet
from aws_jobs.windows import WindowedRecordings


def node(stage, technology, **settings):
    return {"stage": stage, "technology": technology,
            "settings": [{"key": key, "value": str(value)} for key, value in settings.items()]}


CSP = node("PREPROCESSING", "CSP", n_components=2)
ASR = node("DATA_ENHANCEMENT", "ASR", window_ms=500, cutoff=20)
ICA = node("FEATURE_EXTRACTION", "ICA", n_components=2, random_state=0)
PCA = node("DIMENSIONALITY_REDUCTION", "PCA", n_components=2)
CNN = node("CLASSIFICATION", "CNN", filters=4, kernel_size=5, epochs=2, batch_size=16)


def ramps(count, seed, samples=60):
    """Rising and falling ramps. Class "down" is class "up" read backwards in time."""
    rng = np.random.default_rng(seed)
    phase = rng.integers(0, 20, size=(count, 1, 1))
    up = ((np.arange(samples) + phase) % 20) / 10 - 1 + rng.normal(0, 0.1, (count, 2, samples))
    return np.concatenate((up, up[:, :, ::-1])), np.array(["up"] * count + ["down"] * count)


def recordings(rows=3000, channels=4, seed=0):
    """A CSV like merged_output.csv: one continuous recording per class, no epochs."""
    rng = np.random.default_rng(seed)
    parts = []
    for label, frequency in (("a", 6), ("b", 11), ("c", 19)):
        time = np.arange(rows) / 200
        source = np.sin(2 * np.pi * frequency * time)[:, None] * rng.normal(size=channels)
        frame = pd.DataFrame(source + rng.normal(0, 0.5, (rows, channels)),
                             columns=[f"C{index}" for index in range(channels)])
        frame.insert(0, "class_label", label)
        parts.append(frame)
    return pd.concat(parts, ignore_index=True)


SETTINGS = {"folds": 2, "predictDataPercent": 20, "windowSamples": 100,
            "windowGapSamples": 50, "samplingRateHz": 200}


class TemporalConvClassifierTests(unittest.TestCase):
    def test_convolution_matches_formula_2_14_and_returns_t_minus_f_plus_1_samples(self):
        net = TemporalConvNet(channels=3, samples=50, classes=2, filters=4, kernel_size=7,
                              dropout=0.0)
        signal = np.random.default_rng(1).normal(size=(3, 50)).astype(np.float32)
        with torch.no_grad():
            maps = net.feature_maps(torch.from_numpy(signal[None]))[0].numpy()
        self.assertEqual(maps.shape, (4, 50 - 7 + 1))
        weights = net.convolution.weight.detach().numpy()
        bias = net.convolution.bias.detach().numpy()
        expected = np.array([[max(0.0, (weights[k] * signal[:, t:t + 7]).sum() + bias[k])
                              for t in range(44)] for k in range(4)])
        np.testing.assert_allclose(maps, expected, atol=1e-5)

    def test_kernel_may_span_the_window_but_not_exceed_it(self):
        X, y = ramps(8, 0, samples=20)
        fitted = TemporalConvClassifier(kernel_size=20, epochs=1).fit(X, y)
        self.assertEqual(fitted.predict_proba(X).shape, (16, 2))
        with self.assertRaisesRegex(ValueError, "kernel_size"):
            TemporalConvClassifier(kernel_size=21, epochs=1).fit(X, y)

    def test_every_setting_changes_the_model(self):
        X, y = ramps(16, 0)
        base = dict(filters=4, kernel_size=5, dropout=0.1, epochs=2, batch_size=8,
                    learning_rate=0.01, optimizer="adam")
        reference = TemporalConvClassifier(**base).fit(X, y)
        self.assertEqual(tuple(reference.model_.convolution.weight.shape), (4, 2, 5))
        for changed in (dict(filters=6), dict(kernel_size=9), dict(dropout=0.6), dict(epochs=3),
                        dict(batch_size=16), dict(learning_rate=0.02), dict(optimizer="sgd"),
                        dict(optimizer="rmsprop")):
            with self.subTest(changed):
                other = TemporalConvClassifier(**{**base, **changed}).fit(X, y)
                self.assertFalse(np.allclose(reference.predict_proba(X), other.predict_proba(X)))
        larger = TemporalConvClassifier(**{**base, "filters": 6, "kernel_size": 9}).fit(X, y)
        self.assertEqual(tuple(larger.model_.convolution.weight.shape), (6, 2, 9))

    def test_learns_classes_that_differ_only_by_order_in_time(self):
        X, y = ramps(80, 1)
        # Without the order of samples the two classes are identical.
        np.testing.assert_array_equal(np.sort(X[:80], axis=2), np.sort(X[80:], axis=2))
        X_test, y_test = ramps(40, 2)
        settings = dict(filters=8, epochs=40, learning_rate=0.01, dropout=0.1)
        model = TemporalConvClassifier(kernel_size=7, **settings).fit(X, y)
        self.assertGreaterEqual((model.predict(X_test) == y_test).mean(), 0.95)
        shuffled = X_test[:, :, np.random.default_rng(3).permutation(X_test.shape[2])]
        self.assertLess((model.predict(shuffled) == y_test).mean(), 0.8)

    def test_same_seed_reproduces_and_another_seed_does_not(self):
        X, y = ramps(16, 0)
        torch.manual_seed(123)
        state = torch.get_rng_state()
        first = TemporalConvClassifier(epochs=3, random_state=7).fit(X, y).predict_proba(X)
        self.assertTrue(torch.equal(state, torch.get_rng_state()))
        torch.manual_seed(999)
        second = TemporalConvClassifier(epochs=3, random_state=7).fit(X, y).predict_proba(X)
        np.testing.assert_array_equal(first, second)
        third = TemporalConvClassifier(epochs=3, random_state=8).fit(X, y).predict_proba(X)
        self.assertFalse(np.allclose(first, third))

    def test_sklearn_interface_and_serialization(self):
        X, y = ramps(16, 0)
        model = TemporalConvClassifier(filters=4, epochs=2)
        self.assertEqual(clone(model).get_params(), model.get_params())
        json.dumps(model.get_params())
        probabilities = model.fit(X, y).predict_proba(X)
        np.testing.assert_allclose(probabilities.sum(axis=1), 1)
        self.assertEqual(model.classes_.tolist(), ["down", "up"])
        for library in (pickle, cloudpickle):
            restored = library.loads(library.dumps(model))
            np.testing.assert_array_equal(restored.predict_proba(X), probabilities)

    def test_rejects_invalid_input_and_settings(self):
        X, y = ramps(4, 0)
        for settings, message in (({"filters": 0}, "filters"), ({"dropout": 1.0}, "dropout"),
                                  ({"optimizer": "adagrad"}, "optimizer"),
                                  ({"learning_rate": 0}, "learning_rate")):
            with self.subTest(settings), self.assertRaisesRegex(ValueError, message):
                TemporalConvClassifier(**settings).fit(X, y)
        for bad, labels in ((X.reshape(8, -1), y), (X, y[:-1]), (X, ["one"] * 8),
                            (np.full_like(X, np.nan), y)):
            with self.assertRaises(ValueError):
                TemporalConvClassifier().fit(bad, labels)
        with self.assertRaisesRegex(ValueError, "trained on windows"):
            TemporalConvClassifier(epochs=1).fit(X, y).predict(X[:, :, :-1])

    def test_builder_passes_every_catalogue_setting(self):
        model = worker._build_classifier(" CNN ", {
            "filters": "6", "kernel_size": "9", "dropout": "0.4", "epochs": "12",
            "batch_size": "16", "learning_rate": "0.05", "optimizer": "RMSprop",
            "random_state": "9",
        })
        self.assertIsInstance(model, TemporalConvClassifier)
        self.assertEqual(model.get_params(), {
            "filters": 6, "kernel_size": 9, "dropout": 0.4, "epochs": 12, "batch_size": 16,
            "learning_rate": 0.05, "optimizer": "rmsprop", "random_state": 9,
        })
        with self.assertRaisesRegex(ValueError, "filters must be a number"):
            worker._build_classifier("cnn", {"filters": "many"})


class WindowSplitTests(unittest.TestCase):
    def windows(self, rows=3000, **changes):
        X, y = worker._prepare_features(recordings(rows))
        options = dict(window=100, gap=50, folds=3, test_fraction=0.2, sampling_rate=200)
        return WindowedRecordings(X, y, **{**options, **changes})

    def assert_separated(self, windows, left, right):
        distance = np.abs(windows.starts[left][:, None] - windows.starts[right][None, :])
        same = windows.recording[left][:, None] == windows.recording[right][None, :]
        self.assertGreaterEqual(distance[same].min(), windows.window + windows.gap)

    def test_no_sample_or_neighbour_is_shared_between_train_and_test(self):
        for folds in (1, 2, 3, 20):
            windows = self.windows(folds=folds)
            self.assertEqual(len(windows.splits), folds)
            for train, test in windows.splits:
                self.assertFalse(set(train) & set(test))
                self.assert_separated(windows, train, test)
                self.assertEqual(set(windows.labels[train]), {"a", "b", "c"})
                self.assertEqual(set(windows.labels[test]), {"a", "b", "c"})

    def test_windows_stay_inside_one_recording_and_keep_time_order(self):
        windows = self.windows()
        frame = recordings()
        for index, start in enumerate(windows.starts):
            rows = frame.iloc[start:start + 100]
            self.assertEqual(rows.class_label.nunique(), 1)
            self.assertEqual(rows.class_label.iloc[0], windows.labels[index])
        np.testing.assert_array_equal(
            windows.signal[[5]][0].T,
            frame.iloc[windows.starts[5]:windows.starts[5] + 100, 1:].to_numpy(),
        )

    def test_inner_selection_splits_are_blocked_too(self):
        windows = self.windows()
        for train_idx, _ in windows.splits:
            splits = windows.inner_splits(train_idx)
            self.assertEqual(len(splits), 3)
            for train, validation in splits:
                self.assert_separated(windows, train_idx[train], train_idx[validation])
            held_out = np.concatenate([validation for _, validation in splits])
            self.assertEqual(sorted(held_out), list(range(len(train_idx))))

    def test_rejects_unusable_recordings_and_settings(self):
        X, y = worker._prepare_features(recordings())
        order = np.random.default_rng(0).permutation(len(X))
        with self.assertRaisesRegex(ValueError, "time order"):
            WindowedRecordings(X.iloc[order], y.iloc[order], 100, 50, 2, 0.2)
        for bad in (dict(window=1), dict(gap=0), dict(folds=0), dict(test_fraction=1.0)):
            with self.subTest(bad), self.assertRaises(ValueError):
                self.windows(**bad)
        short = self.windows(rows=500, folds=1)
        with self.assertRaisesRegex(ValueError, "too short|requires two"):
            short.inner_splits(short.splits[0][0][::4])


class WindowedPipelineTests(unittest.TestCase):
    def prepare(self, path, frame=None, **changes):
        return worker._prepare_eeg_run(
            recordings() if frame is None else frame, path, {**SETTINGS, **changes},
        )

    def test_every_step_before_a_cnn_keeps_the_time_axis(self):
        for steps, channels in (([], 4), ([CSP], 2), ([ASR], 4), ([ICA], 2), ([PCA], 2),
                                ([CSP, ASR, ICA, PCA], 2)):
            with self.subTest([item["technology"] for item in steps]):
                y, features, metadata = self.prepare([*steps, CNN], windowSamples=200)
                train_idx, test_idx = features.splits[0]
                train, test, fold = features(train_idx, test_idx, y.iloc[train_idx])
                self.assertEqual(train.shape, (len(train_idx), channels, 200))
                self.assertEqual(test.shape, (len(test_idx), channels, 200))
                self.assertNotIn("csp_power", fold["order"])
                self.assertEqual(metadata["windowing"]["gap_samples"], 50)
                self.assertIn("torch", metadata["dependencies"])

    def test_pca_before_a_cnn_mixes_channels_and_not_time(self):
        from sklearn.decomposition import PCA as SklearnPCA

        frame = recordings()
        y, features, _ = self.prepare([PCA, CNN], frame)
        train_idx, test_idx = features.splits[0]
        train, _, _ = features(train_idx, test_idx, y.iloc[train_idx])
        X, labels = worker._prepare_features(frame)
        raw = WindowedRecordings(X, labels, 100, 50, 2, 0.2).signal[train_idx]
        rows = raw.transpose(0, 2, 1).reshape(-1, 4)
        expected = SklearnPCA(2).fit(rows).transform(raw[3].T)
        np.testing.assert_allclose(np.abs(train[3].T), np.abs(expected), atol=1e-8)

    def test_transformations_never_see_test_or_gap_samples(self):
        for steps in ([CSP], [ASR], [ICA], [PCA], [CSP, ASR, ICA, PCA]):
            with self.subTest([item["technology"] for item in steps]):
                path, results = [*steps, CNN], []
                for corrupt in (False, True):
                    frame = recordings()
                    if corrupt:
                        # Fold 1 predicts the first 20 % of each recording; 50 rows are the gap.
                        for begin in (0, 3000, 6000):
                            frame.iloc[begin:begin + 650, 1:] *= 1000
                    y, features, _ = self.prepare(path, frame, windowSamples=200)
                    train_idx, test_idx = features.splits[0]
                    results.append(features(train_idx, test_idx, y.iloc[train_idx])[0])
                np.testing.assert_array_equal(*results)

    def test_window_mode_is_shared_and_optional_for_svm_and_mlp(self):
        for technology in ("SVM", "MLP"):
            path = [node("CLASSIFICATION", technology)]
            y, features, _ = self.prepare(path)
            _, cnn_features, _ = self.prepare([CNN])
            for own, other in zip(features.splits, cnn_features.splits):
                np.testing.assert_array_equal(own[0], other[0])
                np.testing.assert_array_equal(own[1], other[1])
            train_idx, test_idx = features.splits[0]
            train, _, _ = features(train_idx, test_idx, y.iloc[train_idx])
            self.assertEqual(train.shape, (len(train_idx), 400))

    def test_asr_on_windows_requires_the_sampling_rate(self):
        with self.assertRaisesRegex(ValueError, "samplingRateHz"):
            self.prepare([ASR, CNN], samplingRateHz=None)

    def test_epoch_files_keep_their_own_epochs_before_a_cnn(self):
        rng = np.random.default_rng(0)
        frame = pd.concat([pd.DataFrame({
            "class": "ab"[index % 2], "epoch_id": f"e{index}", "sample": np.arange(64),
            "sampling_rate_hz": 128, "C3": rng.normal(size=64), "C4": rng.normal(size=64),
        }) for index in range(8)])
        y, features, metadata = self.prepare([CNN], frame)
        self.assertEqual(len(y), 8)
        self.assertFalse(hasattr(features, "splits"))
        self.assertNotIn("windowing", metadata)

    def run_pipeline(self, path, settings):
        sent = []
        with patch.object(worker, "_fetch_path_from_backend",
                          return_value=(path, "file", settings)), \
             patch.object(worker, "_load_dataframe", return_value=recordings()), \
             patch.object(worker, "_emit", side_effect=lambda *a, **k: sent.append(k)), \
             patch.dict("os.environ", {"COMPUTE_BACKEND_URL": "http://backend",
                                       "DASK_NUM_WORKERS": "2", "DASK_SCHEDULER_ADDRESS": ""}):
            return worker.run_compute({"pipelineId": "p", "executionId": "e"})

    def test_run_with_dask_records_the_real_classifier_and_is_reproducible(self):
        path = [CSP, node("CLASSIFICATION", "CNN", filters=8, kernel_size=9, epochs=30,
                          learning_rate=0.01, random_state=3)]
        first, second = self.run_pipeline(path, SETTINGS), self.run_pipeline(path, SETTINGS)
        for key in ("accuracyScores", "rocAucScores", "confusionMatrixes"):
            self.assertEqual(first[key], second[key])
        self.assertGreater(min(first["accuracyScores"]), 0.8)
        self.assertEqual(first["classifierClass"], "aws_jobs.cnn.TemporalConvClassifier")
        self.assertEqual(first["classifierLibrary"], "torch")
        self.assertEqual(first["classifierLibraryVersion"], str(torch.__version__))
        # Three recordings; 6 test and 23 training windows each in either fold.
        self.assertEqual(first["sampleCount"], 87)
        self.assertEqual(first["predictionSampleCounts"], [18, 18])
        processing = json.loads(first["eegProcessing"])
        self.assertEqual(processing["splitter"]["algorithm"], "BlockedTimeSplit")
        self.assertEqual(processing["folds"][0]["steps"][-1]["parameters"]["kernel_size"], 9)

    def test_rows_stay_rows_for_mlp_without_window_settings(self):
        path = [node("CLASSIFICATION", "MLP", epochs=3, random_state=0)]
        report = self.run_pipeline(path, {"folds": 2, "predictDataPercent": 20})
        self.assertEqual(report["sampleCount"], 9000)
        self.assertNotIn("eegProcessing", report)
        self.assertTrue(report["classifierClass"].endswith("MLPClassifier"))
        self.assertEqual(report["classifierLibrary"], "scikit-learn")

    def test_optuna_selects_cnn_settings_on_blocked_inner_splits(self):
        settings = {**SETTINGS, "folds": 1, "hyperOptimizationMinutesPerPipeline": 0.4,
                    "metrics": {"accuracy": 1, "f1": 1, "rocAuc": 1}}
        report = self.run_pipeline([PCA, CNN], settings)
        fold = json.loads(report["hyperparameterSearch"])["folds"][0]
        self.assertGreaterEqual(fold["completedTrials"], 2, fold)
        self.assertEqual(fold["failedTrials"], 0, fold)
        self.assertEqual(fold["configuration"]["innerFolds"], 3)
        self.assertIn("kernel_size", fold["classifierParameters"])


class CnnParameterSpaceTests(unittest.TestCase):
    def suggest(self, path, samples, trial=None, **context):
        return parameter_space.suggest_path(
            trial or optuna.create_study().ask(), path, 4 * samples, 12,
            eeg_context={"channels": list("abcd"), "sampling_rate_hz": 200,
                         "samples_per_epoch": samples, **context},
        )

    def test_space_covers_every_setting_and_kernel_never_exceeds_the_window(self):
        study = optuna.create_study(sampler=optuna.samplers.RandomSampler(seed=0))
        optimizers = set()
        for _ in range(40):
            selected = self.suggest([CSP, ICA, PCA, CNN], 10, study.ask())
            settings = [worker._settings_to_dict(item["settings"]) for item in selected]
            self.assertLessEqual({"filters", "kernel_size", "dropout", "epochs", "batch_size",
                                  "learning_rate", "optimizer"}, set(settings[-1]))
            self.assertLessEqual(int(settings[-1]["kernel_size"]), 10)
            self.assertLessEqual(int(settings[0]["n_components"]), 4)
            optimizers.add(settings[-1]["optimizer"])
            worker._build_classifier("cnn", settings[-1])._validate_parameters(10)
        self.assertEqual(optimizers, {"adam", "sgd", "rmsprop"})

    def test_mlp_space_offers_only_settings_that_mlp_has(self):
        selected = self.suggest([node("CLASSIFICATION", "MLP")], 10)
        self.assertEqual(set(worker._settings_to_dict(selected[0]["settings"])),
                         {"epochs", "batch_size", "learning_rate", "optimizer", "random_state"})


if __name__ == "__main__":
    unittest.main()
