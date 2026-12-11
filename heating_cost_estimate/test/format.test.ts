import { describe, expect, it } from 'vitest';
import { formatDate, formatDateRange } from '../src/ui/format.js';

describe('formatDate', () => {
  it('shows an ISO date as dd MMM yyyy', () => {
    expect(formatDate('2026-12-23')).toBe('23 Dec 2026');
  });

  it('keeps the day two digits', () => {
    expect(formatDate('2027-01-05')).toBe('05 Jan 2027');
  });

  it('names the first and last month', () => {
    expect(formatDate('2026-01-31')).toBe('31 Jan 2026');
    expect(formatDate('2026-12-01')).toBe('01 Dec 2026');
  });

  it('names a month in the middle of the year', () => {
    expect(formatDate('2026-09-09')).toBe('09 Sep 2026');
  });

  it('shows the day that was stored, whatever the time zone', () => {
    // Date.parse would put this on the 31st west of UTC and the 1st east of it.
    const original = process.env.TZ;
    try {
      for (const zone of ['Pacific/Kiritimati', 'Pacific/Niue', 'UTC']) {
        process.env.TZ = zone;
        expect(formatDate('2026-01-01')).toBe('01 Jan 2026');
      }
    } finally {
      // Assigning `original` back would write the string "undefined" when TZ was never set.
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('returns anything that is not an ISO date unchanged', () => {
    expect(formatDate('')).toBe('');
    expect(formatDate('2026-13-01')).toBe('2026-13-01');
    expect(formatDate('2026-00-10')).toBe('2026-00-10');
    expect(formatDate('2026-12-23T00:00:00Z')).toBe('2026-12-23T00:00:00Z');
    expect(formatDate('23 Dec 2026')).toBe('23 Dec 2026');
  });
});

describe('formatDateRange', () => {
  it('formats both ends', () => {
    expect(formatDateRange('2026-11-26', '2026-12-25')).toBe('26 Nov 2026 – 25 Dec 2026');
  });

  it('leaves an end it cannot read as it is', () => {
    expect(formatDateRange('2026-11-26', 'later')).toBe('26 Nov 2026 – later');
  });
});
