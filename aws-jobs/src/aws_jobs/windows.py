"""Leak-free windows for CSV files that hold continuous recordings without epochs.

A recording is a run of consecutive rows with the same class label. Every split first
divides each recording into contiguous training and test blocks separated by a gap;
windows are cut inside the blocks afterwards, so none crosses a boundary.
"""

import numpy as np
import pandas as pd

DEFAULT_WINDOW_SAMPLES = 500


class _WindowSignal:
    """Index windows of one stored signal without keeping a copy per split."""

    def __init__(self, values, starts, window):
        self.values, self.starts, self.window = values, starts, window
        self.shape = (len(starts), values.shape[1], window)

    def __getitem__(self, indices):
        rows = self.starts[np.asarray(indices)][:, None] + np.arange(self.window)
        return self.values[rows].transpose(0, 2, 1)


def _recordings(labels):
    changes = np.flatnonzero(labels[1:] != labels[:-1]) + 1
    return list(zip([0, *changes], [*changes, len(labels)]))


class WindowedRecordings:
    """The part of the ``Epochs`` interface used by the worker, plus the splits."""

    def __init__(self, features, labels, window, gap, folds, test_fraction, sampling_rate=None):
        if window < 2 or gap < 1:
            raise ValueError("windowSamples must be at least 2 and windowGapSamples at least 1")
        if folds < 1 or not 0 < test_fraction < 1:
            raise ValueError("Window splits require at least one fold and a test share in (0, 1)")
        values = features.to_numpy(dtype=float)
        row_labels = labels.to_numpy()
        self.window, self.gap = int(window), int(gap)
        self.channels = [str(name) for name in features.columns]
        self.sampling_rate = sampling_rate

        starts, recordings = {}, _recordings(row_labels)
        self.splits = []
        for fold in range(folds):
            parts = {"train": [], "test": []}
            for begin, end in recordings:
                length = end - begin
                test_length = round(length * test_fraction)
                # Test blocks move from the start to the end of the recording over the folds.
                offset = length - test_length
                if folds > 1:
                    offset = round(offset * fold / (folds - 1))
                test_begin, test_end = begin + offset, begin + offset + test_length
                blocks = {
                    "test": [(test_begin, test_end)],
                    "train": [(begin, test_begin - self.gap), (test_end + self.gap, end)],
                }
                for part, ranges in blocks.items():
                    cut = [start for low, high in ranges
                           for start in range(low, high - self.window + 1, self.window)]
                    if len(cut) < (2 if part == "train" else 1):
                        raise ValueError(
                            f"The recording of class {row_labels[begin]} at rows "
                            f"{begin + 1}-{end} is too short for {part} windows of "
                            f"{self.window} samples. Rows of one recording must be "
                            "consecutive and in time order"
                        )
                    parts[part] += [starts.setdefault(start, len(starts)) for start in cut]
            self.splits.append((np.array(parts["train"]), np.array(parts["test"])))

        self.starts = np.fromiter(starts, dtype=int, count=len(starts))
        self.signal = _WindowSignal(values, self.starts, self.window)
        self.labels = pd.Series(row_labels[self.starts])
        self.recording = np.searchsorted([begin for begin, _ in recordings], self.starts,
                                         side="right") - 1
        self.recording_count = len(recordings)

    def inner_splits(self, train_idx, max_folds=3):
        """Blocked splits of one training part for parameter selection.

        Returned positions are relative to ``train_idx``. Training windows closer than
        the gap to a validation window are left out.
        """
        starts, recording = self.starts[train_idx], self.recording[train_idx]
        members = [np.flatnonzero(recording == item) for item in np.unique(recording)]
        members = [rows[np.argsort(starts[rows])] for rows in members]
        folds = min(max_folds, *(len(rows) for rows in members))
        if folds < 2:
            raise ValueError("Parameter selection requires two training windows per recording")
        splits = []
        for fold in range(folds):
            train, validation = [], []
            for rows in members:
                held_out = np.array_split(rows, folds)[fold]
                distance = np.abs(starts[rows][:, None] - starts[held_out][None, :]).min(axis=1)
                kept = rows[distance >= self.window + self.gap]
                if not len(kept):
                    raise ValueError("Recordings are too short for blocked parameter selection")
                train.append(kept)
                validation.append(held_out)
            splits.append((np.sort(np.concatenate(train)), np.sort(np.concatenate(validation))))
        return splits

    def describe(self):
        return {
            "source": "contiguous recordings (consecutive rows with one class label)",
            "recordings": self.recording_count,
            "window_samples": self.window,
            "gap_samples": self.gap,
        }
