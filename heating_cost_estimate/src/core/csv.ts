/** CSV import and export of bills (R33, R34). */
import { CSV_HEADER, CSV_HEADER_V1, CSV_NO, CSV_YES, type ApiError } from '../shared/api.js';
import { billRuleErrors, sortBills, toBill } from './bills.js';
import { isIsoDate, rangesOverlap } from './dates.js';
import { isDateInRange } from './validate.js';
import type { Bill, BillInput, BillState } from './types.js';

const BOM = String.fromCharCode(0xfeff);
const DECIMAL = /^-?\d+(\.\d+)?$/;
/** The header is line 1; the first bill is on line 2. */
const FIRST_DATA_LINE = 2;

export type ImportResult =
  { ok: true; state: BillState; imported: number } | { ok: false; errors: ApiError[] };

interface Row {
  line: number;
  input: BillInput;
}

/** Parses one data line; returns the errors of the line when it is malformed. */
function parseRow(text: string, line: number, columns: number): Row | ApiError[] {
  const cells = text.split(',').map((cell) => cell.trim());
  if (cells.length !== columns) return [{ code: 'csv_wrong_columns', line }];
  const [start = '', end = '', amount = '', flag = '', actual = ''] = cells;
  const errors: ApiError[] = [];
  if (!isIsoDate(start)) errors.push({ code: 'invalid_date', field: 'start', line });
  if (!isIsoDate(end)) errors.push({ code: 'invalid_date', field: 'end', line });
  if (!DECIMAL.test(amount)) errors.push({ code: 'invalid_number', field: 'amount', line });
  const estimated = flag.toLowerCase();
  if (estimated !== CSV_YES && estimated !== CSV_NO) {
    errors.push({ code: 'csv_bad_flag', field: 'estimated', line });
  }
  if (actual !== '' && !DECIMAL.test(actual)) {
    errors.push({ code: 'invalid_number', field: 'actualAmount', line });
  }
  if (errors.length > 0) return errors;
  return {
    line,
    input: {
      start,
      end,
      amount: Number(amount),
      estimated: estimated === CSV_YES,
      actualAmount: actual === '' ? null : Number(actual),
    },
  };
}

/**
 * Imports bills from CSV. Every row is checked with the R7 rules against the existing bills and
 * against the other rows. If any row fails, nothing is imported and every failed line is listed.
 * Like adding a bill, a successful import clears the cycle end override (R17).
 */
export function importBillsCsv(state: BillState, csv: string): ImportResult {
  const lines = csv.replace(BOM, '').split(/\r?\n/);
  // Files exported before 0.3.0 have no actual_amount column; they still import.
  const header = (lines[0] ?? '').trim();
  if (header !== CSV_HEADER && header !== CSV_HEADER_V1) {
    return { ok: false, errors: [{ code: 'csv_bad_header', line: 1 }] };
  }
  const columns = header.split(',').length;
  const errors: ApiError[] = [];
  const rows: Row[] = [];
  lines.slice(1).forEach((text, index) => {
    if (text.trim() === '') return;
    const line = index + FIRST_DATA_LINE;
    const row = parseRow(text, line, columns);
    if (Array.isArray(row)) errors.push(...row);
    else rows.push(row);
  });

  const rowErrors = new Map<number, ApiError[]>();
  const addError = (line: number, error: ApiError) => {
    const list = rowErrors.get(line) ?? [];
    if (!list.some((item) => item.code === error.code && item.field === error.field)) {
      list.push(error);
    }
    rowErrors.set(line, list);
  };
  for (const row of rows) {
    for (const error of billRuleErrors(row.input, state.bills)) addError(row.line, { ...error });
  }
  // Rows whose dates already failed are left out of the overlap check between rows.
  const datesValid = (input: BillInput) =>
    input.end >= input.start && isDateInRange(input.start) && isDateInRange(input.end);
  rows.forEach((row, i) => {
    if (!datesValid(row.input)) return;
    for (const other of rows.slice(i + 1)) {
      if (!datesValid(other.input)) continue;
      if (rangesOverlap(row.input.start, row.input.end, other.input.start, other.input.end)) {
        addError(row.line, { code: 'overlap', field: 'start' });
        addError(other.line, { code: 'overlap', field: 'start' });
      }
    }
  });
  for (const [line, list] of rowErrors) {
    for (const error of list) errors.push({ ...error, line });
  }

  if (errors.length > 0) {
    errors.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return { ok: false, errors };
  }
  const bills = sortBills([...state.bills, ...rows.map((row) => toBill(row.input))]);
  return {
    ok: true,
    state: { bills, override: rows.length > 0 ? null : state.override },
    imported: rows.length,
  };
}

/** Exports every bill in the R33 format. */
export function exportBillsCsv(bills: readonly Bill[]): string {
  const lines = sortBills([...bills]).map((bill) =>
    [
      bill.start,
      bill.end,
      String(bill.amount),
      bill.estimated ? CSV_YES : CSV_NO,
      bill.actualAmount === null ? '' : String(bill.actualAmount),
    ].join(','),
  );
  return [CSV_HEADER, ...lines].join('\n') + '\n';
}
