import { describe, expect, it } from 'vitest';
import type { Projection } from '../src/shared/api.js';
import {
  backtestFor,
  backtests,
  lastBillErrorPct,
  recordProjection,
  walkForwardEstimates,
} from '../src/core/backtest.js';
import type { WalkForwardBill } from '../src/core/model.js';
import { addDays } from '../src/core/dates.js';
import type { Bill } from '../src/core/types.js';

const DEC = { cycleStart: '2026-12-01', cycleEnd: '2026-12-31' };
const DEC_BILL: Bill = {
  id: '2026-12-01',
  start: '2026-12-01',
  end: '2026-12-31',
  amount: 2200,
  estimated: false,
  actualAmount: null,
};

/** AC47: 31 projections, 2,400.00 on day 7, 2,300.00 on day 16 and 2,210.00 on day 31. */
function decemberProjections(): Projection[] {
  let history: Projection[] = [];
  for (let day = 1; day <= 31; day++) {
    const value = day === 7 ? 2400 : day === 16 ? 2300 : day === 31 ? 2210 : 2250;
    history = recordProjection(history, { date: addDays('2026-12-01', day - 1), value, ...DEC });
  }
  return history;
}

describe('projection history (R36)', () => {
  it('AC46: holds one projection per day the add-on ran, each with its date', () => {
    let history = decemberProjections();
    expect(history).toHaveLength(31);
    expect(history[0]?.date).toBe('2026-12-01');
    expect(history[30]?.date).toBe('2026-12-31');
    // A second run on the same day replaces that day's projection.
    history = recordProjection(history, { date: '2026-12-31', value: 2205, ...DEC });
    expect(history).toHaveLength(31);
    expect(history[30]?.value).toBe(2205);
  });
});

describe('back-test (R37)', () => {
  it('AC47: rows for day 7, the middle day and the last day with their errors', () => {
    const view = backtestFor(DEC_BILL, decemberProjections());
    expect(view?.projections).toHaveLength(31);
    expect(view?.rows).toEqual([
      { kind: 'day7', day: 7, date: '2026-12-07', projected: 2400, errorPct: 9.1 },
      { kind: 'middle', day: 16, date: '2026-12-16', projected: 2300, errorPct: 4.5 },
      { kind: 'last', day: 31, date: '2026-12-31', projected: 2210, errorPct: 0.5 },
    ]);
    expect(view?.rangesDiffer).toBe(false);
    expect(lastBillErrorPct([DEC_BILL], decemberProjections())).toBe(0.5);
  });

  it('AC48: an estimated bill with other dates keeps its mark and both ranges', () => {
    const bill: Bill = { ...DEC_BILL, end: '2027-01-10', estimated: true };
    const view = backtestFor(bill, decemberProjections());
    expect(view?.bill.estimated).toBe(true);
    expect(view?.bill.end).toBe('2027-01-10');
    expect([view?.cycleStart, view?.cycleEnd]).toEqual(['2026-12-01', '2026-12-31']);
    expect(view?.rangesDiffer).toBe(true);
  });

  it('AC59 (R37, R44): errors are measured against the actual amount when there is one', () => {
    const bill: Bill = { ...DEC_BILL, amount: 1800, estimated: true, actualAmount: 2200 };
    const view = backtestFor(bill, decemberProjections());
    expect(view?.rows.map((row) => row.errorPct)).toEqual([9.1, 4.5, 0.5]);
    expect(lastBillErrorPct([bill], decemberProjections())).toBe(0.5);
  });

  it('leaves a row empty when no projection exists for that day', () => {
    const history = decemberProjections().filter((item) => item.date !== '2026-12-07');
    const day7 = backtestFor(DEC_BILL, history)?.rows[0];
    expect(day7).toEqual({
      kind: 'day7',
      day: 7,
      date: '2026-12-07',
      projected: null,
      errorPct: null,
    });
  });

  it('uses the latest cycle end when an override moved it', () => {
    const history = [
      { date: '2026-12-01', value: 2000, ...DEC },
      { date: '2026-12-02', value: 2100, cycleStart: '2026-12-01', cycleEnd: '2027-01-15' },
    ];
    expect(backtestFor(DEC_BILL, history)?.cycleEnd).toBe('2027-01-15');
  });

  it('rounds negative errors like positive ones', () => {
    const history = [{ date: '2026-12-31', value: 2100, ...DEC }];
    expect(backtestFor({ ...DEC_BILL, amount: 2200 }, history)?.rows.at(-1)?.errorPct).toBe(-4.5);
  });

  it('gives no back-test for a bill without overlapping projections, newest bill first', () => {
    const nov: Bill = { ...DEC_BILL, id: '2026-11-01', start: '2026-11-01', end: '2026-11-30' };
    expect(backtestFor(nov, decemberProjections())).toBeNull();
    const jan: Bill = { ...DEC_BILL, id: '2027-01-01', start: '2027-01-01', end: '2027-01-31' };
    const janHistory = [
      ...decemberProjections(),
      { date: '2027-01-01', value: 1, cycleStart: '2027-01-01', cycleEnd: '2027-01-31' },
    ];
    expect(backtests([nov, DEC_BILL, jan], janHistory).map((view) => view.bill.id)).toEqual([
      '2027-01-01',
      '2026-12-01',
    ]);
    expect(lastBillErrorPct([nov], decemberProjections())).toBeNull();
  });
});

/** AC62: the share the spec uses throughout (AC26). */
const SHARE_PCT = 15;

/** AC62 bills: B1 and B2 fit to base 5 / k 4, which AC27 also uses. */
function ac62Bills(): WalkForwardBill[] {
  const bill = (
    id: string,
    end: string,
    days: number,
    hdd: number,
    nominalAmount: number,
    priceFactor = 1,
  ): WalkForwardBill => ({
    id,
    start: id,
    end,
    days,
    hdd,
    amount: nominalAmount * priceFactor,
    nominalAmount,
    estimated: false,
  });
  return [
    bill('2026-11-01', '2026-11-30', 30, 300, 1350),
    bill('2026-12-01', '2026-12-31', 31, 500, 2155),
    bill('2027-01-01', '2027-01-31', 31, 400, 1600),
  ];
}

describe('walk-forward estimate (R46)', () => {
  it('AC62: fits only on the bills that ended before each bill started', () => {
    expect(walkForwardEstimates(ac62Bills(), SHARE_PCT)).toEqual([
      { id: '2026-12-01', value: 2121.75, errorPct: -1.5, model: 'share' },
      { id: '2027-01-01', value: 1755, errorPct: 9.7, model: 'fit' },
    ]);
  });

  it('AC64 (R9): a price change after every bill moves neither the estimate nor the error', () => {
    // +10% from 1 Feb converts every bill, so the fit and the shown cost scale together.
    const converted = ac62Bills().map((bill) => ({ ...bill, amount: bill.nominalAmount * 1.1 }));
    expect(walkForwardEstimates(converted, SHARE_PCT)).toEqual([
      { id: '2026-12-01', value: 2121.75, errorPct: -1.5, model: 'share' },
      { id: '2027-01-01', value: 1755, errorPct: 9.7, model: 'fit' },
    ]);
  });

  it('R46: leaves out a bill with no real amount and one with no earlier bill', () => {
    const bills = ac62Bills();
    bills[1]!.estimated = true;
    const ids = walkForwardEstimates(bills, SHARE_PCT).map((estimate) => estimate.id);
    // B1 has nothing before it; B2 is estimated; B3 still fits on B1 alone.
    expect(ids).toEqual(['2027-01-01']);
  });
});
