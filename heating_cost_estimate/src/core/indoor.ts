/** Indoor value of a day (R12, R13) and the setpoint schedule (Definitions). */
import type { ApiError } from '../shared/api.js';
import { minutesOfDay } from './dates.js';
import { mean } from './math.js';
import type { ScheduleBlock } from './types.js';

const MINUTES_PER_DAY = 24 * 60;

/** Duration of a block in minutes; a block whose end is before its start wraps past midnight. */
function blockMinutes(start: number, end: number): number {
  return end > start ? end - start : end + MINUTES_PER_DAY - start;
}

/**
 * Checks that the blocks cover 24 h without overlap. A block may wrap past midnight
 * (22:00–06:00). 24:00 is valid only as an end.
 */
export function scheduleErrors(schedule: readonly ScheduleBlock[]): ApiError[] {
  const invalid: ApiError[] = [{ code: 'schedule_invalid', field: 'schedule' }];
  if (schedule.length === 0) return [{ code: 'required', field: 'schedule' }];
  const covered = new Array<boolean>(MINUTES_PER_DAY).fill(false);
  for (const block of schedule) {
    const start = minutesOfDay(block.start);
    const end = minutesOfDay(block.end);
    if (start === null || end === null || start === MINUTES_PER_DAY) return invalid;
    if (start === end) return invalid;
    if (typeof block.setpointC !== 'number' || !Number.isFinite(block.setpointC)) return invalid;
    const length = blockMinutes(start, end);
    for (let i = 0; i < length; i++) {
      const minute = (start + i) % MINUTES_PER_DAY;
      if (covered[minute]) return invalid;
      covered[minute] = true;
    }
  }
  return covered.every(Boolean) ? [] : invalid;
}

/** Time-weighted mean of the blocks; null when the schedule is empty or invalid. */
export function scheduleMean(schedule: readonly ScheduleBlock[]): number | null {
  if (scheduleErrors(schedule).length > 0) return null;
  let sum = 0;
  for (const block of schedule) {
    const start = minutesOfDay(block.start) ?? 0;
    const end = minutesOfDay(block.end) ?? 0;
    sum += blockMinutes(start, end) * block.setpointC;
  }
  return sum / MINUTES_PER_DAY;
}

export interface PastIndoorInput {
  /** Daily means of the indoor sensors that have data for the day, °C. */
  sensorDailyMeans: readonly number[];
  /** Daily mean targets of the thermostats that have data for the day, °C. */
  thermostatDailyMeans: readonly number[];
  scheduleMeanC: number;
}

/** Indoor value of a measured day: the first level that has data (R12). */
export function pastIndoorValue(input: PastIndoorInput): number {
  return mean(input.sensorDailyMeans) ?? mean(input.thermostatDailyMeans) ?? input.scheduleMeanC;
}

/**
 * Indoor value of a forecast or normal day: the mean of the thermostats' current targets, or the
 * schedule mean when no thermostat has a target (R13).
 */
export function futureIndoorValue(
  currentTargets: readonly number[],
  scheduleMeanC: number,
): number {
  return mean(currentTargets) ?? scheduleMeanC;
}
