/** Price changes (R8) and the conversion of bills to the current price (R9). */
import type { ApiError } from '../shared/api.js';
import { compareDates, eachDay } from './dates.js';
import { asRecord, requireDate, requireNumber, type ParseResult } from './validate.js';
import type { Bill, PriceChange, PriceChangeInput } from './types.js';

/** A percent at or below this would make prices zero or negative. */
const MIN_PERCENT_EXCLUSIVE = -100;

/**
 * The bill amount at the current price: the share of the bill's days before a price change date
 * is multiplied by (1 + percent / 100). Several price changes compound (R9).
 */
export function amountAtCurrentPrice(
  bill: Pick<Bill, 'start' | 'end' | 'amount'>,
  priceChanges: readonly PriceChange[],
): number {
  const days = eachDay(bill.start, bill.end);
  if (days.length === 0) return bill.amount;
  let factorSum = 0;
  for (const day of days) {
    let factor = 1;
    for (const change of priceChanges) {
      if (day < change.date) factor *= 1 + change.percent / 100;
    }
    factorSum += factor;
  }
  return (bill.amount / days.length) * factorSum;
}

/** Checks the shape of a price change from the API or MQTT. */
export function parsePriceChangeInput(raw: unknown): ParseResult<PriceChangeInput> {
  const body = asRecord(raw);
  const errors: ApiError[] = [];
  const date = requireDate(body, 'date', errors);
  const percent = requireNumber(body, 'percent', errors);
  if (percent !== null && percent <= MIN_PERCENT_EXCLUSIVE) {
    errors.push({ code: 'out_of_range', field: 'percent' });
  }
  if (errors.length > 0 || date === null || percent === null) return { ok: false, errors };
  return { ok: true, value: { date, percent } };
}

export type PriceChangeResult =
  { ok: true; priceChanges: PriceChange[] } | { ok: false; errors: ApiError[] };

/** Adds a price change. Its date is its ID, so a second one on the same date is rejected. */
export function addPriceChange(
  priceChanges: readonly PriceChange[],
  input: PriceChangeInput,
): PriceChangeResult {
  if (priceChanges.some((change) => change.date === input.date)) {
    return { ok: false, errors: [{ code: 'duplicate', field: 'date' }] };
  }
  const added: PriceChange = { id: input.date, date: input.date, percent: input.percent };
  return { ok: true, priceChanges: sortByDate([...priceChanges, added]) };
}

export function deletePriceChange(
  priceChanges: readonly PriceChange[],
  id: string,
): PriceChangeResult {
  if (!priceChanges.some((change) => change.id === id)) {
    return { ok: false, errors: [{ code: 'not_found' }] };
  }
  return { ok: true, priceChanges: priceChanges.filter((change) => change.id !== id) };
}

function sortByDate(priceChanges: PriceChange[]): PriceChange[] {
  return priceChanges.sort((a, b) => compareDates(a.date, b.date));
}
