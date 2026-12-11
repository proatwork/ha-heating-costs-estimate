// Frozen test-first tests for R6, R17, R18 (TC7–TC11). Do not edit.
import { describe, expect, it } from 'vitest';
import { addBill } from '../src/core/bills.js';
import { currentCycle } from '../src/core/cycle.js';

describe('current cycle', () => {
  it('TC7 (R17, AC21): regular cycle with day sources', () => {
    const cycle = currentCycle({
      lastBillEnd: '2026-11-30',
      cycleStartDay: 1,
      override: null,
      today: '2026-12-08',
    });
    expect(cycle).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
      measuredDays: 8,
      forecastDays: 7,
      normalDays: 16,
      awaitingBill: false,
    });
  });

  it('TC8 (R17, AC23): start day 15', () => {
    const cycle = currentCycle({
      lastBillEnd: '2026-11-14',
      cycleStartDay: 15,
      override: null,
      today: '2026-11-20',
    });
    expect(cycle?.start).toBe('2026-11-15');
    expect(cycle?.end).toBe('2026-12-14');
  });

  it('TC9 (R17, R6, AC8b): irregular last bill, then an override', () => {
    const input = {
      lastBillEnd: '2026-12-14',
      cycleStartDay: 1,
      override: null,
      today: '2026-12-16',
    };
    const cycle = currentCycle(input);
    expect([cycle?.start, cycle?.end]).toEqual(['2026-12-15', '2026-12-31']);
    const overridden = currentCycle({ ...input, override: '2027-01-20' });
    expect([overridden?.start, overridden?.end]).toEqual(['2026-12-15', '2027-01-20']);
  });

  it('TC10 (R17, AC22): adding a bill clears the override', () => {
    const result = addBill(
      {
        bills: [
          {
            id: '2026-11-01',
            start: '2026-11-01',
            end: '2026-11-30',
            amount: 1388,
            estimated: false,
            actualAmount: null,
          },
        ],
        override: '2027-01-15',
      },
      { start: '2026-12-01', end: '2027-01-15', amount: 2500 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.override).toBeNull();
    expect(result.state.bills).toHaveLength(2);
  });

  it('TC11 (R18, AC24): after the cycle end every day is measured', () => {
    const cycle = currentCycle({
      lastBillEnd: '2026-11-30',
      cycleStartDay: 1,
      override: null,
      today: '2027-01-05',
    });
    expect(cycle).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
      measuredDays: 31,
      forecastDays: 0,
      normalDays: 0,
      awaitingBill: true,
    });
  });
});
