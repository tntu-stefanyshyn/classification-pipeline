# Dataset format

An experiment reads one semicolon-delimited CSV. A path with CSP or Artifact Subspace Reconstruction
(ASR) classifies whole EEG epochs. Other paths classify the feature rows described below. The file
contents are checked when computation starts.

## Requirements

| Requirement                     | Details                                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File type                       | A `.csv` file whose type is empty, `text/csv`, `application/vnd.ms-excel` or `text/plain`. Anything else is rejected with "Only CSV files are supported." |
| Separator                       | A semicolon (`;`). A comma-separated file is rejected.                                                                                                    |
| Header                          | The first row holds the column names.                                                                                                                     |
| Columns                         | At least 3: the class label followed by at least 2 feature columns.                                                                                       |
| First column                    | The class label of the row: text or a number, except the values listed below the table. Spaces around the value are removed.                              |
| Other columns                   | Numeric features only. Use a dot as the decimal separator (`1.25`, not `1,25`).                                                                           |
| Missing values                  | Not allowed. Every cell must be filled.                                                                                                                   |
| Infinite values (`inf`, `-inf`) | Not allowed.                                                                                                                                              |
| Rows                            | At least 1 data row below the header; see [Classification requirements](#classification-requirements) for the minimum that a run needs.                   |

**Class labels that count as missing values.** The file is read with pandas, which treats some
texts as an empty cell, so a file whose first column contains one of them is rejected as invalid
(see [what happens with a wrong file](#what-happens-with-a-wrong-file)). The rejected labels are
`NA`, `N/A`, `n/a`, `NULL`, `null`, `NaN`, `nan`, `None`, `<NA>`, `#N/A`, `#N/A N/A`, `#NA`,
`-NaN`, `-nan`, `-1.#IND`, `-1.#QNAN`, `1.#IND` and `1.#QNAN`. The check is case-sensitive: `none`,
`NAN`, `Na` and `Null` are accepted. Rename such labels (for example `NA` to `class_na`) before you
upload the file.

## EEG epochs for CSP and ASR

Use one row per time sample. The required columns are `class`, `epoch_id`, `sample`, and
`sampling_rate_hz`. Each remaining column is an EEG channel in volts, apart from the optional
`asr_clean` flag. Include at least two channels. Every epoch must have the same number of samples,
with integer indices from 0 through the last sample. The class and calibration flag must be constant
within each epoch, and the sampling rate must be positive and constant across the file.

```csv
class;epoch_id;sample;sampling_rate_hz;asr_clean;C3;C4
left;trial-01;0;128;1;0.0000012;-0.0000021
left;trial-01;1;128;1;0.0000014;-0.0000019
```

The excerpt shows the first two samples of one epoch. Supply multiple complete epochs per class.
The splitting requirements below apply to epochs for these paths. Every sample of an epoch stays
in the same part of a split.

- **ASR** uses the first epoch marked `asr_clean=1` in file order among that split's training epochs.
  Mark only inspected clean recordings with that flag. Use a sampling rate above 82 Hz and epochs
  at least five seconds long and at least ten ASR windows long. Every training split needs a
  marked epoch. The ASR settings are `cutoff` (default 20 standard deviations) and `window_ms`
  (default 500 ms).
- **CSP** learns spatial filters from the training epochs and their class labels. Set
  `n_components` within the signal rank. `reg=auto` selects Ledoit–Wolf. When ASR does not follow
  CSP directly, CSP generates one average-power feature per selected component per epoch:
  `log=true` returns log power, and `log=false` standardizes the component powers using training
  statistics.
- The worker runs the nodes in the order of the graph path and never reorders them. CSP and ASR
  need time samples (epochs × channels × samples); ICA and PCA turn each epoch into one feature
  row. A path in which ICA or PCA, or CSP with average-power output, precedes ASR or CSP is
  rejected with an error that names both steps.
- **CSP → ASR**: CSP projects the channels onto its components and keeps the time axis
  (`csp_space`). ASR is calibrated on the marked clean training epoch transformed by the same CSP
  filters, in the CSP component space (`CSP1`, `CSP2`, …), and reconstructs the component time
  series. The output of the CSP node, one average-power feature per component with the node's
  `log` setting, is then computed from the reconstructed components and passed to ICA, PCA, or the
  classifier. The calibration epoch must still be at least five seconds long, and its components
  must have full rank. CSP learns its filters before ASR cleans the data, so strong artifacts in
  training epochs can distort the filters; ASR → CSP avoids this.
- **ASR → CSP**: ASR reconstructs the channel signals first, then CSP extracts power features. If
  the path includes ASR without CSP, the reconstructed time samples become features.
- In every split, CSP and ASR use only that split's training epochs. Prediction epochs pass through
  the fitted transformations and are never used to fit CSP or to calibrate ASR, even when they are
  marked `asr_clean=1`.
- The GraphQL field `computingResult.eegProcessing` contains the JSON execution record: the
  executed step order (`order`, with `csp_power` after ASR for CSP → ASR), and for each step its fitted parameters and input and output shape
  per epoch, plus the ASR channel or component names, calibration epoch ID and calibration space,
  and the worker source SHA-256.

## Continuous recordings without epochs

A CSV with only a class column and channel columns can also hold continuous recordings: each run of
consecutive rows with one label is one recording, and its rows must be in time order. Paths that end
with **CNN** always read such a file as windows (500 rows by default). Fill in **Window length** in the
graph settings to evaluate every path, including CSP, ASR, SVM and MLP, on the same windows; do this
whenever you compare CNN with other classifiers. ASR also needs the **Sampling rate**. The training
and prediction windows come from different parts of a recording with a gap between them. Each
recording must be long enough for at least two training windows and one prediction window per
split; parameter selection needs more.

## Classification requirements

A file that follows the table above can still fail when the classification starts. The computation
splits the rows several times into a training part and a prediction part, keeping the share of
every class in both parts approximately (a stratified random split). The size of the prediction part is set by
**Prediction data percentage** in the graph settings (not by the number of splits). This gives
these requirements:

Automatic parameter selection also splits each training part internally. Every
outer training part must contain **at least two examples of every class** (epochs
for EEG paths), or the run fails before selection. ASR reserves one marked clean
epoch from the outer training part for calibration in every inner split; after
reserving it, at least two examples per class must remain. Prediction epochs
cannot be used for calibration. Use more examples and clean epochs for reliable splits.

| Requirement                                  | Details                                                                                   |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| At least two classes                         | The first column must contain at least two different labels.                              |
| At least two rows per class                  | A class with a single row cannot be present in both the training and the prediction part. |
| Prediction part not smaller than the classes | The prediction part (rows × percentage) must hold at least one row for every class.       |
| Training part not smaller than the classes   | The training part (the remaining rows) must also hold at least one row for every class.   |

For example, the 60-row example below has two classes, so the prediction part must have at
least 2 rows. A **Prediction data percentage** of 1% gives only 1 row and the run fails; choose a
larger percentage. A file with a single data row fails because its training part is empty.

The split only approximates the share of every class, so even a file that meets all four
requirements can leave a small class out of the prediction part. For example, with 98 rows in one
class and 2 in the other, a 20% prediction part contained neither of the two rows in any of 20
random splits that we tried. ROC AUC cannot be calculated for a prediction part with one class,
and in the tested version of the worker the run then fails when it sends the result, with
`Out of range float values are not JSON compliant`. As a practical rule, give the smallest class
enough rows for about 10 of them to fall into the prediction part (for example, 50 rows at 20%).

See [Troubleshooting](troubleshooting.md#the-run-fails-because-of-the-classes-or-the-traintest-split)
for the errors and the fix.

## File size

The classifier gets slower much faster than the number of rows grows. In a test, a file with
180,000 rows needed hours for four pipelines, while a 6,000-row sample of it finished in a few
minutes. Try the workflow on a stratified sample first (the same share of every class). See also
[Troubleshooting](troubleshooting.md#computations-take-hours-on-a-large-file).

## Example

[`example-dataset.csv`](example-dataset.csv) is a feature-table file for a classification path without CSP or ASR:
60 rows, two classes (`relaxed` and `focused`, 30 rows each) and four numeric columns.

```csv
class;channel_1;channel_2;channel_3;channel_4
focused;1.212;0.561;1.620;-1.513
relaxed;-1.509;0.186;-1.076;-0.239
focused;0.494;-1.864;1.879;-0.807
```

## What happens with a wrong file

The computation fails, the pipeline goes back to **Idle**, and the error is shown in the **Current
message** of the pipeline results (the **i** button in the pipeline row).

| Problem in the file                       | Error in the pipeline results                                        |
| ----------------------------------------- | -------------------------------------------------------------------- |
| Comma instead of a semicolon              | The run fails with "Невалідний файл".                                |
| Decimal comma (`1,5`) in a feature column | The run fails with "Невалідний файл".                                |
| Text in a feature column                  | The run fails with "Невалідний файл".                                |
| An empty cell                             | The run fails with "Невалідний файл".                                |
| `inf` in a feature column                 | The run fails with "Невалідний файл".                                |
| A class label such as `NA` or `null`      | The run fails with "Невалідний файл".                                |
| Only the label and one feature column     | The run fails with "Невалідний файл".                                |
| A header row and no data rows             | The run fails with `EEG_FILE_EMPTY`.                                 |
| A completely empty file                   | The run fails with a pandas error ("No columns to parse from file"). |

"Невалідний файл" means "Invalid file". See [Troubleshooting](troubleshooting.md#the-run-fails-with-невалідний-файл-or-eeg_file_empty) for the fix.

The checks above were run against the file validation code of the computation job
(`aws-jobs/src/aws_jobs/compute_handler.py`).
