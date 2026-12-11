/**
 * ISO day arithmetic and local-day grouping. Calendar arithmetic runs in UTC, so the host time
 * zone never shifts a date. Local days use the HA time zone through Intl (no date library).
 */
import type { IsoDate } from './types.js';

export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Hourly value that starts at `startMs` (epoch ms). Temperatures in °C. */
export interface HourlyPoint {
  startMs: number;
  value: number;
}

function toUtcMs(date: IsoDate): number {
  const match = ISO_DATE.exec(date);
  if (!match) throw new Error(`Invalid ISO date: ${date}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function fromUtcMs(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

/** True for a real calendar date in YYYY-MM-DD form. */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return fromUtcMs(ms) === value;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromUtcMs(toUtcMs(date) + days * MS_PER_DAY);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function diffDays(from: IsoDate, to: IsoDate): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / MS_PER_DAY);
}

/** Number of days from start to end, both inclusive. */
export function daysInclusive(start: IsoDate, end: IsoDate): number {
  return diffDays(start, end) + 1;
}

/** Every day from start to end, both inclusive. Empty when end is before start. */
export function eachDay(start: IsoDate, end: IsoDate): IsoDate[] {
  const days: IsoDate[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Sort order of ISO dates (they compare as strings). */
export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate {
  return a < b ? a : b;
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a > b ? a : b;
}

/** True when the inclusive ranges [aStart, aEnd] and [bStart, bEnd] share a day. */
export function rangesOverlap(aStart: IsoDate, aEnd: IsoDate, bStart: IsoDate, bEnd: IsoDate) {
  return aStart <= bEnd && bStart <= aEnd;
}

/** An inclusive range of days. */
export interface DateRange {
  start: IsoDate;
  end: IsoDate;
}

/** The days as the fewest inclusive ranges of consecutive days, oldest first. */
export function contiguousRanges(days: Iterable<IsoDate>): DateRange[] {
  const sorted = [...new Set(days)].sort(compareDates);
  const ranges: DateRange[] = [];
  for (const day of sorted) {
    const last = ranges.at(-1);
    if (last !== undefined && addDays(last.end, 1) === day) last.end = day;
    else ranges.push({ start: day, end: day });
  }
  return ranges;
}

/** Splits a range into consecutive ranges of at most `maxDays` days. */
export function splitRange(range: DateRange, maxDays: number): DateRange[] {
  const parts: DateRange[] = [];
  for (let start = range.start; start <= range.end; start = addDays(start, maxDays)) {
    parts.push({ start, end: minDate(addDays(start, maxDays - 1), range.end) });
  }
  return parts;
}

export function yearOf(date: IsoDate): number {
  return Number(date.slice(0, 4));
}

/** The date for a year, month (1–12) and day; the day may pass the month end and roll over. */
export function makeDate(year: number, month: number, day: number): IsoDate {
  return fromUtcMs(Date.UTC(year, month - 1, day));
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// ---------------------------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let result = formatters.get(timeZone);
  if (!result) {
    result = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, result);
  }
  return result;
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTime(ms: number, timeZone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 0,
    day: parts.day ?? 0,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** Offset of the time zone from UTC at an instant, in ms (local = UTC + offset). */
function offsetMs(ms: number, timeZone: string): number {
  const wall = wallTime(ms, timeZone);
  const wallAsUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

/** The local calendar date of an instant. */
export function localDate(ms: number, timeZone: string): IsoDate {
  const wall = wallTime(ms, timeZone);
  return makeDate(wall.year, wall.month, wall.day);
}

/** The instant of local midnight at the start of a date. */
export function startOfLocalDay(date: IsoDate, timeZone: string): number {
  const utcMidnight = toUtcMs(date);
  let guess = utcMidnight - offsetMs(utcMidnight, timeZone);
  // A second pass settles days where the offset at the guess differs (DST near midnight).
  guess = utcMidnight - offsetMs(guess, timeZone);
  return guess;
}

/** Hours in a local day: 24, or 23 / 25 on a DST change. */
export function hoursInLocalDay(date: IsoDate, timeZone: string): number {
  const start = startOfLocalDay(date, timeZone);
  const end = startOfLocalDay(addDays(date, 1), timeZone);
  return Math.round((end - start) / MS_PER_HOUR);
}

/** Whole hours passed since local midnight of the day that contains `nowMs`. */
export function hoursPassedToday(nowMs: number, timeZone: string): number {
  const start = startOfLocalDay(localDate(nowMs, timeZone), timeZone);
  return Math.floor((nowMs - start) / MS_PER_HOUR);
}

/** Groups hourly values into local days of the time zone. */
export function groupByLocalDay(
  points: readonly HourlyPoint[],
  timeZone: string,
): Record<IsoDate, number[]> {
  const days: Record<IsoDate, number[]> = {};
  for (const point of points) {
    const day = localDate(point.startMs, timeZone);
    (days[day] ??= []).push(point.value);
  }
  return days;
}

/** Minutes since 00:00 of an HH:MM time; 24:00 gives 1440. null when malformed. */
export function minutesOfDay(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 24 * 60;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** ISO timestamp of an instant in the time zone, with its offset (2026-12-08T10:20:00+02:00). */
export function isoWithOffset(ms: number, timeZone: string): string {
  const wall = wallTime(ms, timeZone);
  const offsetMinutes = Math.round(offsetMs(ms, timeZone) / 60_000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${makeDate(wall.year, wall.month, wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}:` +
    `${pad(wall.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}
