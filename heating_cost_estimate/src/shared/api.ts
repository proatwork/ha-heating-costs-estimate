/**
 * Contract shared by the backend (src/core, src/io, src/server.ts), the web UI (src/ui) and the
 * documentation (DOCS.md). Frozen while the build lanes ran (T1). A change here must carry the
 * backend, the web UI and DOCS.md with it.
 *
 * Units: every temperature in this contract is in °C. The web UI converts to the HA unit system
 * for display and input with src/shared/units.ts. Amounts are in the HA currency.
 */

/** ISO calendar date, YYYY-MM-DD, in the HA time zone. */
export type IsoDate = string;

/** Local time of day, HH:MM, 00:00–24:00 (24:00 only as a block end). */
export type TimeOfDay = string;

// ---------------------------------------------------------------------------------------------
// Bills, price changes, override
// ---------------------------------------------------------------------------------------------

export interface BillInput {
  start: IsoDate;
  end: IsoDate;
  amount: number;
  /** Default false. */
  estimated?: boolean;
  /**
   * What an estimated bill's period really cost, entered by the user once they know it (for
   * example from their own meter reading). Only allowed on an estimated bill. Default null.
   */
  actualAmount?: number | null;
}

/** A stored bill. Bills never overlap, so the start date is the bill's ID. */
export interface Bill {
  id: IsoDate;
  start: IsoDate;
  end: IsoDate;
  amount: number;
  estimated: boolean;
  /** Set only on an estimated bill; null when unknown. */
  actualAmount: number | null;
}

/**
 * The amount the model and the back-test use: the actual amount of an estimated bill when the
 * user entered one, else the billed amount (R20, R37, R44).
 */
export function realAmount(bill: Pick<Bill, 'amount' | 'actualAmount'>): number {
  return bill.actualAmount ?? bill.amount;
}

/** True when the bill's amount reflects real use: not estimated, or estimated with an actual. */
export function hasRealAmount(bill: Pick<Bill, 'estimated' | 'actualAmount'>): boolean {
  return !bill.estimated || bill.actualAmount !== null;
}

export interface PriceChangeInput {
  date: IsoDate;
  /** +10 means prices went up 10% from this date. */
  percent: number;
}

/** A stored price change. Its date is its ID; two price changes on one date are rejected. */
export interface PriceChange {
  id: IsoDate;
  date: IsoDate;
  percent: number;
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export interface ScheduleBlock {
  start: TimeOfDay;
  end: TimeOfDay;
  setpointC: number;
}

export interface Settings {
  outdoorSensor: string | null;
  /** Difference, °C. */
  outdoorOffsetC: number;
  /** Difference, °C. */
  plausibilityLimitC: number;
  indoorSensors: string[];
  thermostats: string[];
  /** Required. Empty until the user enters it; the estimate is unavailable until then. */
  schedule: ScheduleBlock[];
  /** 1–28. */
  cycleStartDay: number;
  normalsYears: number;
  /** 0–100. */
  nonHeatingSharePct: number;
  /** Internal-gains offset G. Difference, °C. */
  gainsOffsetC: number;
  /** Heating-off threshold H. Absolute, °C. */
  heatingOffC: number;
  costLimit: number | null;
}

export const DEFAULT_SETTINGS: Settings = {
  outdoorSensor: null,
  outdoorOffsetC: 0,
  plausibilityLimitC: 5,
  indoorSensors: [],
  thermostats: [],
  schedule: [],
  cycleStartDay: 1,
  normalsYears: 10,
  nonHeatingSharePct: 15,
  gainsOffsetC: 2,
  heatingOffC: 15,
  costLimit: null,
};

export const SETTINGS_LIMITS = {
  cycleStartDay: { min: 1, max: 28 },
  normalsYears: { min: 1, max: 30 },
  nonHeatingSharePct: { min: 0, max: 100 },
} as const;

// ---------------------------------------------------------------------------------------------
// Errors. The API sends codes only; the web UI maps each code to text (src/ui/strings.ts).
// ---------------------------------------------------------------------------------------------

export type ErrorCode =
  | 'required'
  | 'invalid_date'
  | 'invalid_number'
  | 'out_of_range'
  | 'end_before_start'
  | 'amount_not_positive'
  | 'overlap'
  | 'duplicate'
  | 'not_found'
  | 'schedule_invalid'
  | 'unknown_entity'
  | 'csv_bad_header'
  | 'csv_wrong_columns'
  | 'csv_bad_flag'
  | 'actual_needs_estimated';

export interface ApiError {
  code: ErrorCode;
  /** Field name of the request body, when the error belongs to one field. */
  field?: string;
  /** CSV line number (1 = header line), for CSV import errors. */
  line?: number;
}

/** Body of every 400 / 404 response. */
export interface ErrorResponse {
  errors: ApiError[];
}

// ---------------------------------------------------------------------------------------------
// Estimate
// ---------------------------------------------------------------------------------------------

export type ModelKind = 'share' | 'fit' | 'share_fallback' | 'share_estimated';
export type EstimateStatus = 'ok' | 'degraded' | 'awaiting_bill';

/** Why the cost sensors are unavailable. */
export type UnavailableReason = 'no_bills' | 'no_outdoor_data' | 'not_configured';
/** Why the status is degraded. */
export type DegradedReason = 'forecast_unavailable' | 'archive_unavailable';

export interface EstimateAttributes {
  cycle_start: IsoDate;
  cycle_end: IsoDate;
  measured_days: number;
  forecast_days: number;
  normal_days: number;
  model: ModelKind;
  /** ISO timestamp with offset. */
  last_calculated: string;
  status: EstimateStatus;
  reason: DegradedReason | null;
  /** Present once a back-test exists (R37). */
  last_bill_error_pct?: number;
}

export type EstimateView =
  | { available: false; reason: UnavailableReason; lastCalculated: string }
  | {
      available: true;
      central: number;
      mild: number;
      cold: number;
      costSoFar: number;
      setpointMinusChange: number;
      setpointPlusChange: number;
      /** null when no cost limit is set. */
      overLimit: boolean | null;
      attributes: EstimateAttributes;
    };

// ---------------------------------------------------------------------------------------------
// Back-test (R36, R37)
// ---------------------------------------------------------------------------------------------

export interface Projection {
  /** The day the projection was made. */
  date: IsoDate;
  value: number;
  cycleStart: IsoDate;
  cycleEnd: IsoDate;
}

export type BacktestRowKind = 'day7' | 'middle' | 'last';

export interface BacktestRow {
  kind: BacktestRowKind;
  /** 1-based day of the cycle. */
  day: number;
  date: IsoDate;
  /** null when no projection was stored for that day. */
  projected: number | null;
  /** (projected − actual) / actual × 100, rounded to 1 decimal; null with no projection. */
  errorPct: number | null;
}

export interface BacktestView {
  bill: Bill;
  cycleStart: IsoDate;
  cycleEnd: IsoDate;
  projections: Projection[];
  rows: BacktestRow[];
  /** True when the projections' cycle dates differ from the bill dates. */
  rangesDiffer: boolean;
}

/**
 * What the add-on would have estimated for a past bill, fitted only on the bills that ended
 * before it started (R46). Shown when the bill has no stored projection of its own (R45).
 */
export interface BillEstimate {
  /** The bill's ID, which is its start date. */
  id: IsoDate;
  /** At the bill's own price level (R9). */
  value: number;
  errorPct: number;
  model: ModelKind;
}

// ---------------------------------------------------------------------------------------------
// HTTP API. Paths are relative to the ingress base path: the web UI calls them without a leading
// slash (e.g. fetch('api/state')), so they work under X-Ingress-Path.
// ---------------------------------------------------------------------------------------------

export const API = {
  /** GET → StateResponse */
  state: 'api/state',
  /** GET → EntitiesResponse */
  entities: 'api/entities',
  /** PUT Settings → 200 Settings | 400 ErrorResponse */
  settings: 'api/settings',
  /** POST BillInput → 201 Bill | 400 ErrorResponse */
  bills: 'api/bills',
  /** PUT BillInput → 200 Bill | 400 | 404; DELETE → 204 | 404. Append the bill ID. */
  bill: (id: IsoDate) => `api/bills/${id}`,
  /** POST text/csv body → 200 ImportResponse | 400 ErrorResponse (every failed line listed) */
  billsImport: 'api/bills/import',
  /** GET → text/csv, header CSV_HEADER, attachment */
  billsExport: 'api/bills/export',
  /** POST PriceChangeInput → 201 PriceChange | 400 ErrorResponse */
  priceChanges: 'api/price-changes',
  /** DELETE → 204 | 404. Append the price change ID. */
  priceChange: (id: IsoDate) => `api/price-changes/${id}`,
  /** PUT OverrideInput → 200 StateResponse | 400 ErrorResponse */
  override: 'api/override',
  /** GET → BacktestView[], newest bill first */
  backtests: 'api/backtests',
  /** GET → BillEstimate[], one per bill that has one (R46) */
  billEstimates: 'api/bill-estimates',
} as const;

export type UnitSystem = 'metric' | 'imperial';

export interface StateResponse {
  unitSystem: UnitSystem;
  currency: string;
  settings: Settings;
  bills: Bill[];
  priceChanges: PriceChange[];
  override: IsoDate | null;
  /** Prefill for "Add bill" (R6): the current cycle, override included. null with no bills. */
  prefill: { start: IsoDate; end: IsoDate } | null;
  estimate: EstimateView;
  mqttAvailable: boolean;
}

export interface EntityOption {
  entityId: string;
  name: string;
  unit: string | null;
}

export interface EntitiesResponse {
  /** Temperature sensors: the sensor domain with device_class temperature. */
  sensors: EntityOption[];
  /** climate.* entities. */
  climates: EntityOption[];
}

export interface OverrideInput {
  end: IsoDate | null;
}

export interface ImportResponse {
  imported: number;
}

// ---------------------------------------------------------------------------------------------
// CSV (R33, R34)
// ---------------------------------------------------------------------------------------------

export const CSV_HEADER = 'start,end,amount,estimated,actual_amount';
/** Header of files exported before 0.3.0; import still accepts it. */
export const CSV_HEADER_V1 = 'start,end,amount,estimated';
export const CSV_YES = 'yes';
export const CSV_NO = 'no';

// ---------------------------------------------------------------------------------------------
// MQTT (R5, R8, R17, R29, R32). Commands are JSON payloads; an invalid command changes nothing
// and is logged.
// ---------------------------------------------------------------------------------------------

export const MQTT_BASE = 'heating_cost_estimate';
export const MQTT_DISCOVERY_PREFIX = 'homeassistant';
export const MQTT_DEVICE_ID = 'heating_cost_estimate';
export const MQTT_DEVICE_NAME = 'Heating cost estimate';
export const MQTT_TOPICS = {
  /** Device-based discovery config. */
  discovery: `${MQTT_DISCOVERY_PREFIX}/device/${MQTT_DEVICE_ID}/config`,
  /** HA birth / last-will topic: republish discovery on "online". */
  haStatus: `${MQTT_DISCOVERY_PREFIX}/status`,
  availability: `${MQTT_BASE}/availability`,
  /** JSON object keyed by SENSOR_KEYS. */
  state: `${MQTT_BASE}/state`,
  /** JSON EstimateAttributes of the central sensor. */
  attributes: `${MQTT_BASE}/attributes`,
  /** Commands: `${MQTT_BASE}/cmd/<MqttCommand>`. */
  command: (name: MqttCommand) => `${MQTT_BASE}/cmd/${name}`,
  commandWildcard: `${MQTT_BASE}/cmd/+`,
} as const;

export interface MqttCommands {
  add_bill: BillInput;
  /** id = start date of the bill to change. */
  edit_bill: BillInput & { id: IsoDate };
  delete_bill: { id: IsoDate };
  add_price_change: PriceChangeInput;
  delete_price_change: { id: IsoDate };
  set_override: OverrideInput;
}
export type MqttCommand = keyof MqttCommands;
export const MQTT_COMMANDS: readonly MqttCommand[] = [
  'add_bill',
  'edit_bill',
  'delete_bill',
  'add_price_change',
  'delete_price_change',
  'set_override',
];

// ---------------------------------------------------------------------------------------------
// Published entities (R23, R25, R29). Without MQTT they are published as
// `sensor.${MQTT_BASE}_${key}` / `binary_sensor.${MQTT_BASE}_${key}`.
// ---------------------------------------------------------------------------------------------

export const SENSOR_KEYS = [
  'projected',
  'projected_mild',
  'projected_cold',
  'cost_so_far',
  'setpoint_minus_change',
  'setpoint_plus_change',
] as const;
export type SensorKey = (typeof SENSOR_KEYS)[number];
export const BINARY_SENSOR_KEY = 'over_limit';
