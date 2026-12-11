import { describe, expect, it } from 'vitest';
import {
  isCompleteYear,
  mildColdShifts,
  normalFor,
  normalsYears,
  type DailySeries,
} from '../src/core/normals.js';
import { eachDay } from '../src/core/dates.js';

describe('normals (R15)', () => {
  it('uses the last N complete years', () => {
    expect(normalsYears('2026-12-09', 3)).toEqual([2023, 2024, 2025]);
  });

  it('AC18: the mean of the same calendar day over N years', () => {
    const series: DailySeries = {
      '2023-12-20': 1,
      '2024-12-20': 2,
      '2025-12-20': 3,
      '2026-12-20': 9,
    };
    expect(normalFor('2026-12-20', series, [2023, 2024, 2025])).toBeCloseTo(2, 9);
  });

  it('AC19: 29 February is the mean of the 28 February and 1 March normals', () => {
    const series: DailySeries = {
      '2023-02-28': 0,
      '2023-03-01': 2,
      '2024-02-28': 4,
      '2024-02-29': 100,
      '2024-03-01': 6,
    };
    const years = [2023, 2024];
    const expected =
      (normalFor('2027-02-28', series, years)! + normalFor('2027-03-01', series, years)!) / 2;
    expect(normalFor('2028-02-29', series, years)).toBeCloseTo(expected, 9);
    expect(expected).toBeCloseTo(3, 9);
  });

  it('returns null when no year has the day', () => {
    expect(normalFor('2026-12-20', {}, [2025])).toBeNull();
  });
});

describe('mild and cold shifts (R16)', () => {
  it('AC20: year means 0…9 give +3.6 and −3.6', () => {
    const years = Array.from({ length: 10 }, (_, i) => 2016 + i);
    const series: Record<string, number> = {};
    years.forEach((year, i) => {
      series[`${year}-12-20`] = i - 1;
      series[`${year}-12-21`] = i + 1;
    });
    const shifts = mildColdShifts(['2026-12-20', '2026-12-21'], series, years);
    expect(shifts.mildC).toBeCloseTo(3.6, 9);
    expect(shifts.coldC).toBeCloseTo(-3.6, 9);
  });

  it('maps normal days across New Year to the same calendar days of each year', () => {
    const series: DailySeries = {
      '2024-12-31': 0,
      '2024-01-01': 0,
      '2025-12-31': 10,
      '2025-01-01': 10,
    };
    const shifts = mildColdShifts(['2026-12-31', '2027-01-01'], series, [2024, 2025]);
    expect(shifts.mildC).toBeCloseTo(4, 9);
    expect(shifts.coldC).toBeCloseTo(-4, 9);
  });

  it('leaves out years that lack a value for any normal day', () => {
    const series: DailySeries = {
      '2023-12-20': 0,
      '2023-12-21': 0,
      '2024-12-20': 10,
      '2024-12-21': 10,
      // 2025 has only one of the two days; its partial mean would add a third year.
      '2025-12-20': 100,
    };
    const shifts = mildColdShifts(['2026-12-20', '2026-12-21'], series, [2023, 2024, 2025]);
    expect(shifts.mildC).toBeCloseTo(4, 9);
    expect(shifts.coldC).toBeCloseTo(-4, 9);
  });

  it('gives no shift without data or normal days', () => {
    expect(mildColdShifts([], {}, [2025])).toEqual({ mildC: 0, coldC: 0 });
  });
});

describe('complete years', () => {
  it('needs every day of the year', () => {
    const series: Record<string, number> = {};
    for (const day of eachDay('2024-01-01', '2024-12-31')) series[day] = 1;
    expect(isCompleteYear(series, 2024)).toBe(true);
    delete series['2024-02-29'];
    expect(isCompleteYear(series, 2024)).toBe(false);
  });
});
