import { describe, expect, it } from 'vitest';
import { degreeDays } from '../src/core/hdd.js';

describe('degree-days (Definitions, AC20b)', () => {
  it('is 0 at the heating-off threshold and T_in − G − T_out below it', () => {
    expect(degreeDays(21, 15.0, 2, 15)).toBe(0);
    expect(degreeDays(21, 14.9, 2, 15)).toBeCloseTo(4.1, 9);
  });

  it('is never negative', () => {
    expect(degreeDays(16, 14.9, 2, 15)).toBe(0);
  });
});
