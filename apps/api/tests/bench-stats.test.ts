import { describe, expect, it } from 'vitest';
import { percentile, summarize } from '../scripts/bench/stats.js';

const oneToHundred = Array.from({ length: 100 }, (_, index) => index + 1);

describe('percentile (nearest rank)', () => {
  it('returns p50 and p95 on 1..100', () => {
    expect(percentile(oneToHundred, 50)).toBe(50);
    expect(percentile(oneToHundred, 95)).toBe(95);
    expect(percentile(oneToHundred, 100)).toBe(100);
  });

  it('handles an odd-sized set', () => {
    expect(percentile([3, 1, 2], 50)).toBe(2);
    expect(percentile([3, 1, 2], 95)).toBe(3);
  });

  it('handles an even-sized set', () => {
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([4, 1, 3, 2], 95)).toBe(4);
  });

  it('returns the only value for a single sample', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 95)).toBe(7);
  });

  it('throws on empty input', () => {
    expect(() => percentile([], 50)).toThrow(/at least one value/);
    expect(() => summarize([])).toThrow(/at least one value/);
  });
});

describe('summarize', () => {
  it('reports count, min, mean, p50, p95 and max', () => {
    expect(summarize([1, 2, 3, 4])).toEqual({
      count: 4,
      min: 1,
      mean: 2.5,
      p50: 2,
      p95: 4,
      max: 4,
    });
  });
});
