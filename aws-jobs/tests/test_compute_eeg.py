import unittest

try:
    import numpy as np
    import pandas as pd
    import mne
    import asrpy
except ImportError as exc:
    raise unittest.SkipTest("Install aws-jobs/requirements.txt for EEG tests") from exc

from aws_jobs.eeg import Epochs, apply_asr, apply_csp, csp_component_power


class EEGTests(unittest.TestCase):
    def test_csp_discriminates_labelled_training_epochs(self):
        rng = np.random.default_rng(4)
        labels = np.tile([0, 1], 8)
        signal = rng.normal(size=(16, 2, 256))
        signal[np.arange(16), labels] *= 5
        train, validation, metadata = apply_csp(signal[:12], labels[:12], signal[12:], {})
        self.assertEqual(train.shape, (12, 2))
        self.assertEqual(validation.shape, (4, 2))
        self.assertGreater(np.abs(validation[0] - validation[1]).sum(), 1)
        self.assertEqual(metadata["algorithm"], "mne.decoding.CSP")

    def test_asr_reconstructs_burst_and_preserves_epoch_shape(self):
        rng = np.random.default_rng(8)
        clean = rng.normal(size=(2, 2048)) * 1e-6
        epoch = rng.normal(size=(2, 512)) * 1e-6
        epoch[:, 150:300] += rng.normal(size=150) * 80e-6
        reconstructed, metadata = apply_asr(
            epoch[None], clean, ["C3", "C4"], 128, {"cutoff": "5"}
        )
        self.assertEqual(reconstructed.shape, (1, 2, 512))
        self.assertTrue(np.isfinite(reconstructed).all())
        self.assertLess(np.linalg.norm(reconstructed[0, :, 150:300]),
                        np.linalg.norm(epoch[:, 150:300]) / 2)
        self.assertEqual(metadata["algorithm"], "asrpy.ASR")

    def test_epoch_schema_rejects_missing_samples_and_mixed_labels(self):
        frame = pd.DataFrame({
            "class": ["left", "left", "right", "right"],
            "epoch_id": ["a", "a", "b", "b"], "sample": [0, 1, 0, 1],
            "sampling_rate_hz": [128] * 4, "C3": [1, 2, 3, 4], "C4": [2, 3, 4, 5],
        })
        epochs = Epochs.from_dataframe(frame.iloc[::-1])
        np.testing.assert_array_equal(epochs.signal[1], [[1, 2], [2, 3]])
        with self.assertRaisesRegex(ValueError, "sample"):
            Epochs.from_dataframe(frame.assign(sample=[0, 2, 0, 1]))
        with self.assertRaisesRegex(ValueError, "class"):
            Epochs.from_dataframe(frame.assign(**{"class": ["left", "right", "right", "right"]}))


    def worker(self):
        from module_loader import _base_graphql_stubs, _load_module

        return _load_module(
            "aws_jobs._test_eeg_worker", "src/aws_jobs/compute_handler.py", _base_graphql_stubs()
        )

    def test_calibration_and_labels_come_from_training_indices(self):
        from unittest.mock import patch

        worker = self.worker()
        frame = pd.DataFrame({
            "class": ["a", "a", "b", "b", "a", "a"],
            "epoch_id": ["validation"] * 2 + ["clean-train"] * 2 + ["other-train"] * 2,
            "sample": [0, 1] * 3, "sampling_rate_hz": [128] * 6,
            "asr_clean": [1, 1, 1, 1, 0, 0],
            "C3": [20, 21, 2, 3, 4, 5], "C4": [30, 31, 6, 7, 8, 9],
        })
        path = [
            {"stage": "PREPROCESSING", "technology": "CSP"},
            {"stage": "DATA_ENHANCEMENT", "technology": "ASR"},
            {"stage": "CLASSIFICATION", "technology": "SVM"},
        ]
        calls = []

        def csp(train, labels, validation, settings, transform_into):
            calls.append("csp")
            # A recognizable fold-local projection onto one component.
            return (train[:, :1] * 10, validation[:, :1] * 10,
                    {"output_channels": ["CSP1"], "power_log": True,
                     "parameters": {"transform_into": transform_into}})

        def asr(signal, calibration, channels, *_):
            calls.append("asr")
            return signal, {}

        with patch("aws_jobs.eeg.apply_asr", side_effect=asr) as asr_mock, \
             patch("aws_jobs.eeg.apply_csp", side_effect=csp) as csp_mock:
            labels, features, metadata = worker._prepare_eeg_run(frame, path)
            train, validation, fold = features(np.array([1, 2]), np.array([0]), labels.iloc[[1, 2]])
            self.assertEqual(calls, ["csp", "asr"])
            self.assertEqual(metadata["order"], ["csp", "asr", "csp_power"])
            self.assertEqual(fold["order"], ["csp", "asr", "csp_power"])
            np.testing.assert_array_equal(csp_mock.call_args.args[0][:, 0], [[2, 3], [4, 5]])
            np.testing.assert_array_equal(csp_mock.call_args.args[2][:, 0], [[20, 21]])
            self.assertEqual(list(csp_mock.call_args.args[1]), ["b", "a"])
            self.assertEqual(csp_mock.call_args.args[4], "csp_space")
            # ASR is calibrated on the CSP-transformed clean training epoch only,
            # not on the validation epoch that is also marked clean.
            np.testing.assert_array_equal(asr_mock.call_args.args[1], [[20, 30]])
            self.assertEqual(asr_mock.call_args.args[2], ["CSP1"])
            self.assertEqual(asr_mock.call_args.args[0].shape, (3, 1, 2))  # train + validation
            self.assertEqual(fold["steps"][1]["calibration"],
                             {"source": "marked_training_epoch", "epoch_id": "clean-train",
                              "space": "csp_space"})
            self.assertEqual([step["step"] for step in fold["steps"]],
                             ["csp", "asr", "csp_power"])
            self.assertEqual(fold["steps"][0]["output_shape"], [1, 2])
            self.assertEqual(fold["steps"][2]["output_shape"], [1])
            # The CSP node's power output is computed from the ASR output.
            np.testing.assert_allclose(train[:, 0], np.log([(20**2 + 30**2) / 2,
                                                            (40**2 + 50**2) / 2]))
            np.testing.assert_allclose(validation[:, 0], np.log([(200**2 + 210**2) / 2]))
            self.assertEqual(metadata["folds"], [])
            with self.assertRaisesRegex(ValueError, "no training epoch"):
                features(np.array([2]), np.array([0, 1]), labels.iloc[[2]])

    def test_steps_keep_graph_order_and_choose_the_csp_output_from_the_next_step(self):
        worker = self.worker()
        csp = {"stage": "PREPROCESSING", "technology": "CSP",
               "settings": [{"key": "n_components", "value": "2"}]}
        asr = {"stage": "DATA_ENHANCEMENT", "technology": "ASR"}
        ica = {"stage": "FEATURE_EXTRACTION", "technology": "ICA"}
        pca = {"stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA"}
        svm = {"stage": "CLASSIFICATION", "technology": "SVM"}

        def plan(*nodes):
            return [(name, options.get("transform_into"))
                    for name, _, options in worker._eeg_steps([*nodes, svm])]

        self.assertEqual(plan(csp, asr, ica, pca),
                         [("csp", "csp_space"), ("asr", None), ("ica", None), ("pca", None)])
        self.assertEqual(plan(asr, csp), [("asr", None), ("csp", "average_power")])
        self.assertEqual(plan(csp), [("csp", "average_power")])
        self.assertEqual(plan(csp, pca), [("csp", "average_power"), ("pca", None)])
        self.assertEqual(plan(asr, pca), [("asr", None), ("pca", None)])

    def test_incompatible_order_is_rejected_instead_of_reordered(self):
        worker = self.worker()
        csp = {"stage": "PREPROCESSING", "technology": "CSP"}
        asr = {"stage": "DATA_ENHANCEMENT", "technology": "ASR"}
        ica = {"stage": "FEATURE_EXTRACTION", "technology": "ICA"}
        pca = {"stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA"}
        svm = {"stage": "CLASSIFICATION", "technology": "SVM"}
        for nodes, message in [
            ([ica, asr], r"ASR \(step 2\).*ICA \(step 1\)"),
            ([pca, csp], r"CSP \(step 2\).*PCA \(step 1\)"),
            ([csp, ica, asr], r"ASR \(step 3\).*ICA \(step 2\)"),
            ([asr, csp, pca, asr], "repeated"),
        ]:
            with self.subTest(nodes=[node["technology"] for node in nodes]):
                with self.assertRaisesRegex(ValueError, message):
                    worker._eeg_steps([*nodes, svm])

    def test_transformers_reject_incompatible_dimensions(self):
        rng = np.random.default_rng(3)
        signal = rng.normal(size=(8, 3, 64))
        with self.assertRaisesRegex(ValueError, "CSP requires epochs x channels x samples"):
            apply_csp(signal.reshape(8, -1), ["a", "b"] * 4, signal.reshape(8, -1)[:2], {})
        with self.assertRaisesRegex(ValueError, "same shape"):
            apply_csp(signal, ["a", "b"] * 4, signal[:2, :2], {})
        with self.assertRaisesRegex(ValueError, "ASR requires epochs x channels x samples"):
            apply_asr(signal.reshape(8, -1), signal[0], ["A", "B", "C"], 128, {})
        with self.assertRaisesRegex(ValueError, "3 channels/components.*calibration.*has 2"):
            apply_asr(signal, signal[0, :2], ["A", "B", "C"], 128, {})
        with self.assertRaisesRegex(ValueError, "2 names"):
            apply_asr(signal, signal[0], ["A", "B"], 128, {})
        with self.assertRaisesRegex(ValueError, "unique"):
            apply_asr(signal, signal[0], ["A", "A", "C"], 128, {})

    def test_csp_space_keeps_time_axis_and_defers_log_to_component_power(self):
        rng = np.random.default_rng(4)
        labels = np.tile([0, 1], 8)
        signal = rng.normal(size=(16, 3, 256))
        signal[np.arange(16), labels] *= 5
        train, validation, metadata = apply_csp(
            signal[:12], labels[:12], signal[12:], {"n_components": "2", "log": "true"},
            "csp_space",
        )
        self.assertEqual(train.shape, (12, 2, 256))
        self.assertEqual(validation.shape, (4, 2, 256))
        self.assertIsNone(metadata["parameters"]["log"])
        self.assertEqual(metadata["parameters"]["transform_into"], "csp_space")
        self.assertEqual(metadata["output_channels"], ["CSP1", "CSP2"])
        self.assertTrue(metadata["power_log"])

        power_train, power_validation, info = csp_component_power(train, validation, True)
        np.testing.assert_allclose(power_train, np.log((train ** 2).mean(axis=2)))
        self.assertEqual(power_validation.shape, (4, 2))
        self.assertEqual(info["parameters"]["log"], True)
        # log=false standardizes with training statistics only, like MNE CSP.
        power_train, power_validation, info = csp_component_power(train, validation * 3, False)
        raw = (train ** 2).mean(axis=2)
        np.testing.assert_allclose(power_train, (raw - raw.mean(0)) / raw.std(0))
        np.testing.assert_allclose(info["parameters"]["train_mean"], raw.mean(0))
        np.testing.assert_allclose(
            power_validation, ((validation * 3) ** 2).mean(axis=2) / raw.std(0) - raw.mean(0) / raw.std(0))
        # Matches the average_power output of a CSP fitted on the same data.
        expected_train, _, _ = apply_csp(signal[:12], labels[:12], signal[12:],
                                         {"n_components": "2", "log": "true"})
        np.testing.assert_allclose(csp_component_power(train, validation, True)[0], expected_train)

    def test_asrpy_calibration_failure_is_reported_clearly(self):
        from unittest.mock import patch
        from asrpy import ASR

        rng = np.random.default_rng(5)
        with patch.object(ASR, "fit", side_effect=IndexError("index 0 is out of bounds")):
            with self.assertRaisesRegex(ValueError, "ASR calibration failed.*longer or cleaner"):
                apply_asr(rng.normal(size=(1, 2, 512)), rng.normal(size=(2, 2048)),
                          ["CSP1", "CSP2"], 128, {})

    @staticmethod
    def artifact_frame(seed=21, epochs=24, channels=4, rate=128, samples=1024):
        rng = np.random.default_rng(seed)
        labels = np.array(["left", "right"] * (epochs // 2))
        mixing = rng.normal(size=(channels, channels))
        sources = rng.normal(size=(epochs, channels, samples)) * 1e-6
        sources[labels == "right", 0] *= 3
        sources[labels == "left", 1] *= 3
        signal = np.einsum("ij,ejt->eit", mixing, sources)
        bursts = [epoch for epoch in range(epochs) if epoch % 3 == 2]
        for epoch in bursts:
            signal[epoch, :, 400:560] += rng.normal(size=(channels, 1)) * 300e-6
        clean = np.zeros(epochs, dtype=int)
        clean[[0, 1, 3, 4, 6]] = 1
        frame = pd.DataFrame({
            "class": np.repeat(labels, samples),
            "epoch_id": np.repeat([f"epoch-{index:02d}" for index in range(epochs)], samples),
            "sample": np.tile(np.arange(samples), epochs),
            "sampling_rate_hz": rate,
            "asr_clean": np.repeat(clean, samples),
        })
        for index in range(channels):
            frame[f"E{index + 1}"] = signal[:, index].ravel()
        return frame, signal, bursts

    def test_real_mne_csp_then_asrpy_on_synthetic_artifacts(self):
        from unittest.mock import patch
        from asrpy import ASR
        from mne.decoding import CSP

        worker = self.worker()
        frame, signal, bursts = self.artifact_frame()
        path = [
            {"stage": "PREPROCESSING", "technology": "CSP", "settings": [
                {"key": "n_components", "value": "2"}, {"key": "log", "value": "true"},
            ]},
            {"stage": "DATA_ENHANCEMENT", "technology": "ASR", "settings": [
                {"key": "cutoff", "value": "5"},
            ]},
            {"stage": "CLASSIFICATION", "technology": "SVM"},
        ]
        # Validation contains a marked clean epoch (0) and a burst epoch (2):
        # neither may be used for CSP fitting or ASR calibration.
        validation_idx = np.array([0, 2, 9, 10, 13, 16])
        train_idx = np.setdiff1d(np.arange(24), validation_idx)
        self.assertIn(2, bursts)
        fitted, calibrations, order = [], [], []
        csp_fit, asr_fit = CSP.fit, ASR.fit

        def audited_csp_fit(model, X, y):
            order.append("csp")
            fitted.append((np.array(X), list(y), model))
            return csp_fit(model, X, y)

        def audited_asr_fit(model, raw, *args, **kwargs):
            order.append("asr")
            calibrations.append((raw.get_data(), list(raw.ch_names)))
            return asr_fit(model, raw, *args, **kwargs)

        def run(data):
            labels, features, _ = worker._prepare_eeg_run(data, path)
            return features(train_idx, validation_idx, labels.iloc[train_idx]), labels

        with patch.object(CSP, "fit", audited_csp_fit), patch.object(ASR, "fit", audited_asr_fit):
            (train, validation, fold), labels = run(frame)

        self.assertEqual(order, ["csp", "asr"])
        self.assertEqual(fold["order"], ["csp", "asr", "csp_power"])
        csp_step, asr_step, power_step = fold["steps"]
        self.assertEqual(csp_step["parameters"]["transform_into"], "csp_space")
        self.assertIsNone(csp_step["parameters"]["log"])
        self.assertTrue(csp_step["power_log"])
        self.assertEqual(csp_step["input_shape"], [4, 1024])
        self.assertEqual(csp_step["output_shape"], [2, 1024])
        self.assertEqual(asr_step["channels"], ["CSP1", "CSP2"])
        self.assertEqual(asr_step["input_shape"], [2, 1024])
        self.assertEqual(asr_step["output_shape"], [2, 1024])
        self.assertEqual(asr_step["calibration"]["space"], "csp_space")
        self.assertEqual(asr_step["calibration"]["epoch_id"], "epoch-01")
        self.assertEqual(power_step["parameters"]["log"], True)
        self.assertEqual(power_step["input_shape"], [2, 1024])
        self.assertEqual(power_step["output_shape"], [2])
        self.assertEqual(train.shape, (len(train_idx), 2))
        self.assertEqual(validation.shape, (len(validation_idx), 2))

        # CSP is fitted once, on the training epochs and their labels only.
        (fit_X, fit_y, csp), = fitted
        np.testing.assert_array_equal(fit_X, signal[train_idx])
        self.assertEqual(fit_y, list(labels.iloc[train_idx]))
        # ASR calibrates in the same component space on the transformed clean training epoch.
        (calibration, names), = calibrations
        self.assertEqual(names, ["CSP1", "CSP2"])
        np.testing.assert_allclose(calibration, csp.transform(signal[[1]])[0])
        # The burst in a validation epoch is suppressed in CSP space.
        before = (csp.transform(signal[[2]])[0] ** 2).mean(axis=1).sum()
        after = np.exp(validation[1]).sum()
        self.assertTrue(np.isfinite(validation).all())
        self.assertLess(after, before / 2)

        # Changing only validation epochs changes nothing learned from training data.
        altered = frame.copy()
        rows = altered["epoch_id"].isin([f"epoch-{index:02d}" for index in validation_idx])
        altered.loc[rows, ["E1", "E2", "E3", "E4"]] *= -7
        (train_again, _, fold_again), _ = run(altered)
        np.testing.assert_allclose(train_again, train)
        self.assertEqual(fold_again["steps"][1]["calibration"], asr_step["calibration"])

    def test_routes_without_asr_keep_power_features_and_flat_ica_pca_input(self):
        worker = self.worker()
        frame, signal, _ = self.artifact_frame(epochs=12, samples=256)
        frame = frame.drop(columns="asr_clean")
        train_idx, validation_idx = np.arange(8), np.arange(8, 12)
        csp = {"stage": "PREPROCESSING", "technology": "CSP", "settings": [
            {"key": "n_components", "value": "3"},
        ]}
        pca = {"stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA", "settings": [
            {"key": "n_components", "value": "2"},
        ]}
        svm = {"stage": "CLASSIFICATION", "technology": "SVM"}
        labels, features, _ = worker._prepare_eeg_run(frame, [csp, svm])
        train, validation, fold = features(train_idx, validation_idx, labels.iloc[train_idx])
        expected_train, expected_validation, _ = apply_csp(
            signal[train_idx], labels.iloc[train_idx], signal[validation_idx],
            {"n_components": "3"},
        )
        np.testing.assert_allclose(train, expected_train)
        np.testing.assert_allclose(validation, expected_validation)
        self.assertEqual(fold["order"], ["csp"])
        self.assertEqual(fold["steps"][0]["parameters"]["transform_into"], "average_power")
        self.assertTrue(fold["steps"][0]["parameters"]["log"])
        self.assertNotIn("power_log", fold["steps"][0])

        _, features, _ = worker._prepare_eeg_run(frame, [csp, pca, svm])
        train, validation, fold = features(train_idx, validation_idx, labels.iloc[train_idx])
        self.assertEqual((train.shape, validation.shape), ((8, 2), (4, 2)))
        self.assertEqual([step["step"] for step in fold["steps"]], ["csp", "pca"])
        self.assertEqual(fold["steps"][1]["input_shape"], [3])
