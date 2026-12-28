"""One-dimensional convolutional classifier over the time axis of EEG windows."""

from __future__ import annotations

import numpy as np
import torch
from sklearn.base import BaseEstimator, ClassifierMixin
from sklearn.utils.multiclass import check_classification_targets
from sklearn.utils.validation import check_is_fitted
from torch import nn

OPTIMIZERS = {
    "adam": torch.optim.Adam,
    "sgd": torch.optim.SGD,
    "rmsprop": torch.optim.RMSprop,
}
# Each feature map is averaged over at most this many consecutive time segments,
# so the classifier keeps the coarse position of a pattern without one weight per sample.
TIME_SEGMENTS = 8


class TemporalConvNet(nn.Module):
    """Conv1d (stride 1, no padding) -> ReLU -> segment averages -> dropout -> linear."""

    def __init__(self, channels, samples, classes, filters, kernel_size, dropout):
        super().__init__()
        self.convolution = nn.Conv1d(channels, filters, kernel_size, stride=1, padding=0)
        segments = min(TIME_SEGMENTS, samples - kernel_size + 1)
        self.pooling = nn.AdaptiveAvgPool1d(segments)
        self.dropout = nn.Dropout(dropout)
        self.output = nn.Linear(filters * segments, classes)

    def feature_maps(self, signal):
        """Return h_k(t) with shape (N, filters, T - F + 1)."""
        return torch.relu(self.convolution(signal))

    def forward(self, signal):
        """Return logits; softmax is applied by the loss and by ``predict_proba``."""
        return self.output(self.dropout(self.pooling(self.feature_maps(signal)).flatten(1)))


class TemporalConvClassifier(ClassifierMixin, BaseEstimator):
    """scikit-learn classifier for windows of shape (N, C, T), trained on the CPU.

    Kernels span all C channels and ``kernel_size`` consecutive samples. Channel
    means and deviations are learned from the training windows only.
    """

    def __init__(self, filters=32, kernel_size=3, dropout=0.2, epochs=30, batch_size=32,
                 learning_rate=0.001, optimizer="adam", random_state=0):
        self.filters = filters
        self.kernel_size = kernel_size
        self.dropout = dropout
        self.epochs = epochs
        self.batch_size = batch_size
        self.learning_rate = learning_rate
        self.optimizer = optimizer
        self.random_state = random_state

    def _validate_parameters(self, samples):
        for name in ("filters", "kernel_size", "epochs", "batch_size"):
            value = getattr(self, name)
            if not isinstance(value, (int, np.integer)) or value < 1:
                raise ValueError(f"CNN {name} must be a positive integer")
        if self.kernel_size > samples:
            raise ValueError(
                f"CNN kernel_size ({self.kernel_size}) must not exceed the window "
                f"length ({samples} samples)"
            )
        if not 0 <= self.dropout < 1:
            raise ValueError("CNN dropout must be at least 0 and below 1")
        if not np.isfinite(self.learning_rate) or self.learning_rate <= 0:
            raise ValueError("CNN learning_rate must be finite and positive")
        if self.optimizer not in OPTIMIZERS:
            raise ValueError(f"CNN optimizer must be one of: {', '.join(OPTIMIZERS)}")

    @staticmethod
    def _validate_signal(X):
        signal = np.asarray(X, dtype=np.float64)
        if signal.ndim != 3 or 0 in signal.shape:
            raise ValueError(
                f"CNN requires windows x channels x samples input, got shape {signal.shape}"
            )
        if not np.isfinite(signal).all():
            raise ValueError("CNN input must contain finite values")
        return signal

    def _tensor(self, signal):
        return torch.from_numpy(((signal - self.mean_) / self.scale_).astype(np.float32))

    def fit(self, X, y):
        signal, y = self._validate_signal(X), np.asarray(y)
        if y.shape != (len(signal),):
            raise ValueError("CNN requires one label per window")
        check_classification_targets(y)
        self._validate_parameters(signal.shape[2])
        self.classes_, encoded = np.unique(y, return_inverse=True)
        if len(self.classes_) < 2:
            raise ValueError("CNN requires at least two classes")

        self.channels_in_, self.samples_in_ = signal.shape[1:]
        self.mean_ = signal.mean(axis=(0, 2), keepdims=True)
        scale = signal.std(axis=(0, 2), keepdims=True)
        self.scale_ = np.where(scale > 0, scale, 1.0)
        features = self._tensor(signal)
        targets = torch.from_numpy(encoded.astype(np.int64))

        threads = torch.get_num_threads()
        # One thread: folds already run in parallel, and the result does not depend
        # on how many cores the machine has. The caller's random state is restored.
        torch.set_num_threads(1)
        try:
            with torch.random.fork_rng(devices=[]):
                if self.random_state is None:
                    torch.seed()
                else:
                    torch.manual_seed(int(self.random_state))
                model = TemporalConvNet(
                    self.channels_in_, self.samples_in_, len(self.classes_),
                    int(self.filters), int(self.kernel_size), float(self.dropout),
                )
                optimizer = OPTIMIZERS[self.optimizer](
                    model.parameters(), lr=float(self.learning_rate),
                )
                loss = nn.CrossEntropyLoss()
                model.train()
                for _ in range(int(self.epochs)):
                    for batch in torch.randperm(len(features)).split(int(self.batch_size)):
                        optimizer.zero_grad()
                        loss(model(features[batch]), targets[batch]).backward()
                        optimizer.step()
        finally:
            torch.set_num_threads(threads)
        self.model_ = model.eval()
        return self

    def predict_proba(self, X):
        check_is_fitted(self, "model_")
        signal = self._validate_signal(X)
        if signal.shape[1:] != (self.channels_in_, self.samples_in_):
            raise ValueError(
                f"CNN was trained on windows of shape {(self.channels_in_, self.samples_in_)}, "
                f"got {signal.shape[1:]}"
            )
        with torch.inference_mode():
            logits = torch.cat([self.model_(batch) for batch in self._tensor(signal).split(256)])
            return logits.double().softmax(dim=1).numpy()

    def predict(self, X):
        return self.classes_[self.predict_proba(X).argmax(axis=1)]
