/** Cost model (R19–R22). */
import type { IsoDate, ModelKind } from './types.js';

/** Relative size below which the least-squares determinant counts as zero (no unique fit). */
const SINGULAR_TOLERANCE = 1e-9;

/** One bill as the model sees it: amount already converted to current prices (R9). */
export interface ModelBill {
  end: IsoDate;
  days: number;
  hdd: number;
  amount: number;
  estimated: boolean;
}

/**
 * One bill as the walk-forward estimate sees it (R46): a model bill that also knows which bill it
 * is, when it started and what it said before prices were converted (R9).
 */
export interface WalkForwardBill extends ModelBill {
  id: IsoDate;
  start: IsoDate;
  nominalAmount: number;
}

export interface CostModel {
  kind: ModelKind;
  basePerDay: number;
  costPerHdd: number;
}

function latest(bills: readonly ModelBill[]): ModelBill | undefined {
  return bills.reduce<ModelBill | undefined>(
    (best, bill) => (best === undefined || bill.end > best.end ? bill : best),
    undefined,
  );
}

/**
 * Share model (R20): base per day = share × bill / days; k = (1 − share) × bill / HDD. A bill
 * with no degree-days cannot carry a heating part, so its whole amount becomes the base.
 */
function shareModel(bill: ModelBill, sharePct: number, kind: ModelKind): CostModel {
  if (bill.hdd <= 0) return { kind, basePerDay: bill.amount / bill.days, costPerHdd: 0 };
  const share = sharePct / 100;
  return {
    kind,
    basePerDay: (share * bill.amount) / bill.days,
    costPerHdd: ((1 - share) * bill.amount) / bill.hdd,
  };
}

/** Least squares of amount = base × days + k × HDD (R21); null when there is no unique fit. */
function fit(bills: readonly ModelBill[]): { base: number; k: number } | null {
  let dd = 0;
  let dh = 0;
  let hh = 0;
  let da = 0;
  let ha = 0;
  for (const bill of bills) {
    dd += bill.days * bill.days;
    dh += bill.days * bill.hdd;
    hh += bill.hdd * bill.hdd;
    da += bill.days * bill.amount;
    ha += bill.hdd * bill.amount;
  }
  const determinant = dd * hh - dh * dh;
  if (!(Math.abs(determinant) > SINGULAR_TOLERANCE * dd * hh)) return null;
  return { base: (da * hh - ha * dh) / determinant, k: (dd * ha - dh * da) / determinant };
}

/** Returns null when there are no bills (R19). */
export function buildModel(bills: ModelBill[], nonHeatingSharePct: number): CostModel | null {
  const actual = bills.filter((bill) => !bill.estimated);
  if (actual.length === 0) {
    const last = latest(bills);
    return last ? shareModel(last, nonHeatingSharePct, 'share_estimated') : null;
  }
  const lastActual = latest(actual)!;
  if (actual.length === 1) return shareModel(lastActual, nonHeatingSharePct, 'share');
  const result = fit(actual);
  if (result === null || result.base < 0 || result.k <= 0) {
    return shareModel(lastActual, nonHeatingSharePct, 'share_fallback');
  }
  return { kind: 'fit', basePerDay: result.base, costPerHdd: result.k };
}

/** Cost of a period: the sum of R22's daily cost, base × days + k × HDD. */
export function periodCost(model: CostModel, days: number, hdd: number): number {
  return model.basePerDay * days + model.costPerHdd * hdd;
}
