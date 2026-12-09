/** Bill operations and validation (R5, R7, R17). */
import type { ApiError } from '../shared/api.js';
import type { BillInput, BillState } from './types.js';

export type BillResult = { ok: true; state: BillState } | { ok: false; errors: ApiError[] };

/** Adds a bill after the R7 checks. A new bill clears the cycle end override (R17). */
export function addBill(state: BillState, input: BillInput): BillResult {
  void state;
  void input;
  throw new Error('not implemented');
}
