/** Field checks for request bodies and MQTT payloads. Errors are codes, never text. */
import type { ApiError } from '../shared/api.js';
import { isIsoDate, yearOf } from './dates.js';
import type { IsoDate } from './types.js';

/**
 * Accepted years of a date. The Open-Meteo archive starts in 1940; later than 2100 is a typing
 * error, and such a date would make every calculation run over thousands of years.
 */
export const MIN_YEAR = 1940;
export const MAX_YEAR = 2100;

/** True when the year of a valid ISO date is inside MIN_YEAR–MAX_YEAR. */
export function isDateInRange(date: IsoDate): boolean {
  const year = yearOf(date);
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: ApiError[] };

export function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** A required ISO date whose year is inside MIN_YEAR–MAX_YEAR. */
export function requireDate(
  body: Record<string, unknown>,
  field: string,
  errors: ApiError[],
): IsoDate | null {
  const value = body[field];
  if (isMissing(value)) {
    errors.push({ code: 'required', field });
    return null;
  }
  if (!isIsoDate(value)) {
    errors.push({ code: 'invalid_date', field });
    return null;
  }
  if (!isDateInRange(value)) {
    errors.push({ code: 'out_of_range', field });
    return null;
  }
  return value;
}

export function requireNumber(
  body: Record<string, unknown>,
  field: string,
  errors: ApiError[],
): number | null {
  const value = body[field];
  if (isMissing(value)) {
    errors.push({ code: 'required', field });
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({ code: 'invalid_number', field });
    return null;
  }
  return value;
}

/** An optional number; missing (undefined, null or '') gives null. */
export function optionalNumber(
  body: Record<string, unknown>,
  field: string,
  errors: ApiError[],
): number | null {
  const value = body[field];
  if (isMissing(value)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({ code: 'invalid_number', field });
    return null;
  }
  return value;
}

/** An optional boolean; a missing value gives the default. */
export function optionalBoolean(
  body: Record<string, unknown>,
  field: string,
  fallback: boolean,
  errors: ApiError[],
): boolean {
  const value = body[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') {
    errors.push({ code: 'invalid_number', field });
    return fallback;
  }
  return value;
}
