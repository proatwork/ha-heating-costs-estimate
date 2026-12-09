/** Current cycle and day sources (R6, R17, R18). */
import type { IsoDate } from './types.js';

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

/** Returns null when there are no bills. */
export function currentCycle(input: CycleInput): Cycle | null {
  void input;
  throw new Error('not implemented');
}
