/**
 * Changes requested through the web page or MQTT (R2, R5, R8, R17, R33). Each change is checked
 * against the latest stored data and written in one store update, so concurrent requests cannot
 * lose each other's changes. A successful change calls `onChange`, which starts a recalculation
 * (R26).
 */
import type { ApiError, Bill, MqttCommand, PriceChange, Settings } from '../shared/api.js';
import {
  addBill,
  deleteBill,
  editBill,
  latestBill,
  parseBillInput,
  setOverride,
  type BillResult,
} from '../core/bills.js';
import { importBillsCsv } from '../core/csv.js';
import { addDays } from '../core/dates.js';
import { addPriceChange, deletePriceChange, parsePriceChangeInput } from '../core/prices.js';
import { parseSettings } from '../core/settings.js';
import { asRecord } from '../core/validate.js';
import type { BillState, IsoDate } from '../core/types.js';
import { HTTP_STATUS } from './http-status.js';
import type { Store, StoreData } from './store.js';

export type ActionResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: typeof HTTP_STATUS.badRequest | typeof HTTP_STATUS.notFound;
      errors: ApiError[];
    };

/** A change computed from the latest data: the new data and the value to return, or errors. */
type Change<T> = { ok: true; data: StoreData; value: T } | { ok: false; errors: ApiError[] };

export interface ActionsOptions {
  store: Store;
  /** Called after every successful change. */
  onChange: () => void;
  /** Entity IDs HA reports, or null when HA cannot be asked. */
  knownEntities: () => Promise<ReadonlySet<string> | null>;
}

function failure<T>(errors: ApiError[]): ActionResult<T> {
  const notFound = errors.some((error) => error.code === 'not_found');
  return { ok: false, status: notFound ? HTTP_STATUS.notFound : HTTP_STATUS.badRequest, errors };
}

function billState(data: StoreData): BillState {
  return { bills: data.bills, override: data.override };
}

/** Turns a bill operation into a change that returns the stored bill with `id`. */
function billChange(data: StoreData, result: BillResult, id: IsoDate | null): Change<Bill | null> {
  if (!result.ok) return result;
  const next = { ...data, bills: result.state.bills, override: result.state.override };
  const bill = id === null ? null : (next.bills.find((item) => item.id === id) ?? null);
  return { ok: true, data: next, value: bill };
}

export class Actions {
  constructor(private readonly options: ActionsOptions) {}

  /** Runs a change on the latest data inside one store update. */
  private async apply<T>(compute: (data: StoreData) => Change<T>): Promise<ActionResult<T>> {
    let outcome: Change<T> = { ok: false, errors: [] };
    await this.options.store.update((data) => {
      outcome = compute(data);
      return outcome.ok ? outcome.data : data;
    });
    const result = outcome as Change<T>;
    if (!result.ok) return failure(result.errors);
    this.options.onChange();
    return { ok: true, value: result.value };
  }

  async addBill(raw: unknown): Promise<ActionResult<Bill>> {
    const input = parseBillInput(raw);
    if (!input.ok) return failure(input.errors);
    return this.apply(
      (data) =>
        billChange(data, addBill(billState(data), input.value), input.value.start) as Change<Bill>,
    );
  }

  async editBill(id: IsoDate, raw: unknown): Promise<ActionResult<Bill>> {
    if (!this.options.store.data.bills.some((bill) => bill.id === id)) {
      return failure([{ code: 'not_found' }]);
    }
    const input = parseBillInput(raw);
    if (!input.ok) return failure(input.errors);
    return this.apply(
      (data) =>
        billChange(
          data,
          editBill(billState(data), id, input.value),
          input.value.start,
        ) as Change<Bill>,
    );
  }

  async deleteBill(id: IsoDate): Promise<ActionResult<null>> {
    return this.apply(
      (data) => billChange(data, deleteBill(billState(data), id), null) as Change<null>,
    );
  }

  async importCsv(csv: string): Promise<ActionResult<number>> {
    return this.apply((data) => {
      const result = importBillsCsv(billState(data), csv);
      if (!result.ok) return result;
      const { bills, override } = result.state;
      return { ok: true, data: { ...data, bills, override }, value: result.imported };
    });
  }

  async addPriceChange(raw: unknown): Promise<ActionResult<PriceChange>> {
    const input = parsePriceChangeInput(raw);
    if (!input.ok) return failure(input.errors);
    return this.apply((data) => {
      const result = addPriceChange(data.priceChanges, input.value);
      if (!result.ok) return result;
      const added = result.priceChanges.find((item) => item.id === input.value.date)!;
      return { ok: true, data: { ...data, priceChanges: result.priceChanges }, value: added };
    });
  }

  async deletePriceChange(id: IsoDate): Promise<ActionResult<null>> {
    return this.apply((data) => {
      const result = deletePriceChange(data.priceChanges, id);
      if (!result.ok) return result;
      return { ok: true, data: { ...data, priceChanges: result.priceChanges }, value: null };
    });
  }

  /** Sets or clears the override (R17). It cannot end the cycle before the cycle starts. */
  async setOverride(raw: unknown): Promise<ActionResult<IsoDate | null>> {
    return this.apply((data) => {
      const result = setOverride(billState(data), raw);
      if (!result.ok) return result;
      const last = latestBill(data.bills);
      const { override } = result.state;
      if (override !== null && last !== null && override < addDays(last.end, 1)) {
        return { ok: false, errors: [{ code: 'out_of_range', field: 'end' }] };
      }
      return { ok: true, data: { ...data, override }, value: override };
    });
  }

  async putSettings(raw: unknown): Promise<ActionResult<Settings>> {
    const result = parseSettings(raw, await this.options.knownEntities());
    if (!result.ok) return failure(result.errors);
    return this.apply((data) => ({
      ok: true,
      data: { ...data, settings: result.value },
      value: result.value,
    }));
  }

  /** Runs an MQTT command (R5, R8, R17); returns the errors, empty when it was applied. */
  async runCommand(name: MqttCommand, payload: unknown): Promise<ApiError[]> {
    const body = asRecord(payload);
    const id = typeof body.id === 'string' ? body.id : '';
    const run: Record<MqttCommand, () => Promise<ActionResult<unknown>>> = {
      add_bill: () => this.addBill(payload),
      edit_bill: () => this.editBill(id, payload),
      delete_bill: () => this.deleteBill(id),
      add_price_change: () => this.addPriceChange(payload),
      delete_price_change: () => this.deletePriceChange(id),
      set_override: () => this.setOverride(payload),
    };
    const result = await run[name]();
    return result.ok ? [] : result.errors;
  }
}
