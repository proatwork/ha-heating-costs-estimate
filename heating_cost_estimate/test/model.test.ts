// Frozen test-first tests for R20–R22 (TC1–TC6). Do not edit.
import { describe, expect, it } from 'vitest';
import { buildModel, periodCost, type ModelBill } from '../src/core/model.js';

const SHARE_PCT = 15;
const bill = (
  end: string,
  days: number,
  hdd: number,
  amount: number,
  estimated = false,
): ModelBill => ({ end, days, hdd, amount, estimated });

describe('cost model', () => {
  it('TC1 (R20, R22, AC26): one bill uses the share model', () => {
    const model = buildModel([bill('2026-11-30', 30, 315, 1388)], SHARE_PCT);
    expect(model?.kind).toBe('share');
    expect(periodCost(model!, 31, 559)).toBeCloseTo(2308.82, 2);
  });

  it('TC2 (R20, AC26b): only estimated bills give share_estimated', () => {
    const model = buildModel([bill('2026-11-30', 30, 315, 1388, true)], SHARE_PCT);
    expect(model?.kind).toBe('share_estimated');
    expect(periodCost(model!, 31, 559)).toBeCloseTo(2308.82, 2);
  });

  it('TC3 (R21, AC27): two bills are fitted', () => {
    const model = buildModel(
      [bill('2026-10-31', 30, 300, 1350), bill('2026-11-30', 31, 500, 2155)],
      SHARE_PCT,
    );
    expect(model?.kind).toBe('fit');
    expect(periodCost(model!, 31, 400)).toBeCloseTo(1755, 2);
  });

  it('TC4 (R21, AC27b): an estimated bill is left out of the fit', () => {
    const model = buildModel(
      [
        bill('2026-09-30', 30, 300, 5000, true),
        bill('2026-10-31', 30, 300, 1350),
        bill('2026-11-30', 31, 500, 2155),
      ],
      SHARE_PCT,
    );
    expect(model?.kind).toBe('fit');
    expect(periodCost(model!, 31, 400)).toBeCloseTo(1755, 2);
  });

  it('TC5 (R21, AC28): a negative base falls back to the share model on the latest bill', () => {
    const latest = bill('2026-11-30', 30, 600, 2100);
    const model = buildModel([bill('2026-10-31', 30, 300, 900), latest], SHARE_PCT);
    const share = buildModel([latest], SHARE_PCT);
    expect(model?.kind).toBe('share_fallback');
    expect(periodCost(model!, 31, 400)).toBeCloseTo(periodCost(share!, 31, 400), 6);
    // Share model on the 2,100.00 bill: base 10.5 per day, k 2.975 per HDD.
    expect(periodCost(model!, 31, 400)).toBeCloseTo(1515.5, 2);
  });

  it('TC6 (R21, AC28b): bills with the same HDD-to-days ratio fall back', () => {
    const model = buildModel(
      [bill('2026-10-31', 30, 300, 1300), bill('2026-11-30', 30, 300, 1400)],
      SHARE_PCT,
    );
    expect(model?.kind).toBe('share_fallback');
    // Share model on the latest (1,400.00) bill: base 7 per day, k 3.9667 per HDD.
    expect(periodCost(model!, 30, 300)).toBeCloseTo(1400, 2);
  });
});
