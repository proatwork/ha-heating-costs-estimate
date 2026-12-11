/** Domain types used by src/core and src/io. API-facing types live in src/shared/api.ts. */
export type {
  Bill,
  BillInput,
  IsoDate,
  ModelKind,
  PriceChange,
  PriceChangeInput,
  ScheduleBlock,
  Settings,
  UnitSystem,
} from '../shared/api.js';
import type { Bill, IsoDate } from '../shared/api.js';

/** Bills plus the cycle end override: the state that bill operations change together (R17). */
export interface BillState {
  bills: Bill[];
  override: IsoDate | null;
}

/** Which data a day of the current cycle uses (Definitions: day source). */
export type DaySource = 'measured' | 'forecast' | 'normal';

/** Logger injected into core functions that must log (R11, R32). */
export type LogFn = (message: string) => void;

/** Forecast high and low of a day, °C. */
export interface ForecastDay {
  highC: number;
  lowC: number;
}

/** One day of the thermostat record (R35): the daily mean target of one thermostat, °C. */
export interface ThermostatRecordEntry {
  date: IsoDate;
  entityId: string;
  meanC: number;
}

/** Weather data kept between runs, so a failed request can use the last data (R27). */
export interface WeatherCache {
  /** The rounded location the data belongs to; other data is dropped when it changes. */
  location: { latitude: number; longitude: number } | null;
  /** Historical daily means, °C: the archive, with recent days filled from the forecast. */
  historical: Record<IsoDate, number>;
  /** Years whose every day is in `historical`; they are never fetched again. */
  completeYears: number[];
  /** Forecast highs and lows from the last good forecast request. */
  forecast: Record<IsoDate, ForecastDay>;
  /** Local date of the last good archive and forecast requests. */
  archiveFetchedOn: IsoDate | null;
  forecastFetchedOn: IsoDate | null;
  /** First year the cached archive data covers; an older needed year makes it fetch again. */
  archiveFirstYear: number | null;
  archiveEverAnswered: boolean;
  archiveFailed: boolean;
  forecastFailed: boolean;
  /** Time (epoch ms) of the last failed request; no new request until the backoff has passed. */
  archiveFailedAt: number | null;
  forecastFailedAt: number | null;
}
