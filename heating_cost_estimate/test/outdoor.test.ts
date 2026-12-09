// Frozen test-first tests for R11 (TC12–TC16). Do not edit.
import { describe, expect, it, vi } from 'vitest';
import { outdoorDayMean, type OutdoorDayInput } from '../src/core/outdoor.js';

const hours = (count: number, value: number): number[] =>
  Array.from({ length: count }, () => value);
const pastDay = (overrides: Partial<OutdoorDayInput>): OutdoorDayInput => ({
  date: '2026-12-05',
  hoursCounted: 24,
  sensorHourly: hours(24, 5),
  offsetC: 0,
  plausibilityLimitC: 5,
  referenceC: 4,
  ...overrides,
});

describe('outdoor daily mean', () => {
  it('TC12 (R11, AC13): sensor mean plus offset', () => {
    const result = outdoorDayMean(pastDay({ offsetC: -1.2, referenceC: 4 }), vi.fn());
    expect(result.source).toBe('sensor');
    expect(result.valueC).toBeCloseTo(3.8, 6);
  });

  it('TC13 (R11, AC14): fewer than 80% of hours uses the service', () => {
    const result = outdoorDayMean(pastDay({ sensorHourly: hours(10, 5), referenceC: 4 }), vi.fn());
    expect(result).toEqual({ valueC: 4, source: 'service' });
  });

  it('TC14 (R11, AC14c): implausible sensor values are replaced and logged', () => {
    const log = vi.fn();
    const result = outdoorDayMean(pastDay({ sensorHourly: hours(24, 20.6), referenceC: 2.0 }), log);
    expect(result).toEqual({ valueC: 2.0, source: 'service' });
    expect(log).toHaveBeenCalledTimes(1);
    const message = String(log.mock.calls[0]?.[0]);
    expect(message).toContain('2026-12-05');
    expect(message).toContain('20.6');
    expect(message).toContain('2');

    const quiet = vi.fn();
    const plausible = outdoorDayMean(
      pastDay({ sensorHourly: hours(24, 6.5), referenceC: 2.0 }),
      quiet,
    );
    expect(plausible.source).toBe('sensor');
    expect(plausible.valueC).toBeCloseTo(6.5, 6);
    expect(quiet).not.toHaveBeenCalled();
  });

  it('TC15 (R11, AC14b): today counts against the hours passed so far', () => {
    // Today at 10:00: 10 hours passed. Forecast (high + low) / 2 = 3.0.
    const today = { date: '2026-12-08', hoursCounted: 10, offsetC: -1, referenceC: 3 };
    const enough = outdoorDayMean(
      pastDay({ ...today, sensorHourly: [2, 3, 4, 3, 2, 3, 4, 3, 3] }),
      vi.fn(),
    );
    expect(enough.source).toBe('sensor');
    expect(enough.valueC).toBeCloseTo(2, 6);

    const tooFew = outdoorDayMean(pastDay({ ...today, sensorHourly: [2, 3, 4] }), vi.fn());
    expect(tooFew).toEqual({ valueC: 3, source: 'service' });
  });

  it('TC16 (R11): no sensor uses the service; no service value keeps the sensor', () => {
    const noSensor = outdoorDayMean(pastDay({ sensorHourly: null, referenceC: 1.5 }), vi.fn());
    expect(noSensor).toEqual({ valueC: 1.5, source: 'service' });

    const noService = outdoorDayMean(pastDay({ offsetC: 0.5, referenceC: null }), vi.fn());
    expect(noService.source).toBe('sensor');
    expect(noService.valueC).toBeCloseTo(5.5, 6);
  });
});
