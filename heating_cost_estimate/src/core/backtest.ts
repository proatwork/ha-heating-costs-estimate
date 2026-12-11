/** Projection history (R36) and back-tests against bills (R37). */
import type { BacktestRow, BacktestView, BillEstimate, Projection } from '../shared/api.js';
import { addDays, compareDates, daysInclusive, maxDate, minDate, rangesOverlap } from './dates.js';
import { realAmount } from './bills.js';
import { COST_DECIMALS } from './estimate.js';
import { roundTo } from './math.js';
import { buildModel, periodCost, type WalkForwardBill } from './model.js';
import type { Bill, IsoDate } from './types.js';

/** Day of the cycle of the first back-test row (R37). */
export const BACKTEST_FIRST_DAY = 7;
/** Decimals of the back-test error (R37). */
const ERROR_DECIMALS = 1;

/** Stores the day's central projection; a later projection on the same date replaces it (R36). */
export function recordProjection(
  history: readonly Projection[],
  projection: Projection,
): Projection[] {
  return [...history.filter((item) => item.date !== projection.date), projection].sort((a, b) =>
    compareDates(a.date, b.date),
  );
}

interface ProjectionGroup {
  cycleStart: string;
  cycleEnd: string;
  projections: Projection[];
}

/**
 * Groups projections by cycle start. The end can move within one cycle (override), so the
 * group's end is the end of its latest projection.
 */
function groups(history: readonly Projection[]): ProjectionGroup[] {
  const byStart = new Map<string, Projection[]>();
  for (const projection of history) {
    const list = byStart.get(projection.cycleStart) ?? [];
    list.push(projection);
    byStart.set(projection.cycleStart, list);
  }
  return [...byStart.entries()].map(([cycleStart, projections]) => {
    const sorted = [...projections].sort((a, b) => compareDates(a.date, b.date));
    return { cycleStart, cycleEnd: sorted[sorted.length - 1]!.cycleEnd, projections: sorted };
  });
}

function overlapDays(group: ProjectionGroup, bill: Bill): number {
  if (!rangesOverlap(group.cycleStart, group.cycleEnd, bill.start, bill.end)) return 0;
  return daysInclusive(maxDate(group.cycleStart, bill.start), minDate(group.cycleEnd, bill.end));
}

/** (projected − actual) / actual × 100, rounded to 1 decimal (R37). */
export function errorPct(projected: number, actual: number): number {
  return roundTo(((projected - actual) / actual) * 100, ERROR_DECIMALS);
}

/** The back-test of a bill: the projections of the cycle its dates overlap most, or null. */
export function backtestFor(bill: Bill, history: readonly Projection[]): BacktestView | null {
  let best: ProjectionGroup | null = null;
  let bestOverlap = 0;
  for (const group of groups(history)) {
    const overlap = overlapDays(group, bill);
    if (overlap > bestOverlap) {
      best = group;
      bestOverlap = overlap;
    }
  }
  if (best === null) return null;

  const { cycleStart, cycleEnd } = best;
  const projections = best.projections.filter((item) => item.date <= cycleEnd);
  const length = daysInclusive(cycleStart, cycleEnd);
  const row = (kind: BacktestRow['kind'], day: number): BacktestRow => {
    const date = addDays(cycleStart, day - 1);
    const projected = projections.find((item) => item.date === date)?.value ?? null;
    return {
      kind,
      day,
      date,
      projected,
      errorPct: projected === null ? null : errorPct(projected, realAmount(bill)),
    };
  };
  const rows: BacktestRow[] = [];
  if (length >= BACKTEST_FIRST_DAY) rows.push(row('day7', BACKTEST_FIRST_DAY));
  rows.push(row('middle', Math.ceil(length / 2)));
  rows.push(row('last', length));
  return {
    bill,
    cycleStart,
    cycleEnd,
    projections,
    rows,
    rangesDiffer: cycleStart !== bill.start || cycleEnd !== bill.end,
  };
}

/** Back-tests of every bill that has one, newest bill first. */
export function backtests(bills: readonly Bill[], history: readonly Projection[]): BacktestView[] {
  return [...bills]
    .sort((a, b) => compareDates(b.start, a.start))
    .map((bill) => backtestFor(bill, history))
    .filter((view): view is BacktestView => view !== null);
}

/** The error of the latest projection of the newest back-test (`last_bill_error_pct`), or null. */
export function lastBillErrorPct(
  bills: readonly Bill[],
  history: readonly Projection[],
): number | null {
  const newest = backtests(bills, history)[0];
  if (newest === undefined) return null;
  const latest = newest.projections[newest.projections.length - 1];
  return latest === undefined ? null : errorPct(latest.value, realAmount(newest.bill));
}

/**
 * For every bill with a real amount (R20), the cost the model would have given that bill's own
 * days and HDD when fitted only on the bills that ended before it started (R46). A bill with no
 * earlier bill is left out, and so is one the earlier bills cannot build a model from.
 */
export function walkForwardEstimates(
  bills: readonly WalkForwardBill[],
  nonHeatingSharePct: number,
): BillEstimate[] {
  const estimates: BillEstimate[] = [];
  for (const bill of bills) {
    if (bill.estimated) continue;
    const earlier = bills.filter((other) => other.end < bill.start);
    if (earlier.length === 0) continue;
    const model = buildModel([...earlier], nonHeatingSharePct);
    if (model === null) continue;
    const predicted = periodCost(model, bill.days, bill.hdd);
    // The fit lives at current prices, so bring the shown cost back to the bill's own level (R9).
    const toOwnPrice = bill.amount === 0 ? 1 : bill.nominalAmount / bill.amount;
    estimates.push({
      id: bill.id,
      value: roundTo(predicted * toOwnPrice, COST_DECIMALS),
      errorPct: errorPct(predicted, bill.amount),
      model: model.kind,
    });
  }
  return estimates;
}
