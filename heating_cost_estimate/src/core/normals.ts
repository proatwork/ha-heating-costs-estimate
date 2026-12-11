/** Normal outdoor values (R15) and the mild and cold shifts (R16). */
import { addDays, isLeapYear } from './dates.js';
import { mean, percentileInclusive } from './math.js';
import type { IsoDate } from './types.js';

/** Percentiles of the year means that set the mild and cold shifts (R16). */
export const MILD_PERCENTILE = 0.9;
export const COLD_PERCENTILE = 0.1;
const LEAP_DAY = '02-29';

/** Historical daily means in °C, keyed by ISO date. */
export type DailySeries = Readonly<Record<IsoDate, number>>;

/** The last N complete years before the year of today, oldest first. */
export function normalsYears(today: IsoDate, years: number): number[] {
  const current = Number(today.slice(0, 4));
  return Array.from({ length: years }, (_, i) => current - years + i);
}

/**
 * The value of a calendar day (MM-DD) in one year. 29 February uses the mean of 28 February and
 * 1 March of that year (R15), so leap and other years count alike.
 */
function yearValue(series: DailySeries, year: number, monthDay: string): number | null {
  if (monthDay === LEAP_DAY) {
    const feb28 = series[`${year}-02-28`];
    const mar1 = series[`${year}-03-01`];
    return feb28 === undefined || mar1 === undefined ? null : (feb28 + mar1) / 2;
  }
  // A year has no such day only for 29 February, handled above.
  return series[`${year}-${monthDay}`] ?? null;
}

/** Mean of the same calendar day over the window years; null when no year has data. */
export function normalFor(
  date: IsoDate,
  series: DailySeries,
  years: readonly number[],
): number | null {
  const monthDay = date.slice(5);
  const values = years
    .map((year) => yearValue(series, year, monthDay))
    .filter((value): value is number => value !== null);
  return mean(values);
}

export interface Shifts {
  mildC: number;
  coldC: number;
}

/**
 * R16: for each window year, the mean outdoor value of the normal days (by calendar day). The
 * mild shift is the 90th percentile of these year means minus their mean, the cold shift the
 * 10th percentile minus their mean. Each normal day maps to the same calendar day of every
 * window year, also when the cycle crosses New Year. Only years with a value for every normal
 * day count: the mean of a partial year would compare different days.
 */
export function mildColdShifts(
  normalDays: readonly IsoDate[],
  series: DailySeries,
  years: readonly number[],
): Shifts {
  const yearMeans: number[] = [];
  for (const year of years) {
    const values = normalDays
      .map((day) => yearValue(series, year, day.slice(5)))
      .filter((value): value is number => value !== null);
    if (values.length !== normalDays.length) continue;
    const yearMean = mean(values);
    if (yearMean !== null) yearMeans.push(yearMean);
  }
  const overall = mean(yearMeans);
  if (overall === null) return { mildC: 0, coldC: 0 };
  return {
    mildC: (percentileInclusive(yearMeans, MILD_PERCENTILE) ?? overall) - overall,
    coldC: (percentileInclusive(yearMeans, COLD_PERCENTILE) ?? overall) - overall,
  };
}

/** True when the series has every day of the year. */
export function isCompleteYear(series: DailySeries, year: number): boolean {
  const days = isLeapYear(year) ? 366 : 365;
  let day = `${year}-01-01`;
  for (let i = 0; i < days; i++, day = addDays(day, 1)) {
    if (series[day] === undefined) return false;
  }
  return true;
}
