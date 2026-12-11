import { describe, expect, it } from 'vitest';
import {
  addBill,
  deleteBill,
  editBill,
  hasRealAmount,
  latestBill,
  parseBillInput,
  realAmount,
  setOverride,
} from '../src/core/bills.js';
import type { Bill, BillState } from '../src/core/types.js';

const NOV: Bill = {
  id: '2026-11-01',
  start: '2026-11-01',
  end: '2026-11-30',
  amount: 1388,
  estimated: false,
  actualAmount: null,
};
const withNov: BillState = { bills: [NOV], override: null };

describe('bill validation (R7, AC9)', () => {
  it('rejects a bill that overlaps another bill', () => {
    expect(addBill(withNov, { start: '2026-11-15', end: '2026-11-20', amount: 100 })).toEqual({
      ok: false,
      errors: [{ code: 'overlap', field: 'start' }],
    });
  });

  it('rejects an end before the start', () => {
    expect(addBill(withNov, { start: '2026-12-05', end: '2026-12-01', amount: 100 })).toEqual({
      ok: false,
      errors: [{ code: 'end_before_start', field: 'end' }],
    });
  });

  it('rejects an amount of zero or less', () => {
    for (const amount of [0, -5]) {
      expect(addBill(withNov, { start: '2026-12-01', end: '2026-12-31', amount })).toEqual({
        ok: false,
        errors: [{ code: 'amount_not_positive', field: 'amount' }],
      });
    }
  });

  it('rejects an amount that is not finite, with no second amount error', () => {
    for (const amount of [Infinity, -Infinity, NaN]) {
      expect(addBill(withNov, { start: '2026-12-01', end: '2026-12-31', amount })).toEqual({
        ok: false,
        errors: [{ code: 'invalid_number', field: 'amount' }],
      });
    }
  });

  it('rejects dates outside 1940–2100 and accepts the bounds', () => {
    expect(addBill(withNov, { start: '2026-12-01', end: '9999-12-31', amount: 100 })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'end' }],
    });
    expect(addBill(withNov, { start: '1930-01-01', end: '1930-01-31', amount: 100 })).toEqual({
      ok: false,
      errors: [
        { code: 'out_of_range', field: 'start' },
        { code: 'out_of_range', field: 'end' },
      ],
    });
    expect(addBill(withNov, { start: '1940-01-01', end: '1940-01-31', amount: 100 }).ok).toBe(true);
    expect(addBill(withNov, { start: '2100-12-01', end: '2100-12-31', amount: 100 }).ok).toBe(true);
    expect(editBill(withNov, NOV.id, { ...NOV, end: '2101-01-01' })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'end' }],
    });
    expect(parseBillInput({ start: '1939-12-31', end: '2026-11-30', amount: 1 })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'start' }],
    });
  });

  it('accepts a bill after a gap', () => {
    const result = addBill(withNov, { start: '2026-12-05', end: '2026-12-31', amount: 900 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.bills.map((bill) => bill.id)).toEqual(['2026-11-01', '2026-12-05']);
  });

  it('parses request bodies into error codes', () => {
    expect(parseBillInput({ start: '2026-11-01', end: 'soon', amount: '5' })).toEqual({
      ok: false,
      errors: [
        { code: 'invalid_date', field: 'end' },
        { code: 'invalid_number', field: 'amount' },
      ],
    });
    expect(parseBillInput(null)).toEqual({
      ok: false,
      errors: [
        { code: 'required', field: 'start' },
        { code: 'required', field: 'end' },
        { code: 'required', field: 'amount' },
      ],
    });
  });

  it('AC55 (R44): accepts an actual amount on an estimated bill', () => {
    const result = addBill(withNov, {
      start: '2026-12-01',
      end: '2026-12-31',
      amount: 900,
      estimated: true,
      actualAmount: 1012.5,
    });
    expect(result.ok && result.state.bills[1]).toEqual({
      id: '2026-12-01',
      start: '2026-12-01',
      end: '2026-12-31',
      amount: 900,
      estimated: true,
      actualAmount: 1012.5,
    });
  });

  it('AC56 (R44): rejects an actual amount on a bill that is not estimated, or ≤ 0', () => {
    const dec = { start: '2026-12-01', end: '2026-12-31', amount: 900 };
    expect(addBill(withNov, { ...dec, actualAmount: 1000 })).toEqual({
      ok: false,
      errors: [{ code: 'actual_needs_estimated', field: 'actualAmount' }],
    });
    expect(addBill(withNov, { ...dec, estimated: true, actualAmount: 0 })).toEqual({
      ok: false,
      errors: [{ code: 'amount_not_positive', field: 'actualAmount' }],
    });
    expect(parseBillInput({ ...dec, estimated: true, actualAmount: '1000' })).toEqual({
      ok: false,
      errors: [{ code: 'invalid_number', field: 'actualAmount' }],
    });
    // Empty and null mean "no actual amount".
    for (const actualAmount of [null, '']) {
      const parsed = parseBillInput({ ...dec, estimated: true, actualAmount });
      expect(parsed.ok && parsed.value.actualAmount).toBeNull();
    }
  });

  it('realAmount and hasRealAmount follow the actual amount (R20, R44)', () => {
    const estimated = { ...NOV, estimated: true };
    expect([realAmount(NOV), hasRealAmount(NOV)]).toEqual([1388, true]);
    expect([realAmount(estimated), hasRealAmount(estimated)]).toEqual([1388, false]);
    const withActual = { ...estimated, actualAmount: 1450 };
    expect([realAmount(withActual), hasRealAmount(withActual)]).toEqual([1450, true]);
  });

  it('defaults the estimated flag to no (AC6)', () => {
    const parsed = parseBillInput({ start: '2026-11-01', end: '2026-11-30', amount: 1388 });
    expect(parsed).toEqual({
      ok: true,
      value: {
        start: '2026-11-01',
        end: '2026-11-30',
        amount: 1388,
        estimated: false,
        actualAmount: null,
      },
    });
  });
});

describe('bill operations (R5, R17)', () => {
  it('edits a bill without checking it against itself', () => {
    const result = editBill(withNov, NOV.id, { ...NOV, amount: 1400 });
    expect(result).toEqual({
      ok: true,
      state: { bills: [{ ...NOV, amount: 1400 }], override: null },
    });
  });

  it('moves the ID with the start date', () => {
    const result = editBill(withNov, NOV.id, { ...NOV, start: '2026-11-02' });
    expect(result.ok && result.state.bills[0]?.id).toBe('2026-11-02');
  });

  it('rejects an edit that overlaps another bill, and an unknown ID', () => {
    const dec: Bill = { ...NOV, id: '2026-12-01', start: '2026-12-01', end: '2026-12-31' };
    const state = { bills: [NOV, dec], override: null };
    expect(editBill(state, dec.id, { ...dec, start: '2026-11-30' })).toEqual({
      ok: false,
      errors: [{ code: 'overlap', field: 'start' }],
    });
    expect(editBill(state, '2025-01-01', dec)).toEqual({
      ok: false,
      errors: [{ code: 'not_found' }],
    });
  });

  it('keeps the override on edit and delete, and clears it on add', () => {
    const state = { bills: [NOV], override: '2027-01-15' };
    const edited = editBill(state, NOV.id, { ...NOV, amount: 1 });
    expect(edited.ok && edited.state.override).toBe('2027-01-15');
    const deleted = deleteBill(state, NOV.id);
    expect(deleted).toEqual({ ok: true, state: { bills: [], override: '2027-01-15' } });
    const added = addBill(state, { start: '2026-12-01', end: '2027-01-15', amount: 2500 });
    expect(added.ok && added.state.override).toBeNull();
  });

  it('rejects deleting an unknown bill', () => {
    expect(deleteBill(withNov, '2026-01-01')).toEqual({
      ok: false,
      errors: [{ code: 'not_found' }],
    });
  });

  it('sets, clears and checks the override', () => {
    expect(setOverride(withNov, { end: '2027-01-15' })).toEqual({
      ok: true,
      state: { bills: [NOV], override: '2027-01-15' },
    });
    expect(setOverride({ ...withNov, override: '2027-01-15' }, { end: null })).toEqual({
      ok: true,
      state: withNov,
    });
    expect(setOverride(withNov, { end: '15 Jan' })).toEqual({
      ok: false,
      errors: [{ code: 'invalid_date', field: 'end' }],
    });
    expect(setOverride(withNov, { end: '9999-12-31' })).toEqual({
      ok: false,
      errors: [{ code: 'out_of_range', field: 'end' }],
    });
  });

  it('finds the latest bill by end date', () => {
    const dec: Bill = { ...NOV, id: '2026-12-01', start: '2026-12-01', end: '2026-12-31' };
    expect(latestBill([dec, NOV])).toBe(dec);
    expect(latestBill([])).toBeNull();
  });
});
