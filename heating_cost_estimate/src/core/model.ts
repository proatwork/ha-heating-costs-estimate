/** Cost model (R19–R22). */
import type { IsoDate, ModelKind } from './types.js';

/** One bill as the model sees it: amount already converted to current prices (R9). */
export interface ModelBill {
  end: IsoDate;
  days: number;
  hdd: number;
  amount: number;
  estimated: boolean;
}

export interface CostModel {
  kind: ModelKind;
  basePerDay: number;
  costPerHdd: number;
}

/** Returns null when there are no bills (R19). */
export function buildModel(bills: ModelBill[], nonHeatingSharePct: number): CostModel | null {
  void bills;
  void nonHeatingSharePct;
  throw new Error('not implemented');
}

/** Cost of a period: the sum of R22's daily cost, base × days + k × HDD. */
export function periodCost(model: CostModel, days: number, hdd: number): number {
  void model;
  void days;
  void hdd;
  throw new Error('not implemented');
}
