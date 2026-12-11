import { describe, expect, it } from 'vitest';
import {
  addDays,
  contiguousRanges,
  daysInclusive,
  diffDays,
  eachDay,
  groupByLocalDay,
  hoursInLocalDay,
  hoursPassedToday,
  isIsoDate,
  localDate,
  minutesOfDay,
  rangesOverlap,
  splitRange,
  startOfLocalDay,
} from '../src/core/dates.js';

const HOUR = 3_600_000;

describe('ISO day arithmetic', () => {
  it('accepts real dates only', () => {
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-1-01')).toBe(false);
    expect(isIsoDate(20261201)).toBe(false);
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(diffDays('2026-12-01', '2027-01-15')).toBe(45);
    expect(daysInclusive('2026-11-01', '2026-11-30')).toBe(30);
    expect(eachDay('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(eachDay('2026-12-02', '2026-12-01')).toEqual([]);
  });

  it('detects overlapping inclusive ranges', () => {
    expect(rangesOverlap('2026-11-01', '2026-11-30', '2026-11-30', '2026-12-31')).toBe(true);
    expect(rangesOverlap('2026-11-01', '2026-11-30', '2026-12-01', '2026-12-31')).toBe(false);
  });

  it('parses times of day, 24:00 included', () => {
    expect(minutesOfDay('06:30')).toBe(390);
    expect(minutesOfDay('24:00')).toBe(1440);
    expect(minutesOfDay('24:30')).toBeNull();
    expect(minutesOfDay('6:30')).toBeNull();
  });
});

describe('local days', () => {
  const TZ = 'Europe/Bucharest';

  it('finds local midnight and the local date', () => {
    const start = startOfLocalDay('2026-12-08', TZ);
    expect(new Date(start).toISOString()).toBe('2026-12-07T22:00:00.000Z');
    expect(localDate(start, TZ)).toBe('2026-12-08');
    expect(localDate(start - 1, TZ)).toBe('2026-12-07');
  });

  it('counts 23 and 25 hours on DST days', () => {
    expect(hoursInLocalDay('2026-03-29', TZ)).toBe(23);
    expect(hoursInLocalDay('2026-10-25', TZ)).toBe(25);
    expect(hoursInLocalDay('2026-12-08', TZ)).toBe(24);
    expect(hoursInLocalDay('2026-03-08', 'America/New_York')).toBe(23);
  });

  it('counts the whole hours passed today', () => {
    const now = startOfLocalDay('2026-12-08', TZ) + 10 * HOUR + 20 * 60_000;
    expect(hoursPassedToday(now, TZ)).toBe(10);
  });

  it('groups hourly values into local days', () => {
    const midnight = startOfLocalDay('2026-12-08', TZ);
    const grouped = groupByLocalDay(
      [
        { startMs: midnight - HOUR, value: 1 },
        { startMs: midnight, value: 2 },
        { startMs: midnight + 23 * HOUR, value: 3 },
      ],
      TZ,
    );
    expect(grouped).toEqual({ '2026-12-07': [1], '2026-12-08': [2, 3] });
  });
});

describe('day ranges', () => {
  it('merges days into ranges of consecutive days, across month and year ends', () => {
    expect(
      contiguousRanges(['2027-01-01', '2026-12-31', '2026-12-30', '2026-12-30', '2027-01-05']),
    ).toEqual([
      { start: '2026-12-30', end: '2027-01-01' },
      { start: '2027-01-05', end: '2027-01-05' },
    ]);
    expect(contiguousRanges([])).toEqual([]);
  });

  it('splits a range into parts of at most N days', () => {
    expect(splitRange({ start: '2026-01-01', end: '2026-03-01' }, 31)).toEqual([
      { start: '2026-01-01', end: '2026-01-31' },
      { start: '2026-02-01', end: '2026-03-01' },
    ]);
    expect(splitRange({ start: '2026-01-01', end: '2026-01-01' }, 31)).toEqual([
      { start: '2026-01-01', end: '2026-01-01' },
    ]);
    const parts = splitRange({ start: '2025-01-01', end: '2026-12-31' }, 31);
    expect(parts.every((part) => daysInclusive(part.start, part.end) <= 31)).toBe(true);
    expect(parts.reduce((sum, part) => sum + daysInclusive(part.start, part.end), 0)).toBe(730);
  });
});
