import { describe, expect, it, vi } from 'vitest';
import { addDays, eachDay } from '../src/core/dates.js';
import {
  ARCHIVE_URL,
  FORECAST_URL,
  RETRY_BACKOFF_MS,
  refreshWeather,
  type FetchFn,
  type RefreshInput,
} from '../src/io/openmeteo.js';
import { emptyWeatherCache } from '../src/io/store.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake Open-Meteo: the archive answers every day from start to end with 3 °C. */
function fakeApi(options: { archiveDown?: boolean; forecastDown?: boolean } = {}) {
  const urls: URL[] = [];
  const fetch = vi.fn<FetchFn>(async (raw) => {
    const url = new URL(raw);
    urls.push(url);
    if (raw.startsWith(ARCHIVE_URL)) {
      if (options.archiveDown) return json({ error: true, reason: 'down' }, 500);
      const days = eachDay(url.searchParams.get('start_date')!, url.searchParams.get('end_date')!);
      return json({ daily: { time: days, temperature_2m_mean: days.map(() => 3) } });
    }
    if (options.forecastDown) throw new TypeError('fetch failed');
    const days = eachDay('2026-12-02', '2026-12-16');
    return json({
      daily: {
        time: days,
        temperature_2m_max: days.map(() => 5),
        temperature_2m_min: days.map(() => -1),
        temperature_2m_mean: days.map(() => 1),
      },
    });
  });
  return { fetch, urls };
}

const NOW = Date.parse('2026-12-09T10:00:00Z');
const MINUTE = 60_000;

function input(fetch: FetchFn, overrides: Partial<RefreshInput> = {}): RefreshInput {
  return {
    cache: emptyWeatherCache(),
    latitude: 44.4268,
    longitude: 26.1025,
    today: '2026-12-09',
    nowMs: NOW,
    firstYear: 2016,
    fetch,
    log: vi.fn(),
    ...overrides,
  };
}

describe('Open-Meteo (R3, R4)', () => {
  it('AC4, AC5: rounded coordinates and no key in every request', async () => {
    const api = fakeApi();
    await refreshWeather(input(api.fetch));
    expect(api.urls).toHaveLength(2);
    for (const url of api.urls) {
      expect(url.searchParams.get('latitude')).toBe('44.43');
      expect(url.searchParams.get('longitude')).toBe('26.1');
      expect([...url.searchParams.keys()].some((key) => /key/i.test(key))).toBe(false);
    }
    expect(api.urls[1]?.searchParams.get('past_days')).toBe('7');
    expect(api.urls[1]?.searchParams.get('forecast_days')).toBe('8');
    expect(`${api.urls[1]?.origin}${api.urls[1]?.pathname}`).toBe(FORECAST_URL);
  });

  it('clamps the archive end to yesterday and caches complete years', async () => {
    const api = fakeApi();
    const first = await refreshWeather(input(api.fetch));
    expect(api.urls[0]?.searchParams.get('start_date')).toBe('2016-01-01');
    expect(api.urls[0]?.searchParams.get('end_date')).toBe('2026-12-08');
    expect(first.completeYears).toEqual(Array.from({ length: 10 }, (_, i) => 2016 + i));
    expect(first.archiveEverAnswered).toBe(true);

    // The next day refetches only the current year.
    const next = await refreshWeather(input(api.fetch, { cache: first, today: '2026-12-10' }));
    expect(api.urls[2]?.searchParams.get('start_date')).toBe('2026-01-01');
    expect(api.urls[2]?.searchParams.get('end_date')).toBe('2026-12-09');
    expect(next.historical['2026-12-09']).toBe(3);
  });

  it('asks each service once a day', async () => {
    const api = fakeApi();
    const first = await refreshWeather(input(api.fetch));
    await refreshWeather(input(api.fetch, { cache: first }));
    expect(api.fetch).toHaveBeenCalledTimes(2);
  });

  it('fills the recent days the archive lacks from the forecast past days', async () => {
    const api = fakeApi();
    const cache = await refreshWeather(input(api.fetch, { firstYear: 2025 }));
    // Archive has days up to yesterday at 3 °C; it wins over the forecast's past days.
    expect(cache.historical['2026-12-05']).toBe(3);
    const withGap = { ...cache, historical: { ...cache.historical }, forecastFetchedOn: null };
    for (const day of eachDay('2026-12-04', '2026-12-08')) delete withGap.historical[day];
    const filled = await refreshWeather(input(api.fetch, { cache: withGap, firstYear: 2025 }));
    expect(filled.historical['2026-12-05']).toBe(1);
    expect(filled.forecast['2026-12-10']).toEqual({ highC: 5, lowC: -1 });
  });

  it('AC36: a failed archive keeps the cached data and reports it', async () => {
    const good = await refreshWeather(input(fakeApi().fetch));
    const log = vi.fn();
    const failed = await refreshWeather(
      input(fakeApi({ archiveDown: true }).fetch, { cache: good, today: '2026-12-10', log }),
    );
    expect(failed.archiveFailed).toBe(true);
    expect(failed.archiveEverAnswered).toBe(true);
    expect(failed.historical).toEqual(
      expect.objectContaining({ '2020-06-01': 3, [addDays('2026-12-09', -1)]: 3 }),
    );
    expect(log.mock.calls.some(([line]) => String(line).includes('archive'))).toBe(true);
  });

  it('AC35: a failed forecast is reported; an archive that never answered stays unanswered', async () => {
    const log = vi.fn();
    const cache = await refreshWeather(
      input(fakeApi({ forecastDown: true, archiveDown: true }).fetch, { log }),
    );
    expect(cache.forecastFailed).toBe(true);
    expect(cache.archiveFailed).toBe(true);
    expect(cache.archiveEverAnswered).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('fetches the archive again the same day when an older year is needed', async () => {
    const api = fakeApi();
    const first = await refreshWeather(input(api.fetch, { firstYear: 2020 }));
    // An older bill (or a larger normals window) now needs 2012.
    const older = await refreshWeather(input(api.fetch, { cache: first, firstYear: 2012 }));
    expect(api.urls).toHaveLength(3);
    expect(api.urls[2]?.searchParams.get('start_date')).toBe('2012-01-01');
    expect(older.historical['2012-06-01']).toBe(3);
    expect(older.completeYears[0]).toBe(2012);
    // A newer first year is covered: no request.
    await refreshWeather(input(api.fetch, { cache: older, firstYear: 2018 }));
    expect(api.urls).toHaveLength(3);
  });

  it('after a failure, asks each service again only after the backoff', async () => {
    const down = fakeApi({ archiveDown: true, forecastDown: true });
    const failed = await refreshWeather(input(down.fetch));
    expect(down.fetch).toHaveBeenCalledTimes(2);
    const soon = await refreshWeather(
      input(down.fetch, { cache: failed, nowMs: NOW + RETRY_BACKOFF_MS - MINUTE }),
    );
    expect(down.fetch).toHaveBeenCalledTimes(2);
    expect(soon.archiveFailed).toBe(true);
    expect(soon.forecastFailed).toBe(true);

    const up = fakeApi();
    const later = await refreshWeather(
      input(up.fetch, { cache: soon, nowMs: NOW + RETRY_BACKOFF_MS }),
    );
    expect(up.fetch).toHaveBeenCalledTimes(2);
    expect(later.archiveFailed).toBe(false);
    expect(later.forecastFailed).toBe(false);
    expect(later.archiveFailedAt).toBeNull();
  });

  it('forecast past-day fills never make a year complete', async () => {
    // Early January: the archive lacks the last days of December; the forecast fills them.
    const urls: URL[] = [];
    const fetch: FetchFn = async (raw) => {
      const url = new URL(raw);
      urls.push(url);
      if (raw.startsWith(ARCHIVE_URL)) {
        const days = eachDay(url.searchParams.get('start_date')!, '2026-12-28');
        return json({ daily: { time: days, temperature_2m_mean: days.map(() => 3) } });
      }
      const days = eachDay('2026-12-27', '2027-01-10');
      return json({
        daily: {
          time: days,
          temperature_2m_max: days.map(() => 5),
          temperature_2m_min: days.map(() => -1),
          temperature_2m_mean: days.map(() => 1),
        },
      });
    };
    const day = { today: '2027-01-03', firstYear: 2026 };
    const first = await refreshWeather(input(fetch, day));
    expect(first.historical['2026-12-30']).toBe(1);
    // The next request (next day) fills the year from the forecast before the archive runs.
    const next = await refreshWeather(input(fetch, { ...day, cache: first, today: '2027-01-04' }));
    expect(next.completeYears).not.toContain(2026);
    expect(urls.at(-2)?.searchParams.get('start_date')).toBe('2026-01-01');

    // Once the year has settled and the archive has every day, it is complete.
    const full = fakeApi();
    const settled = await refreshWeather(
      input(full.fetch, { cache: next, today: '2027-01-08', firstYear: 2026 }),
    );
    expect(settled.completeYears).toEqual([2026]);
    expect(settled.historical['2026-12-30']).toBe(3);
  });

  it('drops the cache when the location changes', async () => {
    const api = fakeApi();
    const first = await refreshWeather(input(api.fetch));
    const moved = await refreshWeather(input(api.fetch, { cache: first, latitude: 45 }));
    expect(moved.location).toEqual({ latitude: 45, longitude: 26.1 });
    expect(api.urls[2]?.searchParams.get('start_date')).toBe('2016-01-01');
  });
});
