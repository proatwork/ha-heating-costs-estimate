import { describe, expect, it } from 'vitest';
import { exportBillsCsv, importBillsCsv } from '../src/core/csv.js';
import type { Bill, BillState } from '../src/core/types.js';

const NOV: Bill = {
  id: '2026-11-01',
  start: '2026-11-01',
  end: '2026-11-30',
  amount: 1388,
  estimated: false,
  actualAmount: null,
};
const empty: BillState = { bills: [], override: null };

describe('CSV import (R33)', () => {
  it('AC42: imports 3 valid rows with their estimated flags', () => {
    const csv = [
      'start,end,amount,estimated',
      '2026-09-01,2026-09-30,400.50,no',
      '2026-10-01,2026-10-31,900,yes',
      '2026-11-01,2026-11-30,1388.00,no',
      '',
    ].join('\n');
    const result = importBillsCsv(empty, csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(3);
    expect(result.state.bills.map((b) => [b.id, b.amount, b.estimated])).toEqual([
      ['2026-09-01', 400.5, false],
      ['2026-10-01', 900, true],
      ['2026-11-01', 1388, false],
    ]);
  });

  it('AC43: lists every failed line and imports nothing', () => {
    const state: BillState = { bills: [NOV], override: '2027-01-15' };
    const csv = [
      'start,end,amount,estimated',
      '2026-12-01,2026-12-31,100,no',
      '2026-11-15,2026-11-20,100,no',
      '2027-01-01,2027-01-31,-5,no',
    ].join('\r\n');
    expect(importBillsCsv(state, csv)).toEqual({
      ok: false,
      errors: [
        { code: 'overlap', field: 'start', line: 3 },
        { code: 'amount_not_positive', field: 'amount', line: 4 },
      ],
    });
  });

  it('AC44: two rows that overlap each other are both listed', () => {
    const csv = [
      'start,end,amount,estimated',
      '2026-11-01,2026-11-30,100,no',
      '2026-11-20,2026-12-20,100,no',
    ].join('\n');
    expect(importBillsCsv(empty, csv)).toEqual({
      ok: false,
      errors: [
        { code: 'overlap', field: 'start', line: 2 },
        { code: 'overlap', field: 'start', line: 3 },
      ],
    });
  });

  it('reports a bad header, wrong columns, bad values and an end before the start', () => {
    expect(importBillsCsv(empty, 'from,to,amount\n')).toEqual({
      ok: false,
      errors: [{ code: 'csv_bad_header', line: 1 }],
    });
    const csv = [
      'start,end,amount,estimated',
      '2026-11-01,2026-11-30,100',
      '2026-11-31,2026-12-01,1;5,maybe',
      '2026-12-10,2026-12-01,100,no',
    ].join('\n');
    expect(importBillsCsv(empty, csv)).toEqual({
      ok: false,
      errors: [
        { code: 'csv_wrong_columns', line: 2 },
        { code: 'invalid_date', field: 'start', line: 3 },
        { code: 'invalid_number', field: 'amount', line: 3 },
        { code: 'csv_bad_flag', field: 'estimated', line: 3 },
        { code: 'end_before_start', field: 'end', line: 4 },
      ],
    });
  });

  it('rejects an amount that parses to Infinity and dates outside 1940–2100', () => {
    const csv = [
      'start,end,amount,estimated',
      `2026-11-01,2026-11-30,${'9'.repeat(309)},no`,
      '1930-01-01,9999-12-31,100,no',
    ].join('\n');
    expect(importBillsCsv(empty, csv)).toEqual({
      ok: false,
      errors: [
        { code: 'invalid_number', field: 'amount', line: 2 },
        { code: 'out_of_range', field: 'start', line: 3 },
        { code: 'out_of_range', field: 'end', line: 3 },
      ],
    });
  });

  it('accepts a byte order mark and clears the override like adding a bill', () => {
    const csv = `${String.fromCharCode(0xfeff)}start,end,amount,estimated\n2026-12-01,2026-12-31,100,no\n`;
    const result = importBillsCsv({ bills: [NOV], override: '2027-01-15' }, csv);
    expect(result.ok && result.state.override).toBeNull();
  });
});

describe('CSV actual amount (R33, R44)', () => {
  it('AC57: imports the actual_amount column, and files without it', () => {
    const current = importBillsCsv(
      empty,
      'start,end,amount,estimated,actual_amount\n2026-09-01,2026-09-30,400.5,yes,455.25\n2026-10-01,2026-10-31,500,no,\n',
    );
    expect(current.ok && current.state.bills.map((b) => [b.id, b.actualAmount])).toEqual([
      ['2026-09-01', 455.25],
      ['2026-10-01', null],
    ]);
    const old = importBillsCsv(
      empty,
      'start,end,amount,estimated\n2026-09-01,2026-09-30,400.5,yes\n',
    );
    expect(old.ok && old.state.bills[0]?.actualAmount).toBeNull();
  });

  it('AC58: lists a bad actual amount and an actual amount on a real bill', () => {
    const result = importBillsCsv(
      empty,
      'start,end,amount,estimated,actual_amount\n2026-09-01,2026-09-30,400,yes,lots\n2026-10-01,2026-10-31,500,no,520\n',
    );
    expect(result).toEqual({
      ok: false,
      errors: [
        { code: 'invalid_number', field: 'actualAmount', line: 2 },
        { code: 'actual_needs_estimated', field: 'actualAmount', line: 3 },
      ],
    });
  });
});

describe('CSV export (R34)', () => {
  it('AC45: export then import into a new install gives the same bills', () => {
    const bills: Bill[] = [
      NOV,
      {
        id: '2026-09-01',
        start: '2026-09-01',
        end: '2026-09-30',
        amount: 400.5,
        estimated: true,
        actualAmount: 455.25,
      },
      {
        id: '2026-10-01',
        start: '2026-10-01',
        end: '2026-10-31',
        amount: 0.1 + 0.2,
        estimated: false,
        actualAmount: null,
      },
    ];
    const csv = exportBillsCsv(bills);
    expect(csv.split('\n')[0]).toBe('start,end,amount,estimated,actual_amount');
    const result = importBillsCsv(empty, csv);
    expect(result.ok && result.state.bills).toEqual([bills[1], bills[2], bills[0]]);
  });
});
