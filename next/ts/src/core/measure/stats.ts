// Small statistics shared by `jig measure` and `jig metrics`. Kept apart from measure.ts, which imports every knowledge
// report, so the metrics code does not load them for a median.

/** `_measure_median`: the lower median of the numbers, 0 for none. */
export function lowerMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.trunc((sorted.length + 1) / 2) - 1] as number;
}

/** The nearest-rank percentile: the ceil(p*n)-th value in ascending order; 0 for none. */
export function nearestRank(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length - 1e-9)));
  return sorted[rank - 1] as number;
}
