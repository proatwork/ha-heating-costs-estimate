/** Bill operations and validation (R5, R7, R17). */
import type { ApiError } from '../shared/api.js';

export { hasRealAmount, realAmount } from '../shared/api.js';
import { compareDates, rangesOverlap } from './dates.js';
import {
  asRecord,
  isDateInRange,
  optionalBoolean,
  optionalNumber,
  requireDate,
  requireNumber,
  type ParseResult,
} from './validate.js';
import type { Bill, BillInput, BillState, IsoDate } from './types.js';

export type BillResult = { ok: true; state: BillState } | { ok: false; errors: ApiError[] };

/** Checks the shape of a bill from the API or MQTT: required fields, dates, numbers. */
export function parseBillInput(raw: unknown): ParseResult<BillInput> {
  const body = asRecord(raw);
  const errors: ApiError[] = [];
  const start = requireDate(body, 'start', errors);
  const end = requireDate(body, 'end', errors);
  const amount = requireNumber(body, 'amount', errors);
  const estimated = optionalBoolean(body, 'estimated', false, errors);
  const actualAmount = optionalNumber(body, 'actualAmount', errors);
  if (errors.length > 0 || start === null || end === null || amount === null) {
    return { ok: false, errors };
  }
  return { ok: true, value: { start, end, amount, estimated, actualAmount } };
}

/**
 * The R7 rules for one bill against the other bills, plus the checks every source of bills needs
 * (CSV, MQTT, edit): dates inside MIN_YEAR–MAX_YEAR and a finite amount.
 */
export function billRuleErrors(input: BillInput, others: readonly Bill[]): ApiError[] {
  const errors: ApiError[] = [];
  const datesInRange = isDateInRange(input.start) && isDateInRange(input.end);
  if (!isDateInRange(input.start)) errors.push({ code: 'out_of_range', field: 'start' });
  if (!isDateInRange(input.end)) errors.push({ code: 'out_of_range', field: 'end' });
  if (input.end < input.start) errors.push({ code: 'end_before_start', field: 'end' });
  // A CSV amount of 309 or more digits parses to Infinity.
  if (!Number.isFinite(input.amount)) errors.push({ code: 'invalid_number', field: 'amount' });
  else if (!(input.amount > 0)) errors.push({ code: 'amount_not_positive', field: 'amount' });
  const actual = input.actualAmount ?? null;
  if (actual !== null) {
    if (!Number.isFinite(actual)) errors.push({ code: 'invalid_number', field: 'actualAmount' });
    else if (!(actual > 0)) errors.push({ code: 'amount_not_positive', field: 'actualAmount' });
    if (!(input.estimated ?? false)) {
      errors.push({ code: 'actual_needs_estimated', field: 'actualAmount' });
    }
  }
  if (
    datesInRange &&
    input.end >= input.start &&
    others.some((bill) => rangesOverlap(input.start, input.end, bill.start, bill.end))
  ) {
    errors.push({ code: 'overlap', field: 'start' });
  }
  return errors;
}

export function toBill(input: BillInput): Bill {
  return {
    id: input.start,
    start: input.start,
    end: input.end,
    amount: input.amount,
    estimated: input.estimated ?? false,
    actualAmount: input.actualAmount ?? null,
  };
}

export function sortBills(bills: Bill[]): Bill[] {
  return bills.sort((a, b) => compareDates(a.start, b.start));
}

/** Adds a bill after the R7 checks. A new bill clears the cycle end override (R17). */
export function addBill(state: BillState, input: BillInput): BillResult {
  const errors = billRuleErrors(input, state.bills);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, state: { bills: sortBills([...state.bills, toBill(input)]), override: null } };
}

/** Changes a bill. The bill itself is left out of the overlap check; its ID follows its start. */
export function editBill(state: BillState, id: IsoDate, input: BillInput): BillResult {
  if (!state.bills.some((bill) => bill.id === id)) {
    return { ok: false, errors: [{ code: 'not_found' }] };
  }
  const others = state.bills.filter((bill) => bill.id !== id);
  const errors = billRuleErrors(input, others);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, state: { ...state, bills: sortBills([...others, toBill(input)]) } };
}

export function deleteBill(state: BillState, id: IsoDate): BillResult {
  if (!state.bills.some((bill) => bill.id === id)) {
    return { ok: false, errors: [{ code: 'not_found' }] };
  }
  return { ok: true, state: { ...state, bills: state.bills.filter((bill) => bill.id !== id) } };
}

/** Sets or clears the cycle end override (R17). `end: null` clears it. */
export function setOverride(state: BillState, raw: unknown): BillResult {
  const body = asRecord(raw);
  if (body.end === null) return { ok: true, state: { ...state, override: null } };
  const errors: ApiError[] = [];
  const end = requireDate(body, 'end', errors);
  if (end === null) return { ok: false, errors };
  return { ok: true, state: { ...state, override: end } };
}

/** The bill that ends last, or null with no bills. */
export function latestBill(bills: readonly Bill[]): Bill | null {
  let latest: Bill | null = null;
  for (const bill of bills) if (latest === null || bill.end > latest.end) latest = bill;
  return latest;
}
