const sorted = (values) => [...values].sort((left, right) => left - right);

/** Nearest-rank percentile: the smallest value that at least `percent` % of the values do not exceed. */
export const percentile = (values, percent) => {
  if (values.length === 0) return null;
  return sorted(values)[Math.max(0, Math.ceil((percent / 100) * values.length) - 1)];
};

export const median = (values) => {
  if (values.length === 0) return null;
  const ordered = sorted(values);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
};

export const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
