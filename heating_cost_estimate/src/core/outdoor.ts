/** Outdoor daily mean of a measured day (R11). */
import { mean, roundTo } from './math.js';
import type { IsoDate, LogFn } from './types.js';

/** Share of hours that must have sensor values (R11). */
export const MIN_HOUR_COVERAGE = 0.8;
/** Decimals of the temperatures in the plausibility log line. */
const LOG_DECIMALS = 2;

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

function fromService(referenceC: number | null): OutdoorDayResult {
  return referenceC === null
    ? { valueC: null, source: 'none' }
    : { valueC: referenceC, source: 'service' };
}

export function outdoorDayMean(input: OutdoorDayInput, log: LogFn): OutdoorDayResult {
  const { sensorHourly, referenceC } = input;
  if (sensorHourly === null || sensorHourly.length === 0) return fromService(referenceC);
  if (sensorHourly.length < MIN_HOUR_COVERAGE * input.hoursCounted) return fromService(referenceC);
  const sensorC = (mean(sensorHourly) ?? 0) + input.offsetC;
  // Without a service value there is nothing to compare with: the sensor value stays (TC16).
  if (referenceC !== null && Math.abs(sensorC - referenceC) > input.plausibilityLimitC) {
    log(
      `Outdoor sensor mean on ${input.date} is ${roundTo(sensorC, LOG_DECIMALS)} °C, the weather ` +
        `service has ${roundTo(referenceC, LOG_DECIMALS)} °C; the difference is more than ` +
        `${roundTo(input.plausibilityLimitC, LOG_DECIMALS)} °C, so the service value is used.`,
    );
    return { valueC: referenceC, source: 'service' };
  }
  return { valueC: sensorC, source: 'sensor' };
}
