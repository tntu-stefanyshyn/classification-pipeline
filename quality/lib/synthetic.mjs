// Synthetic data: generated from a fixed seed, so every machine gets the same bytes.

export const createRandom = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

/** A feature table in the format of docs/user-guide/dataset-format.md: two classes, dot decimals. */
export const createDataset = ({ rowsPerClass = 60, channels = 4, seed = 20261230 } = {}) => {
  const random = createRandom(seed);
  const noise = () => (random() + random() + random() + random() - 2) * 1.2;
  const header = [
    'class',
    ...Array.from({ length: channels }, (_, index) => `channel_${index + 1}`),
  ];
  const lines = [header.join(';')];
  for (let index = 0; index < rowsPerClass; index += 1) {
    for (const [label, shift] of [
      ['relaxed', -0.6],
      ['focused', 0.6],
    ]) {
      const values = Array.from({ length: channels }, (_, channel) =>
        (shift * (channel % 2 ? -1 : 1) + noise()).toFixed(3)
      );
      lines.push([label, ...values].join(';'));
    }
  }
  return `${lines.join('\n')}\n`;
};

const FOLDS = 5;

/** A result with the fields the compute container sends, so answers have a realistic size. */
export const createResult = (seed) => {
  const random = createRandom(seed);
  const base = 0.6 + random() * 0.3;
  const scores = () =>
    Array.from({ length: FOLDS }, () => Number(Math.min(1, base + random() * 0.08).toFixed(4)));
  const accuracyScores = scores();
  const f1Scores = scores();
  const rocAucScores = scores();
  const cvDuration = Number((0.5 + random() * 4).toFixed(4));
  const search = {
    method: 'optuna.TPESampler',
    budgetSeconds: 1800,
    folds: accuracyScores.map((score, index) => ({
      configuration: {
        path: [
          {
            stage: 'CLASSIFICATION',
            technology: 'SVM',
            settings: [
              { key: 'c', value: (0.1 + random() * 10).toFixed(4) },
              { key: 'kernel', value: 'rbf' },
              { key: 'gamma', value: 'scale' },
            ],
          },
        ],
      },
      score,
      trialCount: 40 + index,
      completedTrialCount: 40 + index,
    })),
  };
  return {
    accuracyScores,
    f1Scores,
    rocAucScores,
    optimizationIntermediateScores: accuracyScores.map((accuracy, index) =>
      Number(Math.hypot(accuracy, f1Scores[index], rocAucScores[index]).toFixed(4))
    ),
    confusionMatrixes: accuracyScores.map((accuracy) => {
      const hits = Math.round(12 * accuracy);
      return [
        [hits, 12 - hits],
        [12 - hits, hits],
      ];
    }),
    channelNames: ['focused', 'relaxed'],
    classifierClass: 'sklearn.svm._classes.SVC',
    classifierLibrary: 'scikit-learn',
    completedFoldCount: FOLDS,
    cvDuration,
    duration: Number((1800 + cvDuration).toFixed(4)),
    predictionDataPercent: 20,
    predictionSampleCount: 24,
    predictionSampleCounts: Array.from({ length: FOLDS }, () => 24),
    sampleCount: 120,
    hyperparameterSearch: JSON.stringify(search),
  };
};
