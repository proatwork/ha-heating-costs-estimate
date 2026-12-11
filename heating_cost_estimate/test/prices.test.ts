import { describe, expect, it } from 'vitest';
import {
  addPriceChange,
  amountAtCurrentPrice,
  deletePriceChange,
  parsePriceChangeInput,
} from '../src/core/prices.js';
import type { PriceChange } from '../src/core/types.js';

const NOV = { start: '2026-11-01', end: '2026-11-30', amount: 1000 };
const change = (date: string, percent: number): PriceChange => ({ id: date, date, percent });

describe('price conversion (R9)', () => {
  it('AC10: a change inside the bill scales the days before it', () => {
    expect(amountAtCurrentPrice(NOV, [change('2026-11-16', 10)])).toBeCloseTo(1050, 9);
  });

  it('AC11: several later changes compound', () => {
    const changes = [change('2026-12-01', 10), change('2027-01-01', 10)];
    expect(amountAtCurrentPrice(NOV, changes)).toBeCloseTo(1210, 9);
  });

  it('ignores a change on or before the bill start', () => {
    expect(amountAtCurrentPrice(NOV, [change('2026-11-01', 10)])).toBeCloseTo(1000, 9);
  });
});

describe('price change operations (R8)', () => {
  it('adds and deletes a price change', () => {
    const added = addPriceChange([], { date: '2026-11-16', percent: 10 });
    expect(added).toEqual({
      ok: true,
      priceChanges: [{ id: '2026-11-16', date: '2026-11-16', percent: 10 }],
    });
    if (!added.ok) return;
    expect(deletePriceChange(added.priceChanges, '2026-11-16')).toEqual({
      ok: true,
      priceChanges: [],
    });
  });

  it('rejects a second change on the same date and an unknown ID', () => {
    const list = [change('2026-11-16', 10)];
    expect(addPriceChange(list, { date: '2026-11-16', percent: 5 })).toEqual({
      ok: false,
      errors: [{ code: 'duplicate', field: 'date' }],
    });
    expect(deletePriceChange(list, '2026-01-01')).toEqual({
      ok: false,
      errors: [{ code: 'not_found' }],
    });
  });

  it('rejects malformed input with error codes', () => {
    expect(parsePriceChangeInput({ date: '2026-02-30', percent: 'x' })).toEqual({
      ok: false,
      errors: [
        { code: 'invalid_date', field: 'date' },
        { code: 'invalid_number', field: 'percent' },
      ],
    });
    expect(parsePriceChangeInput({})).toEqual({
      ok: false,
      errors: [
        { code: 'required', field: 'date' },
        { code: 'required', field: 'percent' },
      ],
    });
    expect(parsePriceChangeInput({ date: '2026-11-16', percent: -100 })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'percent' }],
    });
    expect(parsePriceChangeInput({ date: '2026-11-16', percent: -5 })).toEqual({
      ok: true,
      value: { date: '2026-11-16', percent: -5 },
    });
    expect(parsePriceChangeInput({ date: '9999-12-31', percent: 5 })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'date' }],
    });
  });
});
