import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/api.js';
import { eachDay, localDate, startOfLocalDay } from '../src/core/dates.js';
import { Calculator, MAX_REQUEST_DAYS } from '../src/io/calculate.js';
import type { HaClient } from '../src/io/ha.js';
import type { FetchFn } from '../src/io/openmeteo.js';
import { Store } from '../src/io/store.js';

const TZ = 'Europe/Bucharest';
const HOUR = 3_600_000;
const NOW = startOfLocalDay('2026-12-08', TZ) + 12 * HOUR;
const CONFIG = {
  latitude: 44.43,
  longitude: 26.1,
  timeZone: TZ,
  currency: 'RON',
  unitSystem: 'metric' as const,
};

/** Open-Meteo stand-in: 5 °C every archive day, a 1 °C forecast around today. */
const fakeFetch: FetchFn = async (raw) => {
  const url = new URL(String(raw));
  if (url.hostname.startsWith('archive')) {
    const days = eachDay(url.searchParams.get('start_date')!, url.searchParams.get('end_date')!);
    return Response.json({ daily: { time: days, temperature_2m_mean: days.map(() => 5) } });
  }
  const days = eachDay('2026-12-01', '2026-12-15');
  return Response.json({
    daily: {
      time: days,
      temperature_2m_max: days.map(() => 3),
      temperature_2m_min: days.map(() => -1),
      temperature_2m_mean: days.map(() => 1),
    },
  });
};

function fakeHa() {
  const yesterday = startOfLocalDay('2026-12-07', TZ);
  return {
    hourlyMeans: vi.fn(
      async (_ids: readonly string[], _startMs: number, _endMs: number) =>
        new Map<string, { startMs: number; value: number }[]>(),
    ),
    targetHourlyMeans: vi.fn(async (ids: readonly string[], _startMs: number, _endMs: number) => {
      const points = Array.from({ length: 24 }, (_, i) => ({
        startMs: yesterday + i * HOUR,
        value: 20,
      }));
      return new Map(ids.map((id) => [id, points]));
    }),
    currentTargets: vi.fn(async () => [21]),
  } satisfies Pick<HaClient, 'hourlyMeans' | 'targetHourlyMeans' | 'currentTargets'>;
}

let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hce-calc-'));
  store = await Store.open(dir, { log: vi.fn() });
  await store.update((data) => ({
    ...data,
    settings: {
      ...DEFAULT_SETTINGS,
      thermostats: ['climate.living'],
      schedule: [{ start: '00:00', end: '24:00', setpointC: 21 }],
    },
    bills: [
      {
        id: '2026-11-01',
        start: '2026-11-01',
        end: '2026-11-30',
        amount: 1388,
        estimated: false,
        actualAmount: null,
      },
    ],
  }));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function calculator(ha: ReturnType<typeof fakeHa> = fakeHa()) {
  const publisher = { publish: vi.fn(async () => undefined) };
  const log = vi.fn();
  const instance = new Calculator({
    store,
    ha,
    config: () => CONFIG,
    fetch: fakeFetch,
    publisher,
    now: () => NOW,
    log,
  });
  return { instance, publisher, ha, log };
}

/** The local days a request [startMs, endMs) covers. */
function requestedDays(startMs: number, endMs: number): string[] {
  return eachDay(localDate(startMs, TZ), localDate(endMs - 1, TZ));
}

describe('calculation run (R26, R35, R36)', () => {
  it('publishes the estimate in the HA currency and stores the day’s projection', async () => {
    const { instance, publisher } = calculator();
    await instance.run();
    const view = instance.lastView!;
    expect(view.available).toBe(true);
    expect(publisher.publish).toHaveBeenCalledWith(view, { currency: 'RON', hasLimit: false });
    expect(store.data.projections).toEqual([
      {
        date: '2026-12-08',
        value: view.available ? view.central : 0,
        cycleStart: '2026-12-01',
        cycleEnd: '2026-12-31',
      },
    ]);
    expect(store.data.weather.archiveEverAnswered).toBe(true);

    // A second run the same day replaces that day's projection.
    await instance.run();
    expect(store.data.projections).toHaveLength(1);
  });

  it("the daily run records yesterday's thermostat target (R35)", async () => {
    const { instance } = calculator();
    await instance.daily();
    expect(store.data.thermostatRecord).toEqual([
      { date: '2026-12-07', entityId: 'climate.living', meanC: 20 },
    ]);
  });

  it('stores no projection when the estimate is unavailable', async () => {
    await store.update((data) => ({ ...data, bills: [] }));
    const { instance, publisher } = calculator();
    await instance.run();
    expect(instance.lastView).toMatchObject({ available: false, reason: 'no_bills' });
    expect(store.data.projections).toEqual([]);
    expect(publisher.publish).toHaveBeenCalledTimes(1);
  });
});

describe('HA read failures (R11, R12, R13)', () => {
  it('a failed read of each kind falls back, and the run still computes, stores and publishes', async () => {
    await store.update((data) => ({
      ...data,
      settings: {
        ...data.settings,
        outdoorSensor: 'sensor.outdoor',
        indoorSensors: ['sensor.room'],
      },
    }));
    const ha = fakeHa();
    const down = new Error('Home Assistant is not connected');
    ha.hourlyMeans.mockRejectedValue(down);
    ha.targetHourlyMeans.mockRejectedValue(down);
    ha.currentTargets.mockRejectedValue(down);
    const { instance, publisher, log } = calculator(ha);
    // The run rejects after publishing, so the scheduler retries it soon (R26).
    await expect(instance.run()).rejects.toThrow(/fallback/);

    const view = instance.lastView!;
    expect(view.available).toBe(true);
    expect(publisher.publish).toHaveBeenCalledWith(view, { currency: 'RON', hasLimit: false });
    expect(store.data.projections).toHaveLength(1);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines.filter((line) => line.includes('sensor history'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('thermostat history'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('current thermostat targets'))).toHaveLength(1);

    // The same data without any sensor, thermostat or target gives the same estimate: the
    // fallbacks are the weather service and the schedule mean.
    await store.update((data) => ({
      ...data,
      settings: { ...data.settings, outdoorSensor: null, indoorSensors: [], thermostats: [] },
      projections: [],
    }));
    const plain = calculator();
    await plain.instance.run();
    expect(plain.instance.lastView).toEqual(view);
  });
});

describe('HA history requests', () => {
  it('ask only for the bills and the current cycle, in parts of at most 31 days', async () => {
    await store.update((data) => ({
      ...data,
      settings: { ...data.settings, outdoorSensor: 'sensor.outdoor' },
      bills: [
        {
          id: '2026-01-01',
          start: '2026-01-01',
          end: '2026-02-28',
          amount: 2000,
          estimated: false,
          actualAmount: null,
        },
        ...data.bills,
      ],
      // The record already covers 10–30 Nov for the one thermostat.
      thermostatRecord: eachDay('2026-11-10', '2026-11-30').map((date) => ({
        date,
        entityId: 'climate.living',
        meanC: 20,
      })),
    }));
    const { instance, ha } = calculator();
    await instance.run();

    const sensorDays = ha.hourlyMeans.mock.calls.flatMap(([, start, end]) => {
      const days = requestedDays(start, end);
      expect(days.length).toBeLessThanOrEqual(MAX_REQUEST_DAYS);
      return days;
    });
    expect(sensorDays).toEqual([
      ...eachDay('2026-01-01', '2026-02-28'),
      ...eachDay('2026-11-01', '2026-12-08'),
    ]);
    // Today's request ends now, not at midnight.
    expect(ha.hourlyMeans.mock.calls.at(-1)?.[2]).toBe(NOW);

    // Thermostats: every needed day the record lacks, also older than 90 days, because HA's
    // recorder may still have them (R35, AC16b).
    const targetDays = ha.targetHourlyMeans.mock.calls.flatMap(([, start, end]) => {
      const days = requestedDays(start, end);
      expect(days.length).toBeLessThanOrEqual(MAX_REQUEST_DAYS);
      return days;
    });
    expect(targetDays).toEqual([
      ...eachDay('2026-01-01', '2026-02-28'),
      ...eachDay('2026-11-01', '2026-11-09'),
      ...eachDay('2026-12-01', '2026-12-08'),
    ]);
  });
});
