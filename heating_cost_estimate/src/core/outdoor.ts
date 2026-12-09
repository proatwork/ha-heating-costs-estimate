/** Outdoor daily mean of a measured day (R11). */
import type { IsoDate, LogFn } from './types.js';

/** Share of hours that must have sensor values (R11). */
export const MIN_HOUR_COVERAGE = 0.8;

export interface OutdoorDayInput {
  date: IsoDate;
  /**
   * Hours the 80% rule counts against: the day's length for a past day (24; 23 or 25 on DST
   * changes), the hours passed so far for today.
   */
  hoursCounted: number;
  /** Hourly sensor means in °C, one per hour that has data; null when no sensor is configured. */
  sensorHourly: number[] | null;
  offsetC: number;
  plausibilityLimitC: number;
  /**
   * The service value for the day, in °C: the historical service's daily mean for a past day,
   * today's forecast (high + low) / 2 for today. null when the service has no value.
   */
  referenceC: number | null;
}

export interface OutdoorDayResult {
  /** null when neither the sensor nor the service has a usable value. */
  valueC: number | null;
  source: 'sensor' | 'service' | 'none';
}

export function outdoorDayMean(input: OutdoorDayInput, log: LogFn): OutdoorDayResult {
  void input;
  void log;
  throw new Error('not implemented');
}
