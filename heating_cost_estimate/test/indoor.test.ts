import { describe, expect, it } from 'vitest';
import {
  futureIndoorValue,
  pastIndoorValue,
  scheduleErrors,
  scheduleMean,
} from '../src/core/indoor.js';

const DAY_NIGHT = [
  { start: '06:00', end: '22:00', setpointC: 21.5 },
  { start: '22:00', end: '06:00', setpointC: 19.0 },
];

describe('indoor value (R12, R13)', () => {
  it('AC15: indoor sensors come first, whatever the thermostats show', () => {
    const value = pastIndoorValue({
      sensorDailyMeans: [21.0, 20.0],
      thermostatDailyMeans: [25, 25],
      scheduleMeanC: 18,
    });
    expect(value).toBeCloseTo(20.5, 9);
  });

  it('AC15b: thermostat daily means for a past day, current targets for later days', () => {
    expect(
      pastIndoorValue({
        sensorDailyMeans: [],
        thermostatDailyMeans: [21.5, 16.8],
        scheduleMeanC: 18,
      }),
    ).toBeCloseTo(19.15, 9);
    expect(futureIndoorValue([21.0, 17.0], 18)).toBeCloseTo(19.0, 9);
  });

  it('AC16: no sensor and no thermostat use the schedule mean every day', () => {
    const scheduleC = scheduleMean(DAY_NIGHT);
    expect(scheduleC).toBeCloseTo(20.67, 2);
    const past = pastIndoorValue({
      sensorDailyMeans: [],
      thermostatDailyMeans: [],
      scheduleMeanC: scheduleC!,
    });
    expect(past).toBeCloseTo(20.67, 2);
    expect(futureIndoorValue([], scheduleC!)).toBeCloseTo(20.67, 2);
  });
});

describe('setpoint schedule', () => {
  it('accepts one block from 00:00 to 24:00', () => {
    const single = [{ start: '00:00', end: '24:00', setpointC: 21 }];
    expect(scheduleErrors(single)).toEqual([]);
    expect(scheduleMean(single)).toBe(21);
  });

  it('accepts a block that wraps past midnight', () => {
    expect(scheduleErrors(DAY_NIGHT)).toEqual([]);
  });

  it('rejects gaps, overlaps, bad times and an empty schedule', () => {
    const invalid = [{ code: 'schedule_invalid', field: 'schedule' }];
    expect(scheduleErrors([{ start: '06:00', end: '22:00', setpointC: 21 }])).toEqual(invalid);
    expect(
      scheduleErrors([
        { start: '00:00', end: '12:00', setpointC: 21 },
        { start: '11:00', end: '24:00', setpointC: 19 },
      ]),
    ).toEqual(invalid);
    expect(scheduleErrors([{ start: '00:00', end: '25:00', setpointC: 21 }])).toEqual(invalid);
    expect(scheduleErrors([{ start: '24:00', end: '24:00', setpointC: 21 }])).toEqual(invalid);
    expect(scheduleErrors([])).toEqual([{ code: 'required', field: 'schedule' }]);
    expect(scheduleMean([])).toBeNull();
  });
});
