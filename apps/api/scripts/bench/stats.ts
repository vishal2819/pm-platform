/**
 * Percentile and summary helpers for the benchmark harness. Kept dependency-free and
 * separate from the runner so the nearest-rank definition is unit-tested.
 */

export interface Summary {
  count: number;
  min: number;
  mean: number;
  p50: number;
  p95: number;
  max: number;
}

/**
 * Nearest-rank percentile: sorts a copy ascending and picks the value at 1-based rank
 * `ceil(p / 100 * n)`, clamped to `[1, n]`. For `1..100` that gives p50 = 50 and p95 = 95.
 *
 * Throws on empty input rather than returning NaN, so an empty measurement window fails
 * loudly instead of publishing a meaningless number.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    throw new Error('percentile requires at least one value');
  }
  if (!Number.isFinite(p) || p < 0 || p > 100) {
    throw new Error(`percentile requires p between 0 and 100, got ${p}`);
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(Math.max(rank, 1), sorted.length) - 1;
  return sorted[index]!;
}

/** Min/mean/nearest-rank p50/p95/max for a non-empty sample set. */
export function summarize(values: readonly number[]): Summary {
  if (values.length === 0) {
    throw new Error('summarize requires at least one value');
  }
  let min = values[0]!;
  let max = values[0]!;
  let total = 0;
  for (const value of values) {
    total += value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return {
    count: values.length,
    min,
    mean: total / values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max,
  };
}
