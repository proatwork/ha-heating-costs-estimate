/**
 * JSON API calls. Every URL comes from API in src/shared/api.ts and is relative (no leading
 * slash), so the page works under the HA ingress base path.
 */
import { API } from '../shared/api.js';
import type {
  ApiError,
  BacktestView,
  Bill,
  BillEstimate,
  BillInput,
  EntitiesResponse,
  ErrorResponse,
  ImportResponse,
  IsoDate,
  OverrideInput,
  PriceChange,
  PriceChangeInput,
  Settings,
  StateResponse,
} from '../shared/api.js';

/**
 * Result of one API call. On failure, `errors` holds the API error codes; it is empty when the
 * request failed without an ErrorResponse (network error, server error, unexpected body).
 */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; errors: ApiError[] };

const CONTENT_TYPE = 'Content-Type'; // strings-ok
const JSON_TYPE = 'application/json';
const CSV_TYPE = 'text/csv';
const HTTP_NO_CONTENT = 204;

function isErrorResponse(body: unknown): body is ErrorResponse {
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray((body as Partial<ErrorResponse>).errors)
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    return { ok: false, errors: [] };
  }
  let body: unknown = undefined;
  let parsed = response.status === HTTP_NO_CONTENT;
  if (!parsed) {
    try {
      body = await response.json();
      parsed = true;
    } catch {
      body = undefined;
    }
  }
  // A success status with a body that is not JSON (for example an expired-session page) is a
  // failure: the caller would otherwise read fields of undefined.
  if (response.ok) return parsed ? { ok: true, data: body as T } : { ok: false, errors: [] };
  return { ok: false, errors: isErrorResponse(body) ? body.errors : [] };
}

function sendJson<T>(method: string, path: string, payload: unknown): Promise<ApiResult<T>> {
  return request<T>(path, {
    method,
    headers: { [CONTENT_TYPE]: JSON_TYPE },
    body: JSON.stringify(payload),
  });
}

export const api = {
  getState: () => request<StateResponse>(API.state),
  getEntities: () => request<EntitiesResponse>(API.entities),
  putSettings: (settings: Settings) => sendJson<Settings>('PUT', API.settings, settings),
  addBill: (bill: BillInput) => sendJson<Bill>('POST', API.bills, bill),
  editBill: (id: IsoDate, bill: BillInput) => sendJson<Bill>('PUT', API.bill(id), bill),
  deleteBill: (id: IsoDate) => request<void>(API.bill(id), { method: 'DELETE' }),
  importBills: (csv: string) =>
    request<ImportResponse>(API.billsImport, {
      method: 'POST',
      headers: { [CONTENT_TYPE]: CSV_TYPE },
      body: csv,
    }),
  addPriceChange: (change: PriceChangeInput) =>
    sendJson<PriceChange>('POST', API.priceChanges, change),
  deletePriceChange: (id: IsoDate) => request<void>(API.priceChange(id), { method: 'DELETE' }),
  setOverride: (input: OverrideInput) => sendJson<StateResponse>('PUT', API.override, input),
  getBacktests: () => request<BacktestView[]>(API.backtests),
  getBillEstimates: () => request<BillEstimate[]>(API.billEstimates),
};
