import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

try:
    import numpy as np
    import pandas as pd
    from distributed import Client, LocalCluster, get_worker
    from joblib import Parallel, delayed
    from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, roc_auc_score
    from sklearn.model_selection import StratifiedShuffleSplit
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    from sklearn.svm import SVC
except ImportError as exc:
    raise unittest.SkipTest("Install aws-jobs/requirements.txt for Dask tests") from exc

def load_worker():
    from aws_jobs import compute_handler
    return compute_handler


def slow_worker_identity():
    address = get_worker().address
    started = time.time()
    time.sleep(0.2)
    return address, started, time.time()


def broken_fold():
    get_worker()
    raise ValueError("broken fold")


class DaskComputeTests(unittest.TestCase):
    def setUp(self):
        self.worker = load_worker()
        rng = np.random.default_rng(5)
        self.X = pd.DataFrame(rng.normal(size=(40, 3)), columns=["a", "b", "c"])
        self.y = pd.Series(np.where(self.X.a > 0, "left", "right"))
        self.nodes = [{"stage": "PREPROCESSING", "technology": "Normalize"}]

    def test_pipeline_fits_scaler_and_pca_only_on_training_rows(self):
        nodes = self.nodes + [{
            "stage": "DIMENSIONALITY_REDUCTION", "technology": "PCA",
            "settings": [{"key": "n_components", "value": "2"}],
        }]
        train = self.X.iloc[:30]
        validation = self.X.iloc[30:] + 10000
        model = self.worker._build_pipeline("svm", {"kernel": "linear"}, nodes)
        model.fit(train, self.y.iloc[:30])
        scaler, pca, _ = [step for _, step in model.steps]
        np.testing.assert_allclose(scaler.mean_, train.mean())
        np.testing.assert_allclose(pca.mean_, [0, 0, 0], atol=1e-14)
        before = scaler.mean_.copy()
        self.assertEqual(len(model.predict(validation)), 10)
        np.testing.assert_array_equal(scaler.mean_, before)
        another = self.worker._build_pipeline("svm", {}, nodes)
        another.fit(self.X.iloc[10:], self.y.iloc[10:])
        self.assertIsNot(model.steps[0][1], another.steps[0][1])
        np.testing.assert_allclose(another.steps[0][1].mean_, self.X.iloc[10:].mean())

    def test_local_backend_runs_independent_tasks_concurrently_and_closes_workers(self):
        with patch.dict(os.environ, {"DASK_SCHEDULER_ADDRESS": "", "DASK_NUM_WORKERS": "2"}):
            with self.worker._dask_backend(self.X, self.y, 2) as client:
                results = Parallel(batch_size=1)(delayed(slow_worker_identity)() for _ in range(2))
                cluster = client.cluster
            self.assertEqual(client.status, "closed")
            self.assertEqual(cluster.status.name, "closed")
        self.assertEqual(len({item[0] for item in results}), 2)
        self.assertLess(max(item[1] for item in results), min(item[2] for item in results))

    def test_remote_cv_preserves_split_order_metrics_progress_and_scheduler(self):
        expected_accuracy, expected_f1, expected_auc, expected_matrices = [], [], [], []
        for train, validation in StratifiedShuffleSplit(
            n_splits=3, test_size=0.25, random_state=7
        ).split(self.X, self.y):
            model = make_pipeline(StandardScaler(), SVC(kernel="linear", probability=True, random_state=7))
            model.fit(self.X.iloc[train], self.y.iloc[train])
            truth, predicted = self.y.iloc[validation], model.predict(self.X.iloc[validation])
            expected_accuracy.append(accuracy_score(truth, predicted))
            expected_f1.append(f1_score(truth, predicted, average="weighted"))
            expected_auc.append(roc_auc_score(truth, model.predict_proba(self.X.iloc[validation])[:, 1]))
            expected_matrices.append(confusion_matrix(truth, predicted, labels=["left", "right"]).tolist())

        messages = []
        compute_fold = self.worker._compute_fold

        def delayed_first_fold(index, *args):
            get_worker()  # Fails if the driver runs this task outside Dask.
            time.sleep(0.4 if index == 1 else 0.01)
            return compute_fold(index, *args)

        with LocalCluster(n_workers=2, threads_per_worker=1, processes=False, dashboard_address=None) as cluster:
            with patch.dict(os.environ, {"DASK_SCHEDULER_ADDRESS": cluster.scheduler_address}), \
                 patch.object(self.worker, "_emit", side_effect=lambda *a, **kw: messages.append(kw)), \
                 patch.object(self.worker, "_compute_fold", delayed_first_fold):
                result = self.worker._run_classifier(
                    self.X, self.y, "svm", {"kernel": "linear", "random_state": "7"},
                    {"folds": 3, "predictDataPercent": 25}, 90, "backend", "pipeline", "token",
                    preprocessing_nodes=self.nodes,
                )
            with Client(cluster.scheduler_address) as client:
                self.assertEqual(client.submit(sum, [1, 2]).result(), 3)

        np.testing.assert_allclose(result[0], expected_accuracy)
        np.testing.assert_allclose(result[1], expected_f1)
        np.testing.assert_allclose(result[2], expected_auc)
        np.testing.assert_allclose(result[3], np.linalg.norm(
            np.array([expected_accuracy, expected_f1, expected_auc]), axis=0
        ))
        self.assertEqual(result[4], expected_matrices)
        self.assertEqual(result[5:9], (["left", "right"], 10, [10, 10, 10], 25))
        self.assertGreater(result[9], 0)
        self.assertEqual(result[10], 3)
        self.assertEqual(len(messages), 6)
        self.assertEqual({message["token"] for message in messages}, {"token"})
        progress = [message["progress"] for message in messages]
        self.assertEqual(progress, sorted(progress))
        self.assertEqual(progress[-1], 90)
        completed = [message["message"] for message in messages if "Завершення" in message["message"]]
        self.assertNotIn("крок 1/3", completed[0])

    def test_backend_closes_local_cluster_when_a_fold_fails(self):
        with patch.dict(os.environ, {"DASK_SCHEDULER_ADDRESS": "", "DASK_NUM_WORKERS": "1"}):
            with self.assertRaisesRegex(ValueError, "broken fold"):
                with self.worker._dask_backend(self.X, self.y, 1) as client:
                    cluster = client.cluster
                    Parallel()(delayed(broken_fold)() for _ in range(1))
            self.assertEqual(client.status, "closed")
            self.assertEqual(cluster.status.name, "closed")

    def test_single_worker_scheduler_executes_folds_on_worker_with_monotonic_progress(self):
        compute_fold = self.worker._compute_fold
        messages = []

        def require_worker(*args):
            get_worker()
            return compute_fold(*args)

        with LocalCluster(n_workers=1, threads_per_worker=1, processes=False, dashboard_address=None) as cluster:
            with patch.dict(os.environ, {"DASK_SCHEDULER_ADDRESS": cluster.scheduler_address}), \
                 patch.object(self.worker, "_compute_fold", require_worker), \
                 patch.object(self.worker, "_emit", side_effect=lambda *a, **kw: messages.append(kw)):
                result = self.worker._run_classifier(
                    self.X, self.y, "svm", {}, {"folds": 2}, 90, "backend", "pipeline",
                )
        self.assertEqual(result[-1], 2)
        progress = [message["progress"] for message in messages]
        self.assertEqual(progress, sorted(progress))

    def test_eeg_fold_metadata_returns_to_driver_without_shared_mutation(self):
        frame = pd.DataFrame({
            "class": np.repeat(["left", "right"] * 10, 4),
            "epoch_id": np.repeat(np.arange(20).astype(str), 4),
            "sample": np.tile(np.arange(4), 20),
            "sampling_rate_hz": [128] * 80,
            "C3": np.arange(80), "C4": np.arange(80) ** 2,
        })
        path = [{"stage": "CLASSIFICATION", "technology": "SVM"}]
        labels, features, metadata = self.worker._prepare_eeg_run(frame, path)
        with patch.dict(os.environ, {"DASK_SCHEDULER_ADDRESS": "", "DASK_NUM_WORKERS": "2"}), \
             patch.object(self.worker, "_emit"):
            result = self.worker._run_classifier(
                labels, labels, "svm", {}, {"folds": 2, "predictDataPercent": 20},
                90, "backend", "pipeline", fold_features=features, eeg_metadata=metadata,
            )
        self.assertEqual(result[-1], 2)
        self.assertEqual(len(metadata["folds"]), 2)
        for fold in metadata["folds"]:
            self.assertEqual(fold["train_epochs"], 16)
            self.assertEqual(fold["validation_epochs"], 4)
            self.assertEqual(fold["steps"][-1]["algorithm"], "SVC")
        json.dumps(metadata, allow_nan=False)

    def test_script_driver_sends_eeg_report_from_remote_workers_to_backend(self):
        rng = np.random.default_rng(9)
        frame = pd.DataFrame({
            "class": np.repeat(["left", "right"] * 10, 32),
            "epoch_id": np.repeat(np.arange(20).astype(str), 32),
            "sample": np.tile(np.arange(32), 20),
            "sampling_rate_hz": [128] * 640,
            "C3": rng.normal(size=640), "C4": rng.normal(size=640),
        })
        path = [
            {"_id": "csp", "stage": "PREPROCESSING", "technology": "CSP"},
            {"_id": "svm", "stage": "CLASSIFICATION", "technology": "SVM"},
        ]
        reports, progress = [], []

        class Backend(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                query, variables = request["query"], request["variables"]
                if "query Pipeline(" in query:
                    data = {"pipeline": {"experimentId": "experiment", "pathNodeIds": ["csp", "svm"]}}
                elif "query ExperimentForRun(" in query:
                    data = {"experiment": {"graph": {
                        "nodes": path, "settings": {"folds": 2, "predictDataPercent": 20},
                    }}}
                elif "mutation CompletePipeline(" in query:
                    reports.append(variables["input"])
                    data = {"completePipeline": True}
                else:
                    progress.append(variables["input"])
                    data = {"updatePipelineProgress": {"_id": "pipeline"}}
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"data": data}).encode())

        with tempfile.TemporaryDirectory() as directory, \
             LocalCluster(n_workers=1, threads_per_worker=1, processes=True, dashboard_address=None) as cluster:
            csv = Path(directory) / "epochs.csv"
            frame.to_csv(csv, sep=";", index=False)
            server = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                process = subprocess.run(
                    [sys.executable, self.worker.__file__],
                    input=json.dumps({"pipelineId": "pipeline", "executionId": "7", "file_path": str(csv)}),
                    env={**os.environ, "DASK_SCHEDULER_ADDRESS": cluster.scheduler_address,
                         "COMPUTE_BACKEND_URL": f"http://127.0.0.1:{server.server_port}/graphql"},
                    text=True, capture_output=True, timeout=30,
                )
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(len(reports), 1)
        self.assertEqual(reports[0]["executionId"], "7")
        report = reports[0]["payload"]
        self.assertEqual(report["completedFoldCount"], 2)
        self.assertEqual(len(report["optimizationIntermediateScores"]), 2)
        metadata = json.loads(report["eegProcessing"])
        self.assertEqual(metadata["folds"][0]["steps"][0]["algorithm"], "mne.decoding.CSP")
        self.assertEqual(progress[-1]["progress"], 100)
