import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/api.js';
import { eachDay, startOfLocalDay } from '../src/core/dates.js';
import { computeEstimate, type EstimateInput } from '../src/core/estimate.js';
import type { Bill } from '../src/core/types.js';

const TZ = 'Europe/Bucharest';
const HOUR = 3_600_000;
const NOON_DEC_8 = startOfLocalDay('2026-12-08', TZ) + 12 * HOUR;
const SHARE = 0.15;
const BASE = (SHARE * 1388) / 30;
const K = ((1 - SHARE) * 1388) / 315;
const NOV_BILL: Bill = {
  id: '2026-11-01',
  start: '2026-11-01',
  end: '2026-11-30',
  amount: 1388,
  estimated: false,
  actualAmount: null,
};
const WINDOW = Array.from({ length: 10 }, (_, i) => 2016 + i);

/**
 * AC26 setup. Schedule 21 °C, G 2, H 15, so a day's HDD is 19 − T_out.
 * Bill 1–30 Nov at 8.5 °C: HDD 315. Cycle 1–31 Dec, today 8 Dec:
 * 8 measured days at 1 °C (HDD 144), 7 forecast days at 1 °C (126),
 * 16 normal days at 0.9375 °C (289): HDD 559. Normal years spread by −4.5…+4.5.
 * Forecast days fall back to a normal of 5 °C (HDD 14) when the forecast fails.
 */
function ac26(): EstimateInput {
  const historical: Record<string, number> = {};
  for (const day of eachDay('2026-11-01', '2026-11-30')) historical[day] = 8.5;
  for (const day of eachDay('2026-12-01', '2026-12-07')) historical[day] = 1;
  WINDOW.forEach((year, i) => {
    for (const day of eachDay(`${year}-12-09`, `${year}-12-15`)) historical[day] = 5;
    for (const day of eachDay(`${year}-12-16`, `${year}-12-31`)) historical[day] = 0.9375 + i - 4.5;
  });
  const forecast: Record<string, { highC: number; lowC: number }> = {};
  for (const day of eachDay('2026-12-08', '2026-12-15')) forecast[day] = { highC: 3, lowC: -1 };
  return {
    nowMs: NOON_DEC_8,
    timeZone: TZ,
    unitSystem: 'metric',
    settings: { ...DEFAULT_SETTINGS, schedule: [{ start: '00:00', end: '24:00', setpointC: 21 }] },
    bills: [NOV_BILL],
    priceChanges: [],
    override: null,
    weather: {
      historical,
      forecast,
      archiveEverAnswered: true,
      archiveFailed: false,
      forecastFailed: false,
    },
    sensors: { outdoorHourly: null, indoorDaily: {}, thermostatDaily: {}, currentTargets: [] },
    lastBillErrorPct: null,
  };
}

function available(input: EstimateInput) {
  const { view } = computeEstimate(input, vi.fn());
  if (!view.available) throw new Error(`unavailable: ${view.reason}`);
  return view;
}

describe('estimate (R23, R24)', () => {
  it('AC26, AC29, AC32: share model, six values with 2 decimals, attributes', () => {
    const view = available(ac26());
    expect(view.central).toBe(2308.82);
    for (const value of [
      view.central,
      view.mild,
      view.cold,
      view.costSoFar,
      view.setpointMinusChange,
      view.setpointPlusChange,
    ]) {
      expect(Math.round(value * 100) / 100).toBe(value);
    }
    expect(view.attributes).toEqual({
      cycle_start: '2026-12-01',
      cycle_end: '2026-12-31',
      measured_days: 8,
      forecast_days: 7,
      normal_days: 16,
      model: 'share',
      last_calculated: '2026-12-08T12:00:00+02:00',
      status: 'ok',
      reason: null,
    });
    expect(view.overLimit).toBeNull();
  });

  it('AC17: a forecast day uses (high + low) / 2', () => {
    const input = ac26();
    const forecast = { ...input.weather.forecast, '2026-12-10': { highC: 3, lowC: -2 } };
    const view = available({ ...input, weather: { ...input.weather, forecast } });
    // 0.5 °C instead of 1 °C on one forecast day: 0.5 HDD more.
    expect(view.central).toBeCloseTo(2308.82 + K * 0.5, 2);
  });

  it('AC30: −1 degree saves, +1 degree costs, cost so far is the measured days', () => {
    const view = available(ac26());
    // 23 forecast and normal days, each 1 HDD lower or higher.
    expect(view.setpointMinusChange).toBeCloseTo(-K * 23, 2);
    expect(view.setpointPlusChange).toBeCloseTo(K * 23, 2);
    expect(view.costSoFar).toBeCloseTo(BASE * 8 + K * 144, 2);
  });

  it('AC31: mild ≤ central ≤ cold, with the normal days shifted by ±3.6', () => {
    const view = available(ac26());
    expect(view.mild).toBeLessThan(view.central);
    expect(view.cold).toBeGreaterThan(view.central);
    expect(view.mild).toBeCloseTo(view.central - K * 16 * 3.6, 1);
    expect(view.cold).toBeCloseTo(view.central + K * 16 * 3.6, 1);
  });

  it('AC33: the limit sensor is on above the limit, off below, absent without a limit', () => {
    const input = ac26();
    expect(
      available({ ...input, settings: { ...input.settings, costLimit: 2000 } }).overLimit,
    ).toBe(true);
    expect(
      available({ ...input, settings: { ...input.settings, costLimit: 2500 } }).overLimit,
    ).toBe(false);
    expect(available(input).overLimit).toBeNull();
  });

  it('R37: adds last_bill_error_pct once a back-test exists', () => {
    expect(available({ ...ac26(), lastBillErrorPct: 0.5 }).attributes.last_bill_error_pct).toBe(
      0.5,
    );
  });

  it('AC60 (R20, R44): an estimated bill with an actual amount counts as real, at that amount', () => {
    const estimated = available({ ...ac26(), bills: [{ ...NOV_BILL, estimated: true }] });
    expect(estimated.attributes.model).toBe('share_estimated');
    const corrected = available({
      ...ac26(),
      bills: [{ ...NOV_BILL, amount: 1000, estimated: true, actualAmount: 1388 }],
    });
    expect(corrected.attributes.model).toBe('share');
    expect(corrected.central).toBe(2308.82);
  });

  it('R9: bills are converted to the current price before the model', () => {
    const input = ac26();
    const changed = available({
      ...input,
      priceChanges: [{ id: '2026-12-01', date: '2026-12-01', percent: 10 }],
    });
    expect(changed.central).toBeCloseTo(2308.82 * 1.1, 1);
  });

  it('uses the outdoor sensor with its offset for measured days', () => {
    const input = ac26();
    const outdoorHourly: Record<string, number[]> = {};
    for (const day of eachDay('2026-11-01', '2026-11-30')) outdoorHourly[day] = Array(24).fill(8);
    for (const day of eachDay('2026-12-01', '2026-12-07')) outdoorHourly[day] = Array(24).fill(0.5);
    const view = available({
      ...input,
      settings: { ...input.settings, outdoorOffsetC: 0.5 },
      sensors: { ...input.sensors, outdoorHourly },
    });
    expect(view.central).toBe(2308.82);
  });

  it('AC24: after the cycle end every day is measured and the status is awaiting_bill', () => {
    const input = ac26();
    const historical = { ...input.weather.historical };
    for (const day of eachDay('2026-12-08', '2027-01-04')) historical[day] = 1;
    const view = available({
      ...input,
      nowMs: startOfLocalDay('2027-01-05', TZ) + 12 * HOUR,
      weather: { ...input.weather, historical },
    });
    expect(view.attributes.status).toBe('awaiting_bill');
    expect(view.attributes.measured_days).toBe(31);
    expect(view.costSoFar).toBe(view.central);
  });
});

describe('unavailable and degraded states (R19, R27, R28)', () => {
  it('AC25: no bills gives no_bills', () => {
    const { view } = computeEstimate({ ...ac26(), bills: [] }, vi.fn());
    expect(view).toEqual({
      available: false,
      reason: 'no_bills',
      lastCalculated: '2026-12-08T12:00:00+02:00',
    });
  });

  it('no schedule gives not_configured', () => {
    const input = ac26();
    const { view } = computeEstimate(
      { ...input, settings: { ...input.settings, schedule: [] } },
      vi.fn(),
    );
    expect(view.available === false && view.reason).toBe('not_configured');
  });

  it('AC35: a failed forecast uses normals for the forecast days and degrades', () => {
    const input = ac26();
    const view = available({ ...input, weather: { ...input.weather, forecastFailed: true } });
    expect(view.attributes.status).toBe('degraded');
    expect(view.attributes.reason).toBe('forecast_unavailable');
    expect(view.central).toBeCloseTo(BASE * 31 + K * (144 + 7 * 14 + 289), 2);
  });

  it('AC36: a failed archive uses the cached data and degrades', () => {
    const input = ac26();
    const view = available({ ...input, weather: { ...input.weather, archiveFailed: true } });
    expect(view.central).toBe(2308.82);
    expect(view.attributes.status).toBe('degraded');
    expect(view.attributes.reason).toBe('archive_unavailable');
  });

  it('a measured day without any value falls back to its normal and degrades', () => {
    const input = ac26();
    const historical = { ...input.weather.historical };
    delete historical['2026-12-03'];
    for (const year of WINDOW) historical[`${year}-12-03`] = 1;
    const view = available({ ...input, weather: { ...input.weather, historical } });
    expect(view.central).toBe(2308.82);
    expect(view.attributes.status).toBe('degraded');
    expect(view.attributes.reason).toBe('archive_unavailable');
  });

  it('a forecast day without a forecast entry falls back to its normal as forecast_unavailable', () => {
    const input = ac26();
    const forecast = { ...input.weather.forecast };
    delete forecast['2026-12-12'];
    const view = available({ ...input, weather: { ...input.weather, forecast } });
    expect(view.attributes.status).toBe('degraded');
    expect(view.attributes.reason).toBe('forecast_unavailable');
    // 2026-12-12 uses its normal of 5 °C (HDD 14) instead of the forecast 1 °C (HDD 18).
    expect(view.central).toBeCloseTo(BASE * 31 + K * (559 - 18 + 14), 2);
  });

  it('today without sensor data or a forecast entry is forecast_unavailable', () => {
    const input = ac26();
    const forecast = { ...input.weather.forecast };
    delete forecast['2026-12-08'];
    const historical = { ...input.weather.historical };
    for (const year of WINDOW) historical[`${year}-12-08`] = 1;
    const view = available({ ...input, weather: { ...input.weather, forecast, historical } });
    expect(view.central).toBe(2308.82);
    expect(view.attributes.reason).toBe('forecast_unavailable');
  });

  it('R28: a past day without data is no_outdoor_data while the archive never answered', () => {
    const input = ac26();
    const historical = { ...input.weather.historical };
    delete historical['2026-12-03'];
    // Normals exist (as forecast past days can fill them), but the archive never answered.
    for (const year of WINDOW) historical[`${year}-12-03`] = 1;
    const { view } = computeEstimate(
      { ...input, weather: { ...input.weather, historical, archiveEverAnswered: false } },
      vi.fn(),
    );
    expect(view.available === false && view.reason).toBe('no_outdoor_data');
  });

  it('AC37: archive never answered and no outdoor sensor gives no_outdoor_data', () => {
    const input = ac26();
    const { view } = computeEstimate(
      {
        ...input,
        weather: {
          ...input.weather,
          historical: {},
          archiveEverAnswered: false,
          archiveFailed: true,
        },
      },
      vi.fn(),
    );
    expect(view.available === false && view.reason).toBe('no_outdoor_data');
  });
});

describe('imperial installs (R38, AC49)', () => {
  it('give the same costs for the same °C data, and a ±1 °F step', () => {
    const metric = available(ac26());
    const imperial = available({ ...ac26(), unitSystem: 'imperial' });
    expect(imperial.central).toBe(metric.central);
    expect(imperial.mild).toBe(metric.mild);
    expect(imperial.costSoFar).toBe(metric.costSoFar);
    expect(imperial.setpointMinusChange).toBeCloseTo((-K * 23) / 1.8, 2);
    expect(imperial.setpointPlusChange).toBeCloseTo((K * 23) / 1.8, 2);
  });
});
