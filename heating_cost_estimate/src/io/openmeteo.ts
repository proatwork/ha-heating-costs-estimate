/**
 * Open-Meteo weather data (R3, R4, R14, R15, R27): the historical archive for past days and
 * normals, and the forecast with `past_days` for the recent days the archive lacks. No API key.
 * Data is cached in the store; each service is asked at most once per day when it answers, and
 * at most once per backoff period when it fails.
 */
import { addDays, makeDate, minDate, yearOf } from '../core/dates.js';
import { isCompleteYear } from '../core/normals.js';
import type { ForecastDay, IsoDate, LogFn, WeatherCache } from '../core/types.js';
import { roundCoordinate } from './ha.js';
import { emptyWeatherCache } from './store.js';

export const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
/** Past days of the forecast request: they cover the archive's delay of about 5 days. */
export const FORECAST_PAST_DAYS = 7;
/** Today plus the 7 forecast days (Definitions: day source). */
export const FORECAST_REQUEST_DAYS = 8;
export const FETCH_TIMEOUT_MS = 30_000;
const MS_PER_MINUTE = 60_000;
/** Wait after a failed request before the same service is asked again. */
export const RETRY_BACKOFF_MS = 30 * MS_PER_MINUTE;
/**
 * A year counts as complete only once it ended this many days ago: the archive runs days behind,
 * and the forecast's past days fill the gap only until the archive has the real values.
 */
export const ARCHIVE_SETTLE_DAYS = FORECAST_PAST_DAYS;
const TIMEZONE_AUTO = 'auto';
const ARCHIVE_DAILY = 'temperature_2m_mean';
const FORECAST_DAILY = ['temperature_2m_max', 'temperature_2m_min', 'temperature_2m_mean'];

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

interface DailyResponse {
  error?: boolean;
  reason?: string;
  daily?: Record<string, (number | null)[] | string[] | undefined> & { time?: string[] };
}

async function getDaily(fetchFn: FetchFn, url: string): Promise<DailyResponse['daily']> {
  const response = await fetchFn(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as DailyResponse;
  if (body.error) throw new Error(body.reason ?? 'error');
  if (!body.daily?.time) throw new Error('no daily data');
  return body.daily;
}

function locationParams(latitude: number, longitude: number): URLSearchParams {
  return new URLSearchParams({
    latitude: String(roundCoordinate(latitude)),
    longitude: String(roundCoordinate(longitude)),
  });
}

/** Archive daily means, °C, for start–end. Days without data are left out. */
export async function fetchArchive(
  fetchFn: FetchFn,
  latitude: number,
  longitude: number,
  start: IsoDate,
  end: IsoDate,
): Promise<Record<IsoDate, number>> {
  const params = locationParams(latitude, longitude);
  params.set('start_date', start);
  params.set('end_date', end);
  params.set('daily', ARCHIVE_DAILY);
  params.set('timezone', TIMEZONE_AUTO);
  const daily = await getDaily(fetchFn, `${ARCHIVE_URL}?${params}`);
  const values = daily?.[ARCHIVE_DAILY] ?? [];
  const result: Record<IsoDate, number> = {};
  (daily?.time ?? []).forEach((date, i) => {
    const value = values[i];
    if (typeof value === 'number') result[date] = value;
  });
  return result;
}

export interface ForecastResult {
  /** High and low per day, °C. */
  days: Record<IsoDate, ForecastDay>;
  /** Daily means, °C, used for the recent past days. */
  means: Record<IsoDate, number>;
}

export async function fetchForecast(
  fetchFn: FetchFn,
  latitude: number,
  longitude: number,
): Promise<ForecastResult> {
  const params = locationParams(latitude, longitude);
  params.set('daily', FORECAST_DAILY.join(','));
  params.set('past_days', String(FORECAST_PAST_DAYS));
  params.set('forecast_days', String(FORECAST_REQUEST_DAYS));
  params.set('timezone', TIMEZONE_AUTO);
  const daily = await getDaily(fetchFn, `${FORECAST_URL}?${params}`);
  const [maxKey, minKey, meanKey] = FORECAST_DAILY as [string, string, string];
  const result: ForecastResult = { days: {}, means: {} };
  (daily?.time ?? []).forEach((date, i) => {
    const high = daily?.[maxKey]?.[i];
    const low = daily?.[minKey]?.[i];
    const mean = daily?.[meanKey]?.[i];
    if (typeof high === 'number' && typeof low === 'number') {
      result.days[date] = { highC: high, lowC: low };
    }
    if (typeof mean === 'number') result.means[date] = mean;
  });
  return result;
}

export interface RefreshInput {
  cache: WeatherCache;
  latitude: number;
  longitude: number;
  today: IsoDate;
  /** Now, epoch ms: for the retry backoff after a failure. */
  nowMs: number;
  /** Earliest year needed: the first normals year or the year of the oldest bill. */
  firstYear: number;
  fetch: FetchFn;
  log: LogFn;
}

/** True while a failure is recent enough that the service must not be asked again. */
function inBackoff(failedAt: number | null, nowMs: number): boolean {
  return failedAt !== null && nowMs - failedAt < RETRY_BACKOFF_MS;
}

/**
 * Brings the cache up to date. Complete years are never fetched again; the rest of the archive
 * and the forecast are fetched once per day, and the archive again when an older year is needed.
 * A failed request keeps the cached data and sets the failure flag (R27); the service is asked
 * again only after RETRY_BACKOFF_MS.
 */
export async function refreshWeather(input: RefreshInput): Promise<WeatherCache> {
  const location = {
    latitude: roundCoordinate(input.latitude),
    longitude: roundCoordinate(input.longitude),
  };
  const { today } = input;
  let cache: WeatherCache =
    input.cache.location?.latitude === location.latitude &&
    input.cache.location.longitude === location.longitude
      ? { ...input.cache }
      : { ...emptyWeatherCache(), location };

  const firstDay = makeDate(input.firstYear, 1, 1);
  cache.historical = Object.fromEntries(
    Object.entries(cache.historical).filter(([date]) => date >= firstDay),
  );
  cache.completeYears = cache.completeYears.filter((year) => year >= input.firstYear);
  if (cache.archiveFirstYear !== null) {
    cache.archiveFirstYear = Math.max(cache.archiveFirstYear, input.firstYear);
  }

  const archiveCovers =
    cache.archiveFetchedOn === today &&
    cache.archiveFirstYear !== null &&
    cache.archiveFirstYear <= input.firstYear;
  if (!archiveCovers && !inBackoff(cache.archiveFailedAt, input.nowMs)) {
    cache = await refreshArchive(cache, input, location);
  }
  if (cache.forecastFetchedOn !== today && !inBackoff(cache.forecastFailedAt, input.nowMs)) {
    cache = await refreshForecast(cache, input, location);
  }
  return cache;
}

async function refreshArchive(
  cache: WeatherCache,
  input: RefreshInput,
  location: { latitude: number; longitude: number },
): Promise<WeatherCache> {
  const yesterday = addDays(input.today, -1);
  const missing: number[] = [];
  for (let year = input.firstYear; year <= yearOf(yesterday); year++) {
    if (!cache.completeYears.includes(year)) missing.push(year);
  }
  if (missing.length === 0) {
    return { ...cache, archiveFetchedOn: input.today, archiveFirstYear: input.firstYear };
  }
  // The archive runs days behind: never ask past yesterday.
  const start = makeDate(missing[0]!, 1, 1);
  const end = minDate(makeDate(missing[missing.length - 1]!, 12, 31), yesterday);
  try {
    const values = await fetchArchive(
      input.fetch,
      location.latitude,
      location.longitude,
      start,
      end,
    );
    const historical = { ...cache.historical, ...values };
    // Only the archive's own values make a year complete, never the forecast's past-day fills,
    // and only once the year has settled in the archive.
    const settled = addDays(input.today, -ARCHIVE_SETTLE_DAYS);
    const completeYears = [
      ...cache.completeYears,
      ...missing.filter(
        (year) => makeDate(year, 12, 31) <= settled && isCompleteYear(values, year),
      ),
    ].sort((a, b) => a - b);
    return {
      ...cache,
      historical,
      completeYears,
      archiveFetchedOn: input.today,
      archiveFirstYear: input.firstYear,
      archiveEverAnswered: true,
      archiveFailed: false,
      archiveFailedAt: null,
    };
  } catch (error) {
    input.log(
      `Open-Meteo archive request failed (${String(error)}); using cached data, next try in ` +
        `${RETRY_BACKOFF_MS / MS_PER_MINUTE} minutes.`,
    );
    return { ...cache, archiveFailed: true, archiveFailedAt: input.nowMs };
  }
}

async function refreshForecast(
  cache: WeatherCache,
  input: RefreshInput,
  location: { latitude: number; longitude: number },
): Promise<WeatherCache> {
  try {
    const forecast = await fetchForecast(input.fetch, location.latitude, location.longitude);
    const historical = { ...cache.historical };
    for (const [date, mean] of Object.entries(forecast.means)) {
      // The past days fill only what the archive lacks; the archive later replaces them.
      if (date < input.today && historical[date] === undefined) historical[date] = mean;
    }
    return {
      ...cache,
      historical,
      forecast: forecast.days,
      forecastFetchedOn: input.today,
      forecastFailed: false,
      forecastFailedAt: null,
    };
  } catch (error) {
    input.log(
      `Open-Meteo forecast request failed (${String(error)}); using normals instead, next try ` +
        `in ${RETRY_BACKOFF_MS / MS_PER_MINUTE} minutes.`,
    );
    return { ...cache, forecastFailed: true, forecastFailedAt: input.nowMs };
  }
}
