"""EEG epoch input and fold-local spatial processing."""

from dataclasses import dataclass
from importlib.metadata import version

import numpy as np
import pandas as pd


@dataclass
class Epochs:
    signal: np.ndarray
    labels: pd.Series
    channels: list[str]
    sampling_rate: float
    calibration: np.ndarray
    ids: list[str]

    @classmethod
    def from_dataframe(cls, frame: pd.DataFrame):
        required = {"class", "epoch_id", "sample", "sampling_rate_hz"}
        if missing := required.difference(frame.columns):
            raise ValueError(f"EEG CSV requires columns: {', '.join(sorted(missing))}")
        channels = [name for name in frame if name not in required | {"asr_clean"}]
        if len(channels) < 2:
            raise ValueError("EEG CSV requires at least two channel columns")
        if frame.empty or frame.isna().any().any():
            raise ValueError("EEG CSV contains missing data")
        rates = pd.to_numeric(frame["sampling_rate_hz"]).unique()
        if len(rates) != 1 or not np.isfinite(rates[0]) or rates[0] <= 0:
            raise ValueError("sampling_rate_hz must be positive and constant")
        samples = pd.to_numeric(frame["sample"])
        flags = pd.to_numeric(frame.get("asr_clean", pd.Series(0, index=frame.index)))
        if not flags.isin([0, 1]).all():
            raise ValueError("asr_clean must be 0 or 1")
        values = frame[channels].to_numpy(dtype=float)
        if not np.isfinite(values).all():
            raise ValueError("EEG channels must contain finite values")
        labels = frame["class"].astype(str).str.strip()
        ids = frame["epoch_id"].astype(str).str.strip()
        if labels.eq("").any() or ids.eq("").any():
            raise ValueError("class and epoch_id must be nonempty")

        epochs, epoch_labels, calibration, epoch_ids = [], [], [], []
        for epoch_id, rows in frame.groupby(ids, sort=False).indices.items():
            order = rows[np.argsort(samples.iloc[rows].to_numpy())]
            count = len(order)
            if count < 2 or not np.array_equal(samples.iloc[order], np.arange(count)):
                raise ValueError(f"Epoch {epoch_id}: sample must run from 0 without gaps")
            if epochs and count != epochs[0].shape[1]:
                raise ValueError("EEG epochs must have equal sample counts")
            if labels.iloc[order].nunique() != 1 or flags.iloc[order].nunique() != 1:
                raise ValueError(f"Epoch {epoch_id}: class and asr_clean must be constant")
            epochs.append(values[order].T)
            epoch_labels.append(labels.iloc[order[0]])
            calibration.append(bool(flags.iloc[order[0]]))
            epoch_ids.append(epoch_id)
        return cls(
            np.stack(epochs), pd.Series(epoch_labels), channels, float(rates[0]),
            np.array(calibration), epoch_ids,
        )


def _boolean(settings, key, default):
    value = settings.get(key, default).lower()
    if value not in {"true", "false", "1", "0"}:
        raise ValueError(f"CSP {key} must be a boolean")
    return value in {"true", "1"}


CSP_OUTPUTS = {"average_power", "csp_space"}


def csp_component_names(count):
    return [f"CSP{index}" for index in range(1, count + 1)]


def _require_time_series(name, *arrays):
    for array in arrays:
        if np.ndim(array) != 3:
            raise ValueError(
                f"{name} requires epochs x channels x samples input, got shape {np.shape(array)}"
            )
    if len({np.shape(array)[1:] for array in arrays}) != 1:
        raise ValueError(f"{name} training and validation epochs must have the same shape")


def apply_csp(train, labels, validation, settings, transform_into="average_power"):
    """Fit CSP on training epochs only and transform training and validation epochs.

    ``average_power`` returns one feature per component. ``csp_space`` keeps the
    time axis (epochs x components x samples) for a following time-domain step.
    """
    from mne.decoding import CSP

    if transform_into not in CSP_OUTPUTS:
        raise ValueError(f"Unsupported CSP output: {transform_into}")
    _require_time_series("CSP", train, validation)
    n_components = int(settings.get("n_components", min(4, train.shape[1])))
    if not 1 <= n_components <= train.shape[1]:
        raise ValueError("CSP n_components must be between 1 and the channel count")
    if len(np.unique(labels)) < 2:
        raise ValueError("CSP requires at least two classes in the training split")
    reg = settings.get("reg", "auto").lower()
    if reg not in {"auto", "none", "ledoit_wolf", "oas"}:
        reg = float(reg)
    # MNE accepts only log=None for component time series (csp_space). The
    # node's log setting then applies to the component power computed after
    # the following time-domain step (see csp_component_power).
    log = None if transform_into == "csp_space" else _boolean(settings, "log", "true")
    params = {
        "n_components": n_components,
        "reg": {"auto": "ledoit_wolf", "none": None}.get(reg, reg),
        "log": log,
        "cov_est": settings.get("cov_est", "concat"),
        "norm_trace": _boolean(settings, "norm_trace", "false"),
        "transform_into": transform_into,
    }
    csp = CSP(**params).fit(train, np.asarray(labels))
    if n_components > csp.filters_.shape[0]:
        raise ValueError("CSP n_components exceeds the fitted signal rank")
    train_features, validation_features = csp.transform(train), csp.transform(validation)
    if not np.isfinite(train_features).all() or not np.isfinite(validation_features).all():
        raise ValueError("CSP produced non-finite output")
    info = {
        "algorithm": "mne.decoding.CSP", "library_version": version("mne"),
        "parameters": params,
    }
    if transform_into == "csp_space":
        info["output_channels"] = csp_component_names(n_components)
        info["power_log"] = _boolean(settings, "log", "true")
    return train_features, validation_features, info


def csp_component_power(train, validation, log):
    """Average power per CSP component, as MNE CSP ``average_power`` computes it.

    Used for CSP -> ASR: the CSP node's power output is computed from the
    ASR-reconstructed component time series. ``log=False`` standardizes with
    training statistics only.
    """
    _require_time_series("CSP component power", train, validation)
    train_power, validation_power = (train ** 2).mean(axis=2), (validation ** 2).mean(axis=2)
    parameters = {"log": bool(log), "source": "mne.decoding.CSP average_power formula"}
    if log:
        if (train_power <= 0).any() or (validation_power <= 0).any():
            raise ValueError("CSP component power must be positive for log=true")
        train_power, validation_power = np.log(train_power), np.log(validation_power)
    else:
        mean, std = train_power.mean(axis=0), train_power.std(axis=0)
        if (std <= 0).any():
            raise ValueError("CSP component power has zero variance across training epochs")
        train_power, validation_power = (train_power - mean) / std, (validation_power - mean) / std
        parameters.update(train_mean=mean.tolist(), train_std=std.tolist())
    if not np.isfinite(train_power).all() or not np.isfinite(validation_power).all():
        raise ValueError("CSP component power is not finite")
    return train_power, validation_power, {"algorithm": "csp_component_power",
                                           "parameters": parameters}


def clean_samples(signal, sampling_rate, settings):
    """Mark samples of a channels x samples training signal that ASRpy considers clean."""
    from asrpy.asr import ASR, clean_windows

    defaults = ASR(sfreq=sampling_rate, win_len=float(settings.get("window_ms", "500")) / 1000)
    _, mask = clean_windows(
        signal, sfreq=sampling_rate, win_len=defaults.win_len, win_overlap=defaults.win_overlap,
        max_bad_chans=defaults.max_bad_chans, min_clean_fraction=defaults.min_clean_fraction,
        max_dropout_fraction=defaults.max_dropout_fraction,
    )
    return mask[0]


def apply_asr(epochs, calibration, channels, sampling_rate, settings, clean_mask=None):
    """Calibrate ASR on training data and reconstruct ``epochs``.

    With ``clean_mask`` the marked calibration samples are used as they are. Otherwise
    ASRpy selects clean windows of the calibration signal itself.
    """
    from asrpy import ASR
    from asrpy.asr import asr_calibrate
    from mne import create_info
    from mne.io import RawArray

    if np.ndim(epochs) != 3 or np.ndim(calibration) != 2:
        raise ValueError(
            "ASR requires epochs x channels x samples input and a channels x samples "
            f"calibration signal, got {np.shape(epochs)} and {np.shape(calibration)}"
        )
    if not epochs.shape[1] == calibration.shape[0] == len(channels):
        raise ValueError(
            f"ASR input has {epochs.shape[1]} channels/components, its calibration signal "
            f"has {calibration.shape[0]} and {len(channels)} names were given"
        )
    if clean_mask is not None:
        calibration = calibration[:, clean_mask]
    if len(set(channels)) != len(channels):
        raise ValueError("ASR channel/component names must be unique")
    cutoff = float(settings.get("cutoff", "20"))
    win_len = float(settings.get("window_ms", "500")) / 1000
    if sampling_rate <= 82:
        raise ValueError("ASRpy requires sampling_rate_hz above 82 Hz for its default filter")
    if not np.isfinite(cutoff) or cutoff <= 0:
        raise ValueError("ASR cutoff must be finite and positive")
    if not np.isfinite(win_len) or round(sampling_rate * win_len) < 2:
        raise ValueError("ASR window_ms must span at least two samples")
    if calibration.shape[1] < max(5 * sampling_rate, 10 * win_len * sampling_rate):
        raise ValueError(
            "ASR requires a marked training epoch of at least 5 seconds and 10 windows"
            if clean_mask is None else
            "ASR found less than 5 seconds or 10 windows of clean signal in the training windows"
        )
    if epochs.shape[-1] < max(win_len * sampling_rate, 0.25 * sampling_rate, 33):
        raise ValueError("EEG epoch is too short for the ASR processing window")

    info = create_info(channels, sampling_rate, ch_types="eeg")
    asr = ASR(sfreq=sampling_rate, cutoff=cutoff, win_len=win_len)
    if np.linalg.matrix_rank(calibration) < len(channels):
        raise ValueError("ASR calibration channels/components must have full rank")
    try:
        if clean_mask is None:
            asr.fit(RawArray(calibration, info, verbose=False))
        else:
            # ASR.fit would repeat the selection. CSP components concentrate the power of
            # single classes, so there it would reject almost the whole signal.
            asr.M, asr.T = asr_calibrate(
                calibration, sfreq=asr.sfreq, cutoff=asr.cutoff, blocksize=asr.blocksize,
                win_len=asr.win_len, win_overlap=asr.win_overlap,
                max_dropout_fraction=asr.max_dropout_fraction,
                min_clean_fraction=asr.min_clean_fraction, ab=(asr.A, asr.B), method=asr.method,
            )
            asr._fitted = True
    except (IndexError, ValueError, np.linalg.LinAlgError) as exc:
        raise ValueError(
            "ASR calibration failed on the marked clean training epoch "
            f"({type(exc).__name__}: {exc}); mark a longer or cleaner asr_clean epoch"
            if clean_mask is None else
            "ASR calibration failed on the clean part of the training windows "
            f"({type(exc).__name__}: {exc})"
        ) from exc
    if not np.isfinite(asr.M).all() or not np.isfinite(asr.T).all():
        raise ValueError("ASR calibration produced non-finite matrices")
    reconstructed = np.stack([
        asr.transform(RawArray(epoch, info, verbose=False)).get_data()
        for epoch in epochs
    ])
    if reconstructed.shape != epochs.shape or not np.isfinite(reconstructed).all():
        raise ValueError("ASR produced invalid EEG epochs")
    return reconstructed, {
        "algorithm": "asrpy.ASR",
        "library_version": version("asrpy"),
        "channels": list(channels),
        "parameters": {
            "sfreq": sampling_rate, "cutoff": cutoff, "win_len": win_len,
            "blocksize": asr.blocksize, "win_overlap": asr.win_overlap,
            "max_dropout_fraction": asr.max_dropout_fraction,
            "min_clean_fraction": asr.min_clean_fraction,
            "max_bad_chans": asr.max_bad_chans, "method": asr.method,
            "lookahead": 0.25, "stepsize": 32, "maxdims": 0.66, "mem_splits": 3,
        },
    }
