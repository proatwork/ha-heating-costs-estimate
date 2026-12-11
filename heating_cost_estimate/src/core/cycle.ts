/** Current cycle and day sources (R6, R17, R18). */
import { addDays, daysInclusive, makeDate, maxDate, minDate, yearOf } from './dates.js';
import type { DaySource, IsoDate } from './types.js';

/** Days after today that use the forecast (Definitions: day source). */
export const FORECAST_DAYS = 7;

export interface CycleInput {
  /** End of the most recent bill; null with no bills. */
  lastBillEnd: IsoDate | null;
  cycleStartDay: number;
  override: IsoDate | null;
  today: IsoDate;
}

export interface Cycle {
  start: IsoDate;
  end: IsoDate;
  measuredDays: number;
  forecastDays: number;
  normalDays: number;
  /** True when today is after the cycle end (R18). */
  awaitingBill: boolean;
}

/** Last day of the default cycle that contains `date`. */
export function defaultCycleEnd(date: IsoDate, cycleStartDay: number): IsoDate {
  const year = yearOf(date);
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  // The default cycle that contains the date ends the day before the next start day.
  const nextStartMonth = day >= cycleStartDay ? month + 1 : month;
  return addDays(makeDate(year, nextStartMonth, cycleStartDay), -1);
}

/** Source of a day relative to today: today and earlier are measured (Definitions). */
export function daySource(date: IsoDate, today: IsoDate): DaySource {
  if (date <= today) return 'measured';
  if (date <= addDays(today, FORECAST_DAYS)) return 'forecast';
  return 'normal';
}

/** Days of the inclusive range [from, to] that fall inside [start, end]. */
function countWithin(from: IsoDate, to: IsoDate, start: IsoDate, end: IsoDate): number {
  const first = maxDate(from, start);
  const last = minDate(to, end);
  return last < first ? 0 : daysInclusive(first, last);
}

/** Returns null when there are no bills. */
export function currentCycle(input: CycleInput): Cycle | null {
  if (input.lastBillEnd === null) return null;
  const start = addDays(input.lastBillEnd, 1);
  // An override before the start cannot end this cycle (a bill changed after it was set).
  const end =
    input.override !== null && input.override >= start
      ? input.override
      : defaultCycleEnd(start, input.cycleStartDay);
  const { today } = input;
  const measuredDays = countWithin(start, today, start, end);
  const forecastDays = countWithin(addDays(today, 1), addDays(today, FORECAST_DAYS), start, end);
  const normalDays = daysInclusive(start, end) - measuredDays - forecastDays;
  return { start, end, measuredDays, forecastDays, normalDays, awaitingBill: today > end };
}
